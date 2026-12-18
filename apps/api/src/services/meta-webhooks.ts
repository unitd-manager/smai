import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../env.js";

type JsonRecord = Record<string, unknown>;

export type MetaInboxWebhookEvent = {
  provider: "instagram" | "facebook";
  accountId: string;
  eventType: "MESSAGE" | "COMMENT";
  externalEventId: string;
  senderId: string;
  text: string;
  occurredAt: string;
  commentId?: string;
  mediaId?: string;
};

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function validString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function eventDate(value: unknown): string | null {
  const timestamp = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value)
      ? Number(value)
      : Number.NaN;
  const date = Number.isFinite(timestamp)
    ? new Date(timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp)
    : typeof value === "string"
      ? new Date(value)
      : null;
  return !date || Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function messageEvent(
  provider: "instagram" | "facebook",
  accountId: string,
  value: unknown,
  timestamp: unknown,
): MetaInboxWebhookEvent | null {
  const envelope = record(value);
  const message = record(envelope?.message);
  const sender = record(envelope?.sender);
  const recipient = record(envelope?.recipient);
  const id = validString(message?.mid);
  const senderId = validString(sender?.id);
  const text = validString(message?.text);
  const occurredAt = eventDate(timestamp);
  if (!id || !senderId || !text || !occurredAt || message?.is_echo === true) return null;
  if (typeof recipient?.id === "string" && recipient.id !== accountId) return null;
  return {
    provider,
    accountId,
    eventType: "MESSAGE",
    externalEventId: `message:${id}`,
    senderId,
    text,
    occurredAt,
  };
}

function commentEvent(
  provider: "instagram" | "facebook",
  accountId: string,
  field: string,
  value: unknown,
  timestamp: unknown,
): MetaInboxWebhookEvent | null {
  const comment = record(value);
  if (!comment) return null;
  if (provider === "facebook" &&
    (field !== "feed" || comment.item !== "comment" || comment.verb !== "add")) return null;
  if (provider === "instagram" && field !== "comments") return null;
  const sender = record(comment.from);
  const media = record(comment.media);
  const id = validString(comment.comment_id) ?? validString(comment.id);
  const senderId = validString(comment.sender_id) ?? validString(sender?.id);
  const text = validString(comment.message) ?? validString(comment.text);
  const mediaId = validString(comment.media_id) ?? validString(comment.post_id) ?? validString(media?.id);
  const occurredAt = eventDate(comment.created_time ?? comment.timestamp ?? timestamp);
  if (!id || !senderId || !text || !occurredAt) return null;
  return {
    provider,
    accountId,
    eventType: "COMMENT",
    externalEventId: `comment:${id}`,
    senderId,
    text,
    occurredAt,
    commentId: id,
    ...(mediaId ? { mediaId } : {}),
  };
}

export function parseMetaInboxWebhook(value: unknown): MetaInboxWebhookEvent[] {
  const payload = record(value);
  const provider = payload?.object === "instagram"
    ? "instagram"
    : payload?.object === "page"
      ? "facebook"
      : null;
  if (!provider || !Array.isArray(payload?.entry)) return [];
  const events: MetaInboxWebhookEvent[] = [];

  for (const rawEntry of payload.entry) {
    const entry = record(rawEntry);
    const accountId = validString(entry?.id);
    if (!entry || !accountId) continue;

    if (Array.isArray(entry.messaging)) {
      for (const item of entry.messaging) {
        const envelope = record(item);
        const parsed = messageEvent(provider, accountId, item, envelope?.timestamp);
        if (parsed) events.push(parsed);
      }
    }

    if (Array.isArray(entry.changes)) {
      for (const change of entry.changes) {
        const item = record(change);
        if (!item || typeof item.field !== "string") continue;
        const parsed = commentEvent(provider, accountId, item.field, item.value, entry.time);
        if (parsed) events.push(parsed);
      }
    }
  }

  return events;
}

export function verifyMetaWebhookSignature(
  rawBody: Buffer,
  signature: string | undefined,
  secrets: Array<string | undefined> = [env.FACEBOOK_APP_SECRET, env.INSTAGRAM_APP_SECRET],
) {
  const match = signature?.match(/^sha256=([a-f\d]{64})$/i);
  const digest = match?.[1];
  if (!digest) return false;
  const provided = Buffer.from(digest, "hex");
  return secrets.filter((secret): secret is string => Boolean(secret)).some((secret) => {
    const expected = createHmac("sha256", secret).update(rawBody).digest();
    return expected.length === provided.length && timingSafeEqual(expected, provided);
  });
}

export function metaWebhookSetup(provider?: "instagram" | "facebook") {
  const callbackUrl = env.PUBLIC_API_URL
    ? new URL("/api/meta/webhook", env.PUBLIC_API_URL).toString()
    : null;
  const parsedUrl = callbackUrl ? new URL(callbackUrl) : null;
  const publicHttps = parsedUrl?.protocol === "https:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(parsedUrl.hostname) &&
    !parsedUrl.hostname.endsWith(".example.com") &&
    parsedUrl.hostname !== "example.com";
  const verifyTokenConfigured = Boolean(env.META_WEBHOOK_VERIFY_TOKEN);
  const appSecretConfigured = provider === "instagram"
    ? Boolean(env.INSTAGRAM_APP_SECRET)
    : provider === "facebook"
      ? Boolean(env.FACEBOOK_APP_SECRET)
      : Boolean(env.FACEBOOK_APP_SECRET || env.INSTAGRAM_APP_SECRET);
  return {
    callbackUrl,
    publicHttps,
    verifyTokenConfigured,
    appSecretConfigured,
    ready: Boolean(publicHttps && verifyTokenConfigured && appSecretConfigured),
  };
}

export async function subscribeMetaAccount(
  provider: "instagram" | "facebook",
  accountId: string,
  accessToken: string,
) {
  const host = provider === "instagram" ? "graph.instagram.com" : "graph.facebook.com";
  const version = provider === "instagram" ? env.INSTAGRAM_GRAPH_API_VERSION : env.FACEBOOK_GRAPH_API_VERSION;
  const url = new URL(`https://${host}/${version}/${encodeURIComponent(accountId)}/subscribed_apps`);
  const fields = provider === "instagram" ? "messages,comments" : "messages,feed";
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ subscribed_fields: fields }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = record(await response.json().catch(() => null));
    const graphError = record(body?.error);
    const code = validString(graphError?.code) ?? validString(graphError?.error_subcode);
    const message = validString(graphError?.message);
    const details = [code ? `code ${code}` : null, message].filter((value): value is string => Boolean(value)).join(": ");
    throw new Error(`Meta rejected the ${provider} webhook subscription (HTTP ${response.status}${details ? `, ${details}` : ""}).`);
  }
  const result = record(await response.json().catch(() => null));
  if (result?.success === false) {
    throw new Error(`Meta rejected the ${provider} webhook subscription.`);
  }
}
