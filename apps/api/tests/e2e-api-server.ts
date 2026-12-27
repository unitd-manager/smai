import bcrypt from "bcryptjs";
import { assertTestDatabaseTargets } from "../src/test-database-safety.js";
import { e2eState, resetE2EState } from "../src/test-support/e2e-mocks.js";

if (process.env.SMAI_E2E_API_SERVER !== "1") {
  throw new Error("The mocked E2E API server requires SMAI_E2E_API_SERVER=1.");
}

const testEnv: Record<string, string> = {
  NODE_ENV: "test",
  API_PORT: "3101",
  WEB_ORIGIN: "http://127.0.0.1:3100",
  WEB_ORIGIN_LOCAL: "http://localhost:3100",
  DATABASE_URL: "mysql://127.0.0.1:3306/smai_test_central",
  CENTRAL_DATABASE_URL: "mysql://127.0.0.1:3306/smai_test_central",
  TENANT_DATABASE_ADMIN_URL: "mysql://127.0.0.1:3306/smai_test_admin",
  TENANT_DATABASE_TARGET: "local",
  TENANT_DB_PREFIX: "smai_test_tenant_",
  TENANT_DB_ENCRYPTION_KEY: "2".repeat(64),
  JWT_ACCESS_SECRET: "http-e2e-access-secret-never-used-outside-tests",
  JWT_REFRESH_SECRET: "http-e2e-refresh-secret-never-used-outside-tests",
  COOKIE_SECURE: "false",
  SUPER_ADMIN_EMAIL: "super-admin@e2e.example.test",
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  CLOUDFLARE_API_TOKEN: "test-only-cloudflare-token",
  CLOUDFLARE_TEXT_MODEL: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  CLOUDFLARE_IMAGE_MODEL: "@cf/black-forest-labs/flux-1-schnell",
  TAVILY_API_KEY: "test-only-tavily-token",
  MAGIC_HOUR_API_KEY: "test-only-magic-hour-token",
  S3_BUCKET: "smai-e2e-test-bucket",
  S3_REGION: "us-east-1",
  S3_ENDPOINT: "http://127.0.0.1:9009",
  S3_ACCESS_KEY_ID: "test-only-s3-access-key",
  S3_SECRET_ACCESS_KEY: "test-only-s3-secret-key",
  S3_FORCE_PATH_STYLE: "true",
  MEDIA_STORAGE_PROVIDER: "s3",
};

for (const [key, value] of Object.entries(testEnv)) process.env[key] = value;
assertTestDatabaseTargets({
  databaseUrl: process.env.DATABASE_URL!,
  centralDatabaseUrl: process.env.CENTRAL_DATABASE_URL!,
  tenantDatabaseAdminUrl: process.env.TENANT_DATABASE_ADMIN_URL!,
  tenantDatabasePrefix: process.env.TENANT_DB_PREFIX!,
});
e2eState.passwordHash = await bcrypt.hash("Local-E2E-Test-Password-2026!", 4);

const contentCaption = "Share a practical idea from your team with the people who need it.";
const generatedBundle = {
  items: [{
    format: "post",
    title: "A practical idea from the team",
    caption: contentCaption,
    hashtags: ["#TeamIdeas"],
    idea: "Share a useful tip from the team",
    pillar: "Practical advice",
    firstComment: "What practical tip has helped your team recently?",
    graphicCopy: {
      headline: "A useful idea, made simple",
      supportingLine: "One clear tip from the team",
      callToAction: "Save this for later",
    },
    platformCaptions: [
      { platform: "Instagram", caption: contentCaption, hashtags: ["#TeamIdeas"] },
      { platform: "LinkedIn", caption: "A useful perspective from our team, shared in one clear step.", hashtags: ["#TeamIdeas"] },
    ],
  }],
};

const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const target = new URL(input instanceof Request ? input.url : input.toString());
  if (target.origin === "http://127.0.0.1:3101") return nativeFetch(input, init);

  if (target.hostname === "api.cloudflare.com" && target.pathname.endsWith("/ai/v1/chat/completions")) {
    e2eState.providerMocks.push({ url: `${target.origin}${target.pathname}`, provider: "cloudflare-text" });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(generatedBundle) } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (target.hostname === "api.cloudflare.com" && target.pathname.includes("/ai/run/")) {
    e2eState.providerMocks.push({ url: `${target.origin}${target.pathname}`, provider: "cloudflare-image-unavailable" });
    return new Response(JSON.stringify({ error: "Synthetic artwork provider unavailable in the local test." }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }
  if (target.origin === "https://api.tavily.com" && target.pathname === "/search") {
    e2eState.providerMocks.push({ url: `${target.origin}${target.pathname}`, provider: "tavily" });
    return new Response(JSON.stringify({ results: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (target.origin === "https://api.magichour.ai" && ["/v1/account", "/v1/voices"].includes(target.pathname)) {
    e2eState.providerMocks.push({ url: `${target.origin}${target.pathname}`, provider: "magic-hour" });
    return new Response(JSON.stringify(target.pathname === "/v1/account" ? { credits: 100 } : { voices: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  e2eState.externalRequests.push(`${target.origin}${target.pathname}`);
  return new Response(JSON.stringify({ error: "External service disabled in the local E2E API server." }), {
    status: 503,
    headers: { "content-type": "application/json" },
  });
};

const { app } = await import("../src/app.js");
app.get("/__e2e/ready", (_req, res) => {
  res.status(e2eState.browserReady ? 200 : 503).json({ ready: e2eState.browserReady });
});
app.get("/api/__e2e/diagnostics", (_req, res) => {
  res.json({
    generatedContentRecords: e2eState.generatedContent.size,
    contentVersionRecords: e2eState.contentVersions.size,
    designRecords: e2eState.designs.size,
    postRecords: e2eState.posts.size,
    mediaAssetRecords: e2eState.mediaAssets.size,
    mediaObjectRecords: e2eState.mediaObjects.size,
    mediaReferenceRecords: e2eState.mediaObjectReferences.size,
    databaseWriteCalls: e2eState.databaseCalls.filter((call) =>
      ["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"].includes(call.method),
    ).length,
    blockedExternalRequestCount: e2eState.externalRequests.length,
    cloudflareTextMocks: e2eState.providerMocks.filter((request) => request.provider === "cloudflare-text").length,
    cloudflareImageMocks: e2eState.providerMocks.filter((request) => request.provider === "cloudflare-image-unavailable").length,
  });
});
app.post("/api/__e2e/reset", (_req, res) => {
  resetE2EState();
  res.status(204).end();
});

const server = app.listen(3101, "127.0.0.1", () => {
  e2eState.browserReady = true;
  console.info("Mocked Express E2E API ready on http://127.0.0.1:3101.");
});

server.on("error", (error) => {
  console.error("Could not start the loopback-only E2E API server.", error);
  process.exitCode = 1;
});
process.once("SIGINT", () => server.close());
process.once("SIGTERM", () => server.close());
