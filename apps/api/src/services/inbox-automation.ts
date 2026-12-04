import { createHmac } from "node:crypto";
import { Prisma } from "../generated/tenant/index.js";
import { env } from "../env.js";
import { centralPrisma, prisma } from "../db.js";
import { decryptSocialToken } from "./social-token-crypto.js";
import { getInstagramAccessToken } from "./instagram.js";
import { generateInboxAutomationReply } from "./inbox-automation-ai.js";
import { type MetaInboxWebhookEvent } from "./meta-webhooks.js";
import { forEachReadyTenant } from "./tenant-db.js";
import {
  buildKeywordPrivateReply,
  buildKeywordPublicCommentReply,
  matchInboxAutomationRule,
} from "./inbox-automation-rules.js";

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function hashedSenderKey(workspaceId: string, accountId: string, senderId: string) {
  return createHmac("sha256", env.JWT_ACCESS_SECRET)
    .update(`${workspaceId}:${accountId}:${senderId}`)
    .digest("hex");
}

function eventPayload(event: MetaInboxWebhookEvent) {
  return {
    senderId: event.senderId,
    text: event.text,
    occurredAt: event.occurredAt,
    ...(event.commentId ? { commentId: event.commentId } : {}),
    ...(event.mediaId ? { mediaId: event.mediaId } : {}),
  };
}

function isUniqueViolation(error: unknown) {
  return record(error)?.code === "P2002";
}

export async function enqueueMetaInboxEvents(events: MetaInboxWebhookEvent[]) {
  if (!events.length) return;
  const providerAccountIds = [...new Set(events.map((event) => event.accountId))];
  const providers = [...new Set(events.map((event) => event.provider))];

  await forEachReadyTenant(async (workspaceId) => {
    const accounts = await prisma.socialAccount.findMany({
      where: {
        workspaceId,
        provider: { in: providers },
        providerAccountId: { in: providerAccountIds },
        status: "CONNECTED",
      },
      select: { id: true, provider: true, providerAccountId: true },
    });

    for (const account of accounts) {
      const config = await prisma.inboxAutomationConfig.findUnique({
        where: { accountId: account.id },
        select: { enabled: true },
      });
      if (!config) continue;

      await prisma.inboxAutomationConfig.update({
        where: { accountId: account.id },
        data: { lastWebhookAt: new Date(), subscriptionStatus: "SUBSCRIBED", subscriptionError: null },
      });
      if (!config.enabled) continue;

      for (const event of events) {
        if (event.accountId !== account.providerAccountId || event.provider !== account.provider) continue;
        try {
          await prisma.inboxAutomationEvent.create({
            data: {
              workspaceId,
              accountId: account.id,
              provider: event.provider,
              eventType: event.eventType,
              externalEventId: event.externalEventId,
              senderKey: hashedSenderKey(workspaceId, account.id, event.senderId),
              payload: eventPayload(event),
            },
          });
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
        }
      }
    }
  });
}

async function graphRequest(url: URL, accessToken: string, body?: JsonRecord) {
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Meta message delivery failed (HTTP ${response.status}).`);
  const result = record(await response.json().catch(() => null));
  if (!result) throw new Error("Meta returned an invalid message response.");
  return result;
}

function graphUrl(provider: "instagram" | "facebook", path: string) {
  const host = provider === "instagram" ? "graph.instagram.com" : "graph.facebook.com";
  const version = provider === "instagram" ? env.INSTAGRAM_GRAPH_API_VERSION : env.FACEBOOK_GRAPH_API_VERSION;
  return new URL(`https://${host}/${version}/${path}`);
}

async function accessToken(account: {
  id: string;
  provider: string;
  encryptedTokens: string;
  tokenExpiresAt: Date | null;
}) {
  if (account.provider === "instagram") {
    return (await getInstagramAccessToken(account)).accessToken;
  }
  return decryptSocialToken(account.encryptedTokens);
}

async function linkedFacebookPage(input: {
  workspaceId: string;
  instagramUserId: string;
}) {
  const pages = await prisma.socialAccount.findMany({
    where: { workspaceId: input.workspaceId, provider: "facebook", status: "CONNECTED" },
    select: { id: true, providerAccountId: true, encryptedTokens: true },
  });
  for (const page of pages) {
    const token = decryptSocialToken(page.encryptedTokens);
    const url = graphUrl("facebook", encodeURIComponent(page.providerAccountId));
    url.searchParams.set("fields", "instagram_business_account");
    const result = await graphRequest(url, token);
    const linked = record(result.instagram_business_account);
    if (linked?.id === input.instagramUserId) return { pageId: page.providerAccountId, token };
  }
  throw new Error("Connect the Facebook Page linked to this Instagram account to send private comment replies.");
}

