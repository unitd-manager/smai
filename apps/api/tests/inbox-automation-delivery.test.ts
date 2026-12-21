import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "mysql://test:test@127.0.0.1:3306/smai_test";
process.env.CENTRAL_DATABASE_URL = process.env.DATABASE_URL;
process.env.TENANT_DATABASE_ADMIN_URL = process.env.DATABASE_URL;
process.env.TENANT_DATABASE_TARGET = "local";
process.env.TENANT_DB_PREFIX = "smai_test_tenant_";
process.env.JWT_ACCESS_SECRET = "a".repeat(32);
process.env.JWT_REFRESH_SECRET = "b".repeat(32);
process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = "c".repeat(64);
process.env.INSTAGRAM_GRAPH_API_VERSION = "v26.0";
process.env.FACEBOOK_GRAPH_API_VERSION = "v26.0";

const [{ sendInboxMessage }, { encryptSocialToken }] = await Promise.all([
  import("../src/services/inbox-automation.js"),
  import("../src/services/social-token-crypto.js"),
]);

test("Instagram private comment replies use the Instagram Login account and token", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: URL; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: new URL(input instanceof Request ? input.url : input.toString()),
      init,
    });
    return new Response(JSON.stringify({ recipient_id: "commenter-1", message_id: "reply-1" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    await sendInboxMessage({
      account: {
        id: "instagram-account",
        provider: "instagram",
        providerAccountId: "instagram-user-1",
        encryptedTokens: encryptSocialToken("instagram-user-token"),
        tokenExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
      eventType: "COMMENT",
      senderId: "commenter-1",
      commentId: "comment-1",
      text: "Thanks for your comment",
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.url.origin, "https://graph.instagram.com");
    assert.equal(requests[0]!.url.pathname, "/v26.0/instagram-user-1/messages");
    assert.equal(new Headers(requests[0]!.init?.headers).get("Authorization"), "Bearer instagram-user-token");
    assert.deepEqual(JSON.parse(String(requests[0]!.init?.body)), {
      recipient: { comment_id: "comment-1" },
      message: { text: "Thanks for your comment" },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Facebook private comment replies continue using the Page API and token", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: URL; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: new URL(input instanceof Request ? input.url : input.toString()),
      init,
    });
    return new Response(JSON.stringify({ recipient_id: "commenter-1", message_id: "reply-1" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    await sendInboxMessage({
      account: {
        id: "facebook-page",
        provider: "facebook",
        providerAccountId: "facebook-page-1",
        encryptedTokens: encryptSocialToken("facebook-page-token"),
        tokenExpiresAt: null,
      },
      eventType: "COMMENT",
      senderId: "commenter-1",
      commentId: "comment-1",
      text: "Thanks for your comment",
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.url.origin, "https://graph.facebook.com");
    assert.equal(requests[0]!.url.pathname, "/v26.0/facebook-page-1/messages");
    assert.equal(new Headers(requests[0]!.init?.headers).get("Authorization"), "Bearer facebook-page-token");
    assert.deepEqual(JSON.parse(String(requests[0]!.init?.body)), {
      recipient: { comment_id: "comment-1" },
      message: { text: "Thanks for your comment" },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
