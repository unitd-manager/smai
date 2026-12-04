import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { parseMetaInboxWebhook, verifyMetaWebhookSignature } from "../src/services/meta-webhooks.js";

test("parses Instagram messages and ignores echoes and attachments without text", () => {
  const events = parseMetaInboxWebhook({
    object: "instagram",
    entry: [{
      id: "ig-account",
      messaging: [
        {
          timestamp: "2026-12-02T12:00:00Z",
          sender: { id: "customer" },
          recipient: { id: "ig-account" },
          message: { mid: "message-1", text: "Can you tell me more?" },
        },
        {
          timestamp: "2026-12-02T12:00:01Z",
          sender: { id: "ig-account" },
          recipient: { id: "customer" },
          message: { mid: "message-2", text: "Automated reply", is_echo: true },
        },
        {
          timestamp: "2026-12-02T12:00:02Z",
          sender: { id: "customer" },
          recipient: { id: "ig-account" },
          message: { mid: "message-3", attachments: [{ type: "image" }] },
        },
      ],
    }],
  });

  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    provider: "instagram",
    accountId: "ig-account",
    eventType: "MESSAGE",
    externalEventId: "message:message-1",
    senderId: "customer",
    text: "Can you tell me more?",
    occurredAt: "2026-12-02T12:00:00.000Z",
  });
});

test("parses new Facebook Page comments with their post IDs for scoped reply rules", () => {
  const events = parseMetaInboxWebhook({
    object: "page",
    entry: [{
      id: "page-1",
      changes: [
        {
          field: "feed",
          value: {
            item: "comment",
            verb: "add",
            comment_id: "comment-1",
            post_id: "page-1_video-1",
            sender_id: "customer-2",
            message: "Please send the details",
            created_time: 1_798_000_000,
          },
        },
        {
          field: "feed",
          value: { item: "comment", verb: "remove", comment_id: "comment-2", message: "Removed" },
        },
      ],
    }],
  });

  assert.equal(events.length, 1);
  assert.equal(events[0]?.provider, "facebook");
  assert.equal(events[0]?.eventType, "COMMENT");
  assert.equal(events[0]?.externalEventId, "comment:comment-1");
  assert.equal(events[0]?.commentId, "comment-1");
  assert.equal(events[0]?.mediaId, "page-1_video-1");
  assert.equal(events[0]?.senderId, "customer-2");
});

test("parses Instagram comment and media IDs", () => {
  const events = parseMetaInboxWebhook({
    object: "instagram",
    entry: [{
      id: "ig-account",
      changes: [{
        field: "comments",
        value: {
          id: "comment-2",
          from: { id: "customer-3" },
          text: "link please",
          timestamp: "2026-12-03T08:30:00Z",
          media: { id: "video-2" },
        },
      }],
    }],
  });

  assert.equal(events.length, 1);
  assert.equal(events[0]?.commentId, "comment-2");
  assert.equal(events[0]?.mediaId, "video-2");
});

test("validates Meta SHA-256 webhook signatures against configured secrets", () => {
  const rawBody = Buffer.from('{"object":"page","entry":[]}');
  const secret = "meta-test-secret";
  const signature = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;

  assert.equal(verifyMetaWebhookSignature(rawBody, signature, ["wrong-secret", secret]), true);
  assert.equal(verifyMetaWebhookSignature(rawBody, signature, ["wrong-secret"]), false);
  assert.equal(verifyMetaWebhookSignature(Buffer.from("tampered"), signature, [secret]), false);
  assert.equal(verifyMetaWebhookSignature(rawBody, "sha1=invalid", [secret]), false);
});

test("ignores events without timestamps instead of treating them as current", () => {
  const events = parseMetaInboxWebhook({
    object: "page",
    entry: [{
      id: "page-1",
      messaging: [{
        sender: { id: "customer" },
        recipient: { id: "page-1" },
        message: { mid: "message-without-time", text: "Can you help?" },
      }],
    }],
  });
  assert.deepEqual(events, []);
});