async function sendMessage(input: {
  workspaceId: string;
  account: {
    id: string;
    provider: string;
    providerAccountId: string;
    encryptedTokens: string;
    tokenExpiresAt: Date | null;
  };
  eventType: "MESSAGE" | "COMMENT";
  senderId: string;
  commentId?: string;
  text: string;
}) {
  const provider = input.account.provider;
  if (provider !== "instagram" && provider !== "facebook") {
    throw new Error("This connected account does not support automated replies.");
  }

  if (input.eventType === "COMMENT") {
    let pageId = input.account.providerAccountId;
    let token = await accessToken(input.account);
    if (provider === "instagram") {
      const page = await linkedFacebookPage({
        workspaceId: input.workspaceId,
        instagramUserId: input.account.providerAccountId,
      });
      pageId = page.pageId;
      token = page.token;
    }
    if (!input.commentId) throw new Error("The comment webhook did not include a comment ID.");
    await graphRequest(graphUrl("facebook", `${encodeURIComponent(pageId)}/messages`), token, {
      recipient: { comment_id: input.commentId },
      message: { text: input.text },
    });
    return;
  }

  const token = await accessToken(input.account);
  const body: JsonRecord = {
    recipient: { id: input.senderId },
    message: { text: input.text },
  };
  if (provider === "facebook") body.messaging_type = "RESPONSE";
  await graphRequest(graphUrl(provider, `${encodeURIComponent(input.account.providerAccountId)}/messages`), token, body);
}

async function sendPublicCommentReply(input: {
  account: {
    id: string;
    provider: string;
    providerAccountId: string;
    encryptedTokens: string;
    tokenExpiresAt: Date | null;
  };
  commentId: string;
  text: string;
}) {
  const provider = input.account.provider;
  if (provider !== "instagram" && provider !== "facebook") {
    throw new Error("This connected account does not support public comment replies.");
  }
  const token = await accessToken(input.account);
  const endpoint = provider === "instagram"
    ? `${encodeURIComponent(input.commentId)}/replies`
    : `${encodeURIComponent(input.commentId)}/comments`;
  await graphRequest(graphUrl(provider, endpoint), token, { message: input.text });
}

async function notifyHumanHandoff(input: {
  workspaceId: string;
  accountName: string;
  provider: string;
}) {
  const members = await centralPrisma.membership.findMany({
    where: { workspaceId: input.workspaceId, role: { in: ["OWNER", "ADMIN"] } },
    select: { userId: true },
  });
  if (!members.length) throw new Error("No workspace owner or administrator is available for a human handoff.");
  await prisma.notification.createMany({
    data: members.map(({ userId }) => ({
      workspaceId: input.workspaceId,
      userId,
      kind: "INBOX_AUTOMATION_HANDOFF",
      title: "Customer message needs a reply",
      body: `An ${input.provider === "instagram" ? "Instagram" : "Facebook"} customer message needs a human response in ${input.accountName}. Open Inbox to reply.`,
    })),
  });
}

function payloadData(value: unknown) {
  const payload = record(value);
  if (!payload || typeof payload.senderId !== "string" ||
    typeof payload.text !== "string" || typeof payload.occurredAt !== "string") return null;
  return {
    senderId: payload.senderId,
    text: payload.text,
    occurredAt: payload.occurredAt,
    commentId: typeof payload.commentId === "string" ? payload.commentId : undefined,
    mediaId: typeof payload.mediaId === "string" ? payload.mediaId : undefined,
    privateReplySent: payload.privateReplySent === true,
    publicReplySent: payload.publicReplySent === true,
  };
}

async function saveCommentDeliveryProgress(eventId: string, payload: JsonRecord) {
  await prisma.inboxAutomationEvent.update({
    where: { id: eventId },
    data: { payload: payload as Prisma.InputJsonValue },
  });
}

function isWithinMessagingWindow(eventType: "MESSAGE" | "COMMENT", occurredAt: string) {
  const time = new Date(occurredAt).getTime();
  if (!Number.isFinite(time) || time > Date.now() + 5 * 60 * 1000) return false;
  const maxAge = eventType === "COMMENT" ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  return Date.now() - time <= maxAge;
}

async function finishEvent(input: {
  id: string;
  eventType: string;
  status: "COMPLETED" | "FAILED";
  outcome: string;
  error?: string | null;
  payload?: unknown;
}) {
  await prisma.inboxAutomationEvent.update({
    where: { id: input.id },
    data: {
      status: input.status,
      outcome: input.outcome,
      error: input.error?.slice(0, 1000) ?? null,
      payload: input.payload !== undefined
        ? input.payload as Prisma.InputJsonValue
        : Prisma.JsonNull,
      processedAt: new Date(),
      lockedAt: null,
    },
  });
}

async function processEvent(event: {
  id: string;
  workspaceId: string;
  accountId: string;
  eventType: string;
  senderKey: string | null;
  payload: unknown;
}) {
  const payload = payloadData(event.payload);
  if (!payload || !event.senderKey || (event.eventType !== "MESSAGE" && event.eventType !== "COMMENT")) {
    await finishEvent({ id: event.id, eventType: event.eventType, status: "COMPLETED", outcome: "INVALID_EVENT" });
    return;
  }
  if (!isWithinMessagingWindow(event.eventType, payload.occurredAt)) {
    await finishEvent({ id: event.id, eventType: event.eventType, status: "COMPLETED", outcome: "EXPIRED" });
    return;
  }

  const [account, config] = await Promise.all([
    prisma.socialAccount.findFirst({
      where: { id: event.accountId, workspaceId: event.workspaceId, status: "CONNECTED" },
      select: {
        id: true,
        provider: true,
        providerAccountId: true,
        displayName: true,
        encryptedTokens: true,
        tokenExpiresAt: true,
        brandId: true,
      },
    }),
    prisma.inboxAutomationConfig.findUnique({
      where: { accountId: event.accountId },
      select: { enabled: true, aiRepliesEnabled: true, autoOptimizeEnabled: true },
    }),
  ]);
  if (!account || !config || !config.enabled) {
    await finishEvent({ id: event.id, eventType: event.eventType, status: "COMPLETED", outcome: "DISABLED" });
    return;
  }

  const rules = await prisma.inboxAutomationRule.findMany({
    where: { workspaceId: event.workspaceId, accountId: event.accountId, enabled: true },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      keywords: true,
      messageKeywords: true,
      responseText: true,
      linkUrl: true,
      commentReplyText: true,
      mediaId: true,
    },
  });

  if (event.eventType === "COMMENT") {
    const rule = matchInboxAutomationRule(payload.text, rules, "COMMENT", payload.mediaId);
    if (!rule) {
      await finishEvent({ id: event.id, eventType: event.eventType, status: "COMPLETED", outcome: "NO_MATCH" });
      return;
    }
    const deliveryPayload: JsonRecord = {
      senderId: payload.senderId,
      text: payload.text,
      occurredAt: payload.occurredAt,
      ...(payload.commentId ? { commentId: payload.commentId } : {}),
      ...(payload.mediaId ? { mediaId: payload.mediaId } : {}),
      privateReplySent: payload.privateReplySent,
      publicReplySent: payload.publicReplySent,
    };
    if (!payload.privateReplySent) {
      try {
        await sendMessage({
          workspaceId: event.workspaceId,
          account,
          eventType: "COMMENT",
          senderId: payload.senderId,
          commentId: payload.commentId,
          text: buildKeywordPrivateReply(rule),
        });
        deliveryPayload.privateReplySent = true;
        await saveCommentDeliveryProgress(event.id, deliveryPayload);
      } catch (error) {
        await notifyHumanHandoff({
          workspaceId: event.workspaceId,
          accountName: account.displayName,
          provider: account.provider,
        });
        await finishEvent({
          id: event.id,
          eventType: event.eventType,
          status: "FAILED",
          outcome: "DELIVERY_FAILED",
          error: error instanceof Error ? error.message : "The private reply could not be delivered.",
        });
        return;
      }
    }

    const publicReply = buildKeywordPublicCommentReply(rule);
    if (publicReply && !payload.publicReplySent) {
      try {
        if (!payload.commentId) throw new Error("The comment webhook did not include a comment ID.");
        await sendPublicCommentReply({ account, commentId: payload.commentId, text: publicReply });
        deliveryPayload.publicReplySent = true;
        await saveCommentDeliveryProgress(event.id, deliveryPayload);
      } catch (error) {
        await notifyHumanHandoff({
          workspaceId: event.workspaceId,
          accountName: account.displayName,
          provider: account.provider,
        });
        await finishEvent({
          id: event.id,
          eventType: event.eventType,
          status: "FAILED",
          outcome: "DELIVERY_FAILED",
          error: `The link DM was sent, but the public comment reply failed: ${error instanceof Error ? error.message : "Unknown Meta API error."}`,
          payload: deliveryPayload,
        });
        return;
      }
    }
    await finishEvent({
      id: event.id,
      eventType: event.eventType,
      status: "COMPLETED",
      outcome: publicReply ? "COMMENT_AND_DM_SENT" : "KEYWORD_DM_SENT",
    });
    return;
  }

  const messageRule = matchInboxAutomationRule(payload.text, rules, "MESSAGE");
  if (messageRule) {
    try {
      const replyText = buildKeywordPrivateReply(messageRule);
      await sendMessage({
        workspaceId: event.workspaceId,
        account,
        eventType: "MESSAGE",
        senderId: payload.senderId,
        text: replyText,
      });
      await finishEvent({
        id: event.id,
        eventType: event.eventType,
        status: "COMPLETED",
        outcome: "KEYWORD_DM_SENT",
        payload: { text: payload.text, replyText, occurredAt: payload.occurredAt },
      });
    } catch (error) {
      await notifyHumanHandoff({
        workspaceId: event.workspaceId,
        accountName: account.displayName,
        provider: account.provider,
      });
      await finishEvent({
        id: event.id,
        eventType: event.eventType,
        status: "FAILED",
        outcome: "DELIVERY_FAILED",
        error: error instanceof Error ? error.message : "The keyword DM reply could not be delivered.",
        payload: { text: payload.text, occurredAt: payload.occurredAt },
      });
    }
    return;
  }

  if (!config.aiRepliesEnabled) {
    await finishEvent({ id: event.id, eventType: event.eventType, status: "COMPLETED", outcome: "AI_DISABLED" });
    return;
  }

  let reply;
  try {
    reply = await generateInboxAutomationReply({
      workspaceId: event.workspaceId,
      accountId: event.accountId,
      brandId: account.brandId,
      senderKey: event.senderKey,
      eventId: event.id,
      customerMessage: payload.text,
      autoOptimizeEnabled: config.autoOptimizeEnabled,
    });
  } catch (error) {
    await notifyHumanHandoff({
      workspaceId: event.workspaceId,
      accountName: account.displayName,
      provider: account.provider,
    });
    await finishEvent({
      id: event.id,
      eventType: event.eventType,
      status: "COMPLETED",
      outcome: "HUMAN_HANDOFF",
      error: error instanceof Error ? error.message : "The AI assistant could not create a safe reply.",
      payload: { text: payload.text, occurredAt: payload.occurredAt },
    });
    return;
  }
  if (reply.handoff) {
    await notifyHumanHandoff({
      workspaceId: event.workspaceId,
      accountName: account.displayName,
      provider: account.provider,
    });
    await finishEvent({
      id: event.id,
      eventType: event.eventType,
      status: "COMPLETED",
      outcome: "HUMAN_HANDOFF",
      error: reply.reason,
      payload: { text: payload.text, occurredAt: payload.occurredAt },
    });
    return;
  }

  try {
    await sendMessage({
      workspaceId: event.workspaceId,
      account,
      eventType: "MESSAGE",
      senderId: payload.senderId,
      text: reply.reply,
    });
    await finishEvent({
      id: event.id,
      eventType: event.eventType,
      status: "COMPLETED",
      outcome: "AI_REPLIED",
      payload: { text: payload.text, replyText: reply.reply, occurredAt: payload.occurredAt },
    });
  } catch (error) {
    await notifyHumanHandoff({
      workspaceId: event.workspaceId,
      accountName: account.displayName,
      provider: account.provider,
    });
    await finishEvent({
      id: event.id,
      eventType: event.eventType,
      status: "FAILED",
      outcome: "DELIVERY_FAILED",
      error: error instanceof Error ? error.message : "The AI reply could not be delivered.",
      payload: { text: payload.text, occurredAt: payload.occurredAt },
    });
  }
}

export async function runInboxAutomationJobs() {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - 5 * 60 * 1000);
  await prisma.inboxAutomationEvent.updateMany({
    where: { status: "RUNNING", lockedAt: { lt: staleBefore } },
    data: { status: "QUEUED", lockedAt: null },
  });
  const event = await prisma.inboxAutomationEvent.findFirst({
    where: { status: "QUEUED" },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      workspaceId: true,
      accountId: true,
      eventType: true,
      senderKey: true,
      payload: true,
    },
  });
  if (!event) return;
  const claimed = await prisma.inboxAutomationEvent.updateMany({
    where: { id: event.id, status: "QUEUED" },
    data: { status: "RUNNING", lockedAt: now },
  });
  if (!claimed.count) return;

  try {
    await processEvent(event);
  } catch (error) {
    console.error("Inbox automation job failed.", { workspaceId: event.workspaceId, eventId: event.id, error });
    await finishEvent({
      id: event.id,
      eventType: event.eventType,
      status: "FAILED",
      outcome: "PROCESSING_FAILED",
      error: error instanceof Error ? error.message : "The automation event could not be processed.",
    });
  }
}

export async function cleanupInboxAutomationEvents() {
  const retention = new Date(Date.now() - (30 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000));
  await prisma.inboxAutomationEvent.deleteMany({
    where: { status: { in: ["COMPLETED", "FAILED"] }, processedAt: { lt: retention } },
  });
}
