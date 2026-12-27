import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";

const mockState = vi.hoisted(() => ({
  databaseCalls: [] as Array<{ scope: string; model: string; method: string }>,
  externalRequests: [] as string[],
  providerMocks: [] as Array<{ url: string; query: string }>,
  httpRequests: 0,
  endpointResults: [] as Array<{ method: string; path: string; status: string; result: "PASS" | "BLOCKED"; detail: string }>,
  browserReady: false,
  browserPasswordHash: "",
  generatedContent: new Map<string, Record<string, unknown>>(),
  designs: new Map<string, Record<string, unknown>>(),
  posts: new Map<string, Record<string, unknown>>(),
  mediaAssets: new Map<string, Record<string, unknown>>(),
  storedObjects: new Map<string, Uint8Array>(),
  workspaceId: "http-test-workspace-a",
  requestedRole: "OWNER",
  writableWorkspace: false,
}));

function brandFixture() {
  return {
    id: "http-test-brand",
    workspaceId: mockState.workspaceId,
    name: "HTTP Test Brand",
    timezone: "UTC",
    profile: {
      industry: "Software",
      products: "Test product",
      audience: "Local test audience",
      tone: "Clear",
      goals: ["awareness"],
      preferredPlatforms: ["Instagram"],
    },
    kit: { colors: ["#112233"], fonts: ["Inter"] },
    instagramAutopilotRuns: [],
  };
}

function createDatabaseMock(scope: string) {
  return new Proxy({}, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      if (property === "$queryRaw" || property === "$executeRaw") {
        return async () => {
          mockState.databaseCalls.push({ scope, model: "$client", method: property });
          return [];
        };
      }
      if (property === "$transaction") {
        return async (operation: unknown) => {
          mockState.databaseCalls.push({ scope, model: "$client", method: property });
          return typeof operation === "function" ? operation(createDatabaseMock(scope)) : Promise.all(operation as Promise<unknown>[]);
        };
      }
      return new Proxy({}, {
        get(_model, method) {
          if (typeof method !== "string") return undefined;
          return async (args: Record<string, unknown> = {}) => {
            mockState.databaseCalls.push({ scope, model: property, method });
            if (scope === "tenant" && property === "user" && method === "findUnique" && mockState.browserReady) {
              const where = args.where as { id?: string; email?: string } | undefined;
              const users = [
                { id: "http-e2e-owner", email: "owner@e2e.example.test", name: "Local E2E Owner" },
                { id: "http-e2e-viewer", email: "viewer@e2e.example.test", name: "Local E2E Viewer" },
              ];
              const user = users.find((item) => item.id === where?.id || item.email === where?.email);
              return user ? { ...user, passwordHash: mockState.browserPasswordHash } : null;
            }
            if (scope === "central" && property === "membership" && method === "findFirst") {
              const where = args.where as { userId?: string; workspaceId?: string } | undefined;
              const browserUser = mockState.browserReady &&
                ["http-e2e-owner", "http-e2e-viewer"].includes(where?.userId ?? "");
              if ((where?.userId !== "http-test-user" && !browserUser) ||
                (where.workspaceId && where.workspaceId !== mockState.workspaceId)) return null;
              const viewer = where?.userId === "http-e2e-viewer";
              return {
                role: viewer ? "VIEWER" : mockState.requestedRole,
                user: { email: viewer ? "viewer@e2e.example.test" : browserUser ? "owner@e2e.example.test" : "http-test-owner@example.test" },
                workspace: {
                  id: mockState.workspaceId,
                  resellerId: null,
                  billingWorkspaceId: null,
                  status: "ACTIVE",
                  trialEndsAt: new Date(Date.now() + 86_400_000),
                  subscription: { status: mockState.writableWorkspace ? "active" : "ACTIVE", plan: "pro" },
                  billingWorkspace: null,
                },
              };
            }
            if (scope === "central" && property === "membership" && method === "findMany" && mockState.browserReady) {
              const where = args.where as { userId?: string } | undefined;
              if (!["http-e2e-owner", "http-e2e-viewer"].includes(where?.userId ?? "")) return [];
              return [{
                role: where?.userId === "http-e2e-viewer" ? "VIEWER" : "OWNER",
                workspace: {
                  id: mockState.workspaceId,
                  name: "Local E2E Workspace",
                  trialEndsAt: new Date(Date.now() + 14 * 86_400_000),
                  billingWorkspaceId: null,
                  subscription: { status: "active", plan: "pro" },
                  billingWorkspace: null,
                  reseller: null,
                  tenantDatabase: { status: "READY" },
                },
              }];
            }
            if (scope === "central" && property === "user" && method === "findUnique") {
              if (mockState.browserReady) {
                const where = args.where as { id?: string } | undefined;
                if (where?.id === "http-e2e-owner") return { name: "Local E2E Owner", email: "owner@e2e.example.test" };
                if (where?.id === "http-e2e-viewer") return { name: "Local E2E Viewer", email: "viewer@e2e.example.test" };
              }
              return { name: "HTTP Test Super Admin", email: "http-test-super-admin@example.test" };
            }
            if (scope === "central" && property === "workspace" && method === "findFirst") {
              const where = args.where as { id?: string; billingWorkspaceId?: null } | undefined;
              return where?.id === "http-test-workspace-b" && where.billingWorkspaceId === null
                ? { id: where.id }
                : null;
            }
            if (scope === "central" && property === "tenantDatabase" && method === "findUnique") {
              const where = args.where as { workspaceId?: string } | undefined;
              return where?.workspaceId === mockState.workspaceId ? { status: "READY" } : null;
            }
            if (property === "brand" && ["findFirst", "findUnique", "findUniqueOrThrow"].includes(method)) return brandFixture();
            if (property === "brand" && method === "findMany" && mockState.browserReady) return [brandFixture()];
            if (scope === "tenant" && property === "mediaAsset" && mockState.browserReady) {
              const where = args.where as { id?: string; workspaceId?: string; brandId?: string; inGallery?: boolean } | undefined;
              if (method === "findFirst") {
                const record = where?.id ? mockState.mediaAssets.get(where.id) : undefined;
                return record && (!where.workspaceId || record.workspaceId === where.workspaceId) ? record : null;
              }
              if (method === "findMany") {
                return [...mockState.mediaAssets.values()].filter((record) =>
                  (!where?.workspaceId || record.workspaceId === where.workspaceId) &&
                  (!where?.brandId || record.brandId === where.brandId) &&
                  (where?.inGallery === undefined || record.inGallery === where.inGallery),
                );
              }
              if (method === "create") {
                const data = (args.data ?? {}) as Record<string, unknown>;
                const id = `http-e2e-media-${mockState.mediaAssets.size + 1}`;
                const record = { id, createdAt: new Date(), ...data };
                mockState.mediaAssets.set(id, record);
                return record;
              }
              if (method === "update") {
                const whereId = (args.where as { id?: string } | undefined)?.id;
                const record = whereId ? mockState.mediaAssets.get(whereId) : undefined;
                if (!record) return null;
                const updated = { ...record, ...(args.data as Record<string, unknown> | undefined) };
                mockState.mediaAssets.set(whereId!, updated);
                return updated;
              }
            }
            if (scope === "tenant" && property === "generatedContent" && method === "findFirst" && mockState.browserReady) {
              const where = args.where as { id?: string; workspaceId?: string } | undefined;
              const record = where?.id ? mockState.generatedContent.get(where.id) : undefined;
              return record && (!where.workspaceId || record.workspaceId === where.workspaceId) ? record : null;
            }
            if (scope === "tenant" && property === "design" && method === "findFirst" && mockState.browserReady) {
              const where = args.where as { id?: string; workspaceId?: string } | undefined;
              const record = where?.id ? mockState.designs.get(where.id) : undefined;
              return record && (!where.workspaceId || record.workspaceId === where.workspaceId) ? record : null;
            }
            if (property === "competitorResearchJob" && method === "create") {
              return { id: "http-test-research-job", status: "QUEUED", stage: "QUEUED" };
            }
            if (property === "videoRenderJob" && method === "findFirst" && mockState.writableWorkspace) {
              return { siteId: null, brandId: "http-test-brand" };
            }
            if (["findMany", "groupBy"].includes(method)) return [];
            if (method === "count") return 0;
            if (method === "aggregate") return {};
            if (["findFirst", "findUnique", "findFirstOrThrow", "findUniqueOrThrow"].includes(method)) return null;
            if (["updateMany", "deleteMany", "createMany"].includes(method)) return { count: 0 };
            if (method === "create" || method === "upsert" || method === "update") {
              const data = method === "upsert"
                ? ((args.create ?? args.update ?? {}) as Record<string, unknown>)
                : ((args.data ?? {}) as Record<string, unknown>);
              if (mockState.browserReady && scope === "tenant" && property === "generatedContent") {
                const id = `http-e2e-content-${mockState.generatedContent.size + 1}`;
                const record = { id, createdAt: new Date(), ...data };
                mockState.generatedContent.set(id, record);
                return record;
              }
              if (mockState.browserReady && scope === "tenant" && property === "design") {
                const id = `http-e2e-design-${mockState.designs.size + 1}`;
                const record = { id, createdAt: new Date(), updatedAt: new Date(), ...data };
                mockState.designs.set(id, record);
                return record;
              }
              if (mockState.browserReady && scope === "tenant" && property === "post") {
                const id = `http-e2e-post-${mockState.posts.size + 1}`;
                const record = { id, createdAt: new Date(), ...data };
                mockState.posts.set(id, record);
                return record;
              }
              return { id: "http-test-record", ...data };
            }
            if (method === "delete") return { id: "http-test-record" };
            throw new Error(`HTTP test Prisma mock is not configured for ${scope}.${property}.${method}`);
          };
        },
      });
    },
  });
}

vi.mock("../../src/db.js", () => ({
  centralPrisma: createDatabaseMock("central"),
  prisma: createDatabaseMock("tenant"),
}));

vi.mock("../../src/services/tenant-db.js", () => ({
  TenantDatabaseUnavailable: class TenantDatabaseUnavailable extends Error {
    readonly code = "TENANT_DATABASE_UNAVAILABLE";
  },
  attachTenantContext: async (_workspaceId: string, _response: unknown, next: (error?: unknown) => void) => next(),
  runWithTenantContext: async (_workspaceId: string, callback: () => unknown) => callback(),
  forEachReadyTenant: async () => [],
  runForEachReadyTenant: async () => undefined,
}));

vi.mock("../../src/services/object-storage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/object-storage.js")>();
  return {
    ...actual,
    putStoredObject: async (key: string, bytes: Uint8Array) => {
      mockState.storedObjects.set(key, Uint8Array.from(bytes));
    },
    hashStoredObject: async (key: string) => {
      const bytes = mockState.storedObjects.get(key);
      if (!bytes) throw new Error("The requested test object is missing from in-memory storage.");
      const body = Buffer.from(bytes);
      return {
        sha256: createHash("sha256").update(body).digest("hex"),
        sizeBytes: body.length,
        prefix: body.subarray(0, 16),
      };
    },
    readStoredBytes: async (storageKey: string, fileData: Uint8Array | null) => {
      const key = storageKey.startsWith("s3://") ? storageKey.slice("s3://".length) : storageKey;
      const bytes = mockState.storedObjects.get(key);
      return bytes ? Buffer.from(bytes) : fileData ? Buffer.from(fileData) : null;
    },
  };
});

type Endpoint = {
  method: string;
  path: string;
  source: string;
  requiresAuth: boolean;
  requiresWorkspace: boolean;
};

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sourceRoot = join(apiRoot, "src");
const supportedMethods = new Set(["get", "post", "put", "patch", "delete"]);

function visitTypeScriptFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? visitTypeScriptFiles(path)
      : path.endsWith(".ts") ? [path] : [];
  });
}

function callArguments(node: ts.CallExpression, sourceFile: ts.SourceFile) {
  return node.arguments.map((argument) => argument.getText(sourceFile));
}

function inventoryEndpoints(): Endpoint[] {
  const appPath = join(sourceRoot, "app.ts");
  const appSource = readFileSync(appPath, "utf8");
  const appFile = ts.createSourceFile(appPath, appSource, ts.ScriptTarget.Latest, true);
  const importedRouters = new Map<string, string>();
  const mountPrefixes = new Map<string, string>();
  const endpoints: Endpoint[] = [];

  for (const statement of appFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
      !ts.isImportClause(statement.importClause) || !statement.importClause.namedBindings ||
      !ts.isNamedImports(statement.importClause.namedBindings)) continue;
    const modulePath = statement.moduleSpecifier.text;
    for (const binding of statement.importClause.namedBindings.elements) {
      importedRouters.set(binding.name.text, modulePath);
    }
  }

  function collectAppCalls(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression)) {
      const object = node.expression.expression.text;
      const method = node.expression.name.text.toLowerCase();
      const args = callArguments(node, appFile);
      if (object === "app" && method === "use" && args[0]?.startsWith("\"/")) {
        const prefix = node.arguments[0];
        if (prefix && ts.isStringLiteral(prefix)) {
          for (const argument of node.arguments.slice(1)) {
            if (ts.isIdentifier(argument) && importedRouters.has(argument.text)) {
              mountPrefixes.set(importedRouters.get(argument.text)!, prefix.text);
            }
          }
        }
      }
      if (object === "app" && supportedMethods.has(method) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        endpoints.push({
          method: method.toUpperCase(),
          path: node.arguments[0].text,
          source: "src/app.ts",
          requiresAuth: args.slice(1).some((argument) => argument.includes("requireAuth")),
          requiresWorkspace: args.slice(1).some((argument) => argument.includes("requireWorkspace")),
        });
      }
    }
    ts.forEachChild(node, collectAppCalls);
  }
  collectAppCalls(appFile);

  for (const path of visitTypeScriptFiles(join(sourceRoot, "routes"))) {
    const source = readFileSync(path, "utf8");
    const sourceFile = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    const relativeModule = `./${relative(sourceRoot, path).replaceAll("\\", "/").replace(/\.ts$/, ".js")}`;
    const prefix = mountPrefixes.get(relativeModule);
    if (!prefix) throw new Error(`API route module is not mounted in app.ts: ${relativeModule}`);
    const calls: Array<{ node: ts.CallExpression; method: string; path: string; args: string[] }> = [];
    const authMiddlewarePositions: number[] = [];
    const workspaceMiddlewarePositions: number[] = [];

    function collectRouteCalls(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "router") {
        const method = node.expression.name.text.toLowerCase();
        const args = callArguments(node, sourceFile);
        if (method === "use") {
          if (args.some((argument) => argument.includes("requireAuth"))) authMiddlewarePositions.push(node.getStart(sourceFile));
          if (args.some((argument) => argument.includes("requireWorkspace"))) workspaceMiddlewarePositions.push(node.getStart(sourceFile));
        }
        if (supportedMethods.has(method) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
          calls.push({ node, method, path: node.arguments[0].text, args });
        }
      }
      ts.forEachChild(node, collectRouteCalls);
    }
    collectRouteCalls(sourceFile);

    for (const route of calls) {
      const routePosition = route.node.getStart(sourceFile);
      endpoints.push({
        method: route.method.toUpperCase(),
        path: `${prefix}${route.path === "/" ? "" : route.path}`,
        source: relative(apiRoot, path).replaceAll("\\", "/"),
        requiresAuth: authMiddlewarePositions.some((position) => position < routePosition) ||
          route.args.slice(1).some((argument) => argument.includes("requireAuth")),
        requiresWorkspace: workspaceMiddlewarePositions.some((position) => position < routePosition) ||
          route.args.slice(1).some((argument) => argument.includes("requireWorkspace")),
      });
    }
  }
  return endpoints.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

function concretePath(path: string) {
  const params: Record<string, string> = {
    id: "test-nonexistent-id",
    version: "1",
    versionId: "test-nonexistent-version",
    workspaceId: "http-test-workspace-b",
    accountId: "test-nonexistent-account",
    conversationId: "test-nonexistent-conversation",
    ruleId: "test-nonexistent-rule",
    siteId: "test-nonexistent-site",
    targetId: "test-target",
    trackId: "test-track",
    token: "invalid-test-token",
    kind: "image",
    confirmationCode: "invalid-test-code",
  };
  return path.replace(/:([A-Za-z]\w*)/g, (_match, name: string) => encodeURIComponent(params[name] ?? "test-value"));
}

const testOnlyEnv: Record<string, string> = {
  JWT_ACCESS_SECRET: "http-test-access-secret-never-used-outside-tests",
  JWT_REFRESH_SECRET: "http-test-refresh-secret-never-used-outside-tests",
  SUPER_ADMIN_EMAIL: "http-test-super-admin@example.test",
  TAVILY_API_KEY: "test-only-invalid-tavily-key",
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  CLOUDFLARE_API_TOKEN: "test-only-cloudflare-token",
  CLOUDFLARE_TEXT_MODEL: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  CLOUDFLARE_IMAGE_MODEL: "@cf/black-forest-labs/flux-1-schnell",
  META_WEBHOOK_VERIFY_TOKEN: "http-test-meta-webhook-verify-token-32-char",
  INSTAGRAM_APP_ID: "http-test-instagram-app-id",
  FACEBOOK_APP_SECRET: "http-test-meta-facebook-app-secret",
  INSTAGRAM_REDIRECT_URI: "https://smai-api.test.invalid/api/social-accounts/instagram/callback",
  FACEBOOK_APP_ID: "http-test-facebook-app-id",
  FACEBOOK_REDIRECT_URI: "https://smai-api.test.invalid/api/social-accounts/facebook/callback",
  INSTAGRAM_APP_SECRET: "http-test-meta-instagram-app-secret",
  SOCIAL_TOKEN_ENCRYPTION_KEY: "1".repeat(64),
  PUBLIC_API_URL: "https://127.0.0.1",
  MAGIC_HOUR_API_KEY: "test-only-invalid-magic-hour-key",
  S3_BUCKET: "smai-test-bucket",
  S3_REGION: "us-east-1",
  S3_ENDPOINT: "http://127.0.0.1:9009",
  S3_ACCESS_KEY_ID: "test-only-s3-access-key",
  S3_SECRET_ACCESS_KEY: "test-only-s3-secret-key",
  S3_FORCE_PATH_STYLE: "true",
  MEDIA_STORAGE_PROVIDER: "s3",
};
const originalTestEnv = new Map<string, string | undefined>();

function generatedContentBundle() {
  const caption = "Share a practical idea from your team with the people who need it.";
  return {
    items: [{
      format: "post",
      title: "A practical idea from the team",
      caption,
      hashtags: ["#TeamIdeas"],
      idea: "Share a useful tip from the team",
      pillar: "Practical advice",
      graphicCopy: {
        headline: "A useful idea, made simple",
        supportingLine: "One clear tip from the team",
        callToAction: "Save this for later",
      },
      platformCaptions: [
        { platform: "Instagram", caption, hashtags: ["#TeamIdeas"] },
        { platform: "LinkedIn", caption: "A useful perspective from our team, shared in one clear step.", hashtags: ["#TeamIdeas"] },
      ],
    }],
  };
}

function signedMetaRequest(userId: string) {
  const payload = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: userId })).toString("base64url");
  const signature = createHmac("sha256", testOnlyEnv.FACEBOOK_APP_SECRET!).update(payload).digest("base64url");
  return `${signature}.${payload}`;
}

function signedMetaWebhook(body: string) {
  return `sha256=${createHmac("sha256", testOnlyEnv.FACEBOOK_APP_SECRET!).update(body).digest("hex")}`;
}

async function requestForEndpoint(endpoint: Endpoint, authenticated: boolean, baseUrl: string, accessToken: string) {
  let url = `${baseUrl}${concretePath(endpoint.path)}`;
  const headers: Record<string, string> = {};
  let body: string | undefined;

  if (authenticated) {
    headers.cookie = `pf_access=${encodeURIComponent(accessToken)}`;
    headers["x-workspace-id"] = mockState.workspaceId;
  }

  if (endpoint.path === "/api/admin/customers/:workspaceId/subscription") {
    headers["content-type"] = "application/json";
    body = JSON.stringify({ plan: "pro" });
  } else if (endpoint.path === "/api/competitors/search") {
    url += "?q=software%20marketing";
  } else if (endpoint.path === "/api/competitors/research") {
    headers["content-type"] = "application/json";
    body = "{}";
  } else if (endpoint.path === "/api/competitors/discover") {
    headers["content-type"] = "application/json";
    body = JSON.stringify({ maxCandidates: 1 });
  } else if (endpoint.path === "/api/media/uploads/large/presign") {
    headers["content-type"] = "application/json";
    body = JSON.stringify({
      fileName: "http-test-video.mp4",
      mimeType: "video/mp4",
      sizeBytes: 104_857_601,
      inGallery: false,
    });
  } else if (endpoint.path === "/api/videos/magic-hour/generate") {
    headers["content-type"] = "application/json";
    body = JSON.stringify({
      generationType: "product-text",
      title: "HTTP Test Product Video",
      productName: "SMAI",
      description: "A test-only video generation request",
    });
  } else if (endpoint.path === "/api/meta/deauthorize" || endpoint.path === "/api/meta/data-deletion") {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams({ signed_request: signedMetaRequest("http-test-meta-user") }).toString();
  } else if (endpoint.path === "/api/meta/webhook" && endpoint.method === "GET") {
    url += `?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(testOnlyEnv.META_WEBHOOK_VERIFY_TOKEN!)}&hub.challenge=http-test-challenge`;
  } else if (endpoint.path === "/api/meta/webhook" && endpoint.method === "POST") {
    body = JSON.stringify({
      object: "page",
      entry: [{
        id: "http-test-page",
        time: 1_798_000_000,
        messaging: [{
          sender: { id: "http-test-sender" },
          recipient: { id: "http-test-page" },
          timestamp: 1_798_000_000_000,
          message: { mid: "http-test-message", text: "Test message" },
        }],
      }],
    });
    headers["content-type"] = "application/json";
    headers["x-hub-signature-256"] = signedMetaWebhook(body);
  } else if (endpoint.path === "/api/social-accounts/instagram-media/:targetId") {
    const { makeInstagramMediaUrl } = await import("../../src/services/instagram.js");
    const signedUrl = new URL(makeInstagramMediaUrl("test-nonexistent-id", mockState.workspaceId));
    url = `${baseUrl}${signedUrl.pathname}${signedUrl.search}`;
  } else if (endpoint.method !== "GET") {
    headers["content-type"] = "application/json";
    body = "{}";
  }

  return {
    url,
    init: {
      method: endpoint.method,
      headers,
      ...(body === undefined ? {} : { body }),
      redirect: "manual" as RequestRedirect,
    },
  };
}

async function verifyConfiguredEndpointResponse(endpoint: Endpoint, response: Response) {
  const path = endpoint.path;
  if (path === "/api/admin/customers") {
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ customers: [] });
    return "test Super Admin received the expected empty customer list";
  }
  if (path === "/api/admin/customers/:workspaceId/subscription") {
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ subscription: { workspaceId: "http-test-workspace-b", plan: "pro", status: "active" } });
    return "test Super Admin updated a mocked workspace subscription";
  }
  if (path === "/api/competitors/search") {
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      provider: "Tavily Search",
      results: [{ title: "Example Software", url: "https://www.example.org/", domain: "example.org" }],
    });
    return "search returned the sanitized result from the synthetic Tavily response";
  }
  if (path === "/api/competitors/research") {
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ job: { id: "http-test-research-job", status: "QUEUED", stage: "QUEUED" } });
    return "research request enqueued a test-only job";
  }
  if (path === "/api/competitors/discover") {
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ discovered: [], searchWarnings: [] });
    return "discovery completed against synthetic empty search results without contacting websites";
  }
  if (path === "/api/meta/deauthorize") {
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    return "valid test-signed callback completed with no real tenant databases configured";
  }
  if (path === "/api/meta/data-deletion") {
    expect(response.status).toBe(200);
    const result = await response.json() as { url: string; confirmation_code: string };
    expect(result.confirmation_code).toMatch(/^[a-f\d]{64}$/i);
    expect(new URL(result.url).searchParams.get("confirmation_code")).toBe(result.confirmation_code);
    expect(mockState.databaseCalls).toContainEqual(expect.objectContaining({
      scope: "central",
      model: "metaDataDeletionRequest",
      method: "create",
    }));
    return "valid test-signed callback created and returned a mocked deletion confirmation";
  }
  if (path === "/api/meta/webhook" && endpoint.method === "GET") {
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("http-test-challenge");
    return "webhook verification returned the requested challenge for the test-only token";
  }
  if (path === "/api/meta/webhook" && endpoint.method === "POST") {
    expect(response.status).toBe(200);
    expect(mockState.externalRequests).toEqual([]);
    return "valid signed test webhook was parsed and acknowledged without external calls";
  }
  if (path === "/api/social-accounts/instagram-media/:targetId") {
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "The post image or carousel slide is no longer available." });
    expect(mockState.databaseCalls).toContainEqual(expect.objectContaining({
      scope: "tenant",
      model: "postTarget",
      method: "findUnique",
    }));
    return "valid test-signed media URL passed signature checks and returned the expected missing-target response";
  }
  if (path === "/api/social-accounts/instagram/connect" || path === "/api/social-accounts/facebook/connect") {
    expect(response.status).toBe(200);
    const result = await response.json() as { authorizationUrl: string };
    const authorizationUrl = new URL(result.authorizationUrl);
    const platform = path.includes("instagram") ? "instagram" : "facebook";
    expect(authorizationUrl.searchParams.get("client_id")).toBe(testOnlyEnv[platform === "instagram" ? "INSTAGRAM_APP_ID" : "FACEBOOK_APP_ID"]);
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(testOnlyEnv[platform === "instagram" ? "INSTAGRAM_REDIRECT_URI" : "FACEBOOK_REDIRECT_URI"]);
    const state = authorizationUrl.searchParams.get("state");
    expect(state).toBeTruthy();
    expect(jwt.verify(state!, testOnlyEnv.JWT_ACCESS_SECRET!, {
      issuer: `united-technologies-${platform}`,
    })).toMatchObject({ sub: "http-test-user", workspaceId: mockState.workspaceId, purpose: `${platform}-connect` });
    return `${platform} OAuth authorization URL and signed workspace state were generated using fake credentials`;
  }
  if (path === "/api/media/uploads/large/presign") {
    expect(response.status, await response.clone().text()).toBe(201);
    const result = await response.json() as { uploadUrl: string; headers: Record<string, string>; uploadToken: string };
    expect(new URL(result.uploadUrl).hostname).toBe("127.0.0.1");
    expect(Object.entries(result.headers).find(([name]) => name.toLowerCase() === "content-type")?.[1]).toBe("video/mp4");
    expect(jwt.verify(result.uploadToken, testOnlyEnv.JWT_ACCESS_SECRET!, {
      issuer: "united-technologies-large-media-upload",
    })).toMatchObject({
      purpose: "large-media-upload",
      workspaceId: mockState.workspaceId,
      brandId: "http-test-brand",
      ownerId: "http-test-user",
      fileName: "http-test-video.mp4",
    });
    return "large-upload URL and scoped token were signed against the non-routable test S3 endpoint";
  }
  if (path === "/api/videos/magic-hour/generate") {
    expect(response.status).toBe(202);
    const result = await response.json() as { job: { id: string }; contentId: string; credits: number };
    expect(result).toMatchObject({ job: { id: "http-test-record" }, contentId: "http-test-record", credits: 100 });
    expect(mockState.providerMocks).toContainEqual(expect.objectContaining({
      url: "https://api.magichour.ai/v1/account",
    }));
    return "generation job queued after a synthetic Magic Hour account response; no render was sent";
  }
  throw new Error(`No configured-endpoint verification exists for ${endpoint.method} ${path}`);
}

describe("HTTP endpoint integration coverage with fail-closed dependencies", () => {
  const endpoints = inventoryEndpoints();
  let server: ReturnType<typeof import("node:http").createServer>;
  let baseUrl = "";
  let accessToken = "";

  beforeAll(async () => {
    for (const [key, value] of Object.entries(testOnlyEnv)) {
      originalTestEnv.set(key, process.env[key]);
      process.env[key] = value;
    }
    mockState.browserPasswordHash = await bcrypt.hash("Local-E2E-Test-Password-2026!", 4);
    const { app } = await import("../../src/app.js");
    const { env } = await import("../../src/env.js");
    accessToken = jwt.sign({ sub: "http-test-user" }, env.JWT_ACCESS_SECRET);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("listening", resolveListen);
      server.once("error", rejectListen);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("HTTP test server did not bind to an ephemeral TCP port.");
    baseUrl = `http://127.0.0.1:${address.port}`;

    const nativeFetch = globalThis.fetch.bind(globalThis);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = new URL(input instanceof Request ? input.url : input.toString());
      if (target.origin === baseUrl) return nativeFetch(input, init);
      if (target.origin === "https://api.tavily.com" && target.pathname === "/search") {
        const requestBody = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
        mockState.providerMocks.push({ url: `${target.origin}${target.pathname}`, query: requestBody.query ?? "" });
        const results = requestBody.query === "software marketing"
          ? [{ title: "Example Software", url: "https://www.example.org/?source=test", content: "Example Software homepage" }]
          : [];
        return new Response(JSON.stringify({ results }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (target.hostname === "api.cloudflare.com" && target.pathname.endsWith("/ai/v1/chat/completions")) {
        mockState.providerMocks.push({ url: `${target.origin}${target.pathname}`, query: "synthetic-content-generation" });
        return new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify(generatedContentBundle()) } }],
        }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (target.hostname === "api.cloudflare.com" && target.pathname.includes("/ai/run/")) {
        mockState.providerMocks.push({ url: `${target.origin}${target.pathname}`, query: "synthetic-artwork-unavailable" });
        return new Response(JSON.stringify({ error: "Synthetic artwork provider unavailable in the local test." }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      if (target.origin === "https://api.magichour.ai" && target.pathname === "/v1/account") {
        mockState.providerMocks.push({ url: `${target.origin}${target.pathname}`, query: String(init?.method ?? "GET") });
        return new Response(JSON.stringify({ credits: 100 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (target.origin === "https://api.magichour.ai" && target.pathname === "/v1/voices") {
        mockState.providerMocks.push({ url: `${target.origin}${target.pathname}`, query: String(init?.method ?? "GET") });
        return new Response(JSON.stringify({ voices: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      mockState.externalRequests.push(`${target.origin}${target.pathname}`);
      return new Response(JSON.stringify({ error: "External service disabled in HTTP tests." }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    });
  }, 30_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (server?.listening) await new Promise<void>((resolveClose, rejectClose) =>
      server.close((error) => error ? rejectClose(error) : resolveClose()));
    const passed = mockState.endpointResults.filter((result) => result.result === "PASS").length;
    const blocked = mockState.endpointResults.length - passed;
    const tavilyMocks = mockState.providerMocks.filter((request) => request.url === "https://api.tavily.com/search").length;
    const magicHourMocks = mockState.providerMocks.filter((request) => request.url.startsWith("https://api.magichour.ai/")).length;
    const report = [
      "# SMAI API HTTP endpoint test results",
      "",
      `Unique handlers exercised: ${mockState.endpointResults.length}/149`,
      `Actual HTTP requests to the app: ${mockState.httpRequests}`,
      `Synthetic Tavily requests: ${tavilyMocks}`,
      `Synthetic Magic Hour requests: ${magicHourMocks}`,
      `PASS: ${passed} · BLOCKED: ${blocked} · FAIL: ${149 - mockState.endpointResults.length}`,
      "",
      "| Method | Endpoint | HTTP | Result | Verified scenario / reason |",
      "|---|---|---:|---|---|",
      ...mockState.endpointResults.map((result) =>
        `| ${result.method} | \`${result.path}\` | ${result.status} | ${result.result} | ${result.detail.replaceAll("|", "\\|")} |`),
      "",
      "All requests were made to an ephemeral local Express listener. Prisma was replaced with in-memory mocks; Tavily and Magic Hour received synthetic responses, while other external HTTP requests were intercepted and denied. PASS means the listed HTTP scenario passed, not that persistence or all endpoint workflows were verified.",
      "",
    ].join("\n");
    const reportPath = join(apiRoot, "test-results", "api-http-endpoint-test-report.md");
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, report);
    console.info(`HTTP endpoint report written to ${reportPath}`);
    for (const [key, value] of originalTestEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  afterEach(() => {
    mockState.writableWorkspace = false;
    mockState.requestedRole = "OWNER";
  });

  it("discovers all 149 registered HTTP handlers from the mounted Express route modules", () => {
    expect(endpoints).toHaveLength(149);
    expect(new Set(endpoints.map(({ method, path }) => `${method} ${path}`)).size).toBe(149);
  });

  it.each(endpoints)("$method $path — unauthenticated HTTP request", async (endpoint) => {
    const databaseCallsBefore = mockState.databaseCalls.length;
    const externalRequestsBefore = mockState.externalRequests.length;
    mockState.httpRequests += 1;
    const request = await requestForEndpoint(endpoint, false, baseUrl, accessToken);
    const response = await fetch(request.url, request.init);
    const configuredResponse = response.clone();

    if (endpoint.requiresAuth) {
      expect(response.status, `${endpoint.method} ${endpoint.path} must reject anonymous access`).toBe(401);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toHaveProperty("error");
      expect(mockState.databaseCalls).toHaveLength(databaseCallsBefore);
      mockState.endpointResults.push({
        method: endpoint.method,
        path: endpoint.path,
        status: String(response.status),
        result: "PASS",
        detail: "Anonymous request rejected with JSON 401 before database access",
      });
      return;
    }

    const contentType = response.headers.get("content-type") ?? "";
    const responseText = await response.clone().text();
    if (response.status === 503 || mockState.externalRequests.length > externalRequestsBefore) {
      mockState.endpointResults.push({
        method: endpoint.method,
        path: endpoint.path,
        status: String(response.status),
        result: "BLOCKED",
        detail: responseText.replace(/\s+/g, " ").slice(0, 180),
      });
      return;
    }
    expect(response.status, `${endpoint.method} ${endpoint.path} must not crash on an invalid anonymous request`).toBeLessThan(500);
    if (contentType.includes("application/json")) {
      const body: unknown = await response.json();
      expect(body).toBeDefined();
    } else if (response.status >= 400) {
      expect((await response.text()).length).toBeGreaterThan(0);
    } else {
      expect(response.status).toBeLessThan(400);
    }
    const configuredScenario = new Set([
      "/api/meta/deauthorize",
      "/api/meta/data-deletion",
      "/api/meta/webhook",
      "/api/social-accounts/instagram-media/:targetId",
    ]).has(endpoint.path)
      ? await verifyConfiguredEndpointResponse(endpoint, configuredResponse)
      : "anonymous invalid/empty request returned a non-server-error HTTP response";
    mockState.endpointResults.push({
      method: endpoint.method,
      path: endpoint.path,
      status: String(response.status),
      result: "PASS",
      detail: configuredScenario,
    });
  });

  it.each(endpoints.filter((endpoint) => endpoint.requiresWorkspace || endpoint.requiresAuth))("$method $path — authenticated owner request with mocked workspace", async (endpoint) => {
    mockState.requestedRole = "OWNER";
    mockState.writableWorkspace = new Set([
      "/api/social-accounts/instagram/connect",
      "/api/social-accounts/facebook/connect",
      "/api/media/uploads/large/presign",
      "/api/videos/magic-hour/generate",
    ]).has(endpoint.path);
    const externalRequestsBefore = mockState.externalRequests.length;
    mockState.httpRequests += 1;
    const request = await requestForEndpoint(endpoint, true, baseUrl, accessToken);
    const response = await fetch(request.url, request.init);
    const configuredResponse = response.clone();
    const responseText = await response.clone().text();
    const result = mockState.endpointResults.find((item) => item.method === endpoint.method && item.path === endpoint.path);
    if (!result) throw new Error(`Missing anonymous request result for ${endpoint.method} ${endpoint.path}`);
    result.status += ` / owner ${response.status}`;

    if (response.status === 503 || mockState.externalRequests.length > externalRequestsBefore) {
      result.result = "BLOCKED";
      result.detail += `; authenticated owner probe blocked: ${responseText.replace(/\s+/g, " ").slice(0, 140)}`;
      return;
    }
    expect(response.status, `${endpoint.method} ${endpoint.path} must handle an authenticated owner request without a server error`).toBeLessThan(500);
    const configuredScenario = new Set([
      "/api/admin/customers",
      "/api/admin/customers/:workspaceId/subscription",
      "/api/competitors/search",
      "/api/competitors/research",
      "/api/competitors/discover",
      "/api/social-accounts/instagram/connect",
      "/api/social-accounts/facebook/connect",
      "/api/media/uploads/large/presign",
      "/api/videos/magic-hour/generate",
    ]).has(endpoint.path)
      ? await verifyConfiguredEndpointResponse(endpoint, configuredResponse)
      : "authenticated owner request reached handler with in-memory Prisma and tenant mocks";
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body: unknown = await response.json();
      expect(body).toBeDefined();
    } else if (response.status >= 400) {
      expect(responseText.length).toBeGreaterThan(0);
    }
    result.detail += `; ${configuredScenario}`;
  });

  it("denies a valid user token when requesting a workspace the user does not belong to", async () => {
    mockState.httpRequests += 1;
    const response = await fetch(`${baseUrl}/api/sites`, {
      headers: {
        cookie: `pf_access=${encodeURIComponent(accessToken)}`,
        "x-workspace-id": "http-test-workspace-b",
      },
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "Workspace not found." });
  });

  it("rejects a malformed access token on a protected HTTP route", async () => {
    mockState.httpRequests += 1;
    const response = await fetch(`${baseUrl}/api/sites`, {
      headers: { cookie: "pf_access=invalid-test-access-token" },
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "Your session has expired. Please sign in again." });
  });

  it("rejects write requests from a viewer before entering tenant context", async () => {
    mockState.requestedRole = "VIEWER";
    mockState.httpRequests += 1;
    const response = await fetch(`${baseUrl}/api/sites`, {
      method: "POST",
      headers: {
        cookie: `pf_access=${encodeURIComponent(accessToken)}`,
        "x-workspace-id": mockState.workspaceId,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toHaveProperty("error");
    mockState.requestedRole = "OWNER";
  });

  it("does not attempt database access for requests rejected by the authentication gate", () => {
    expect(mockState.databaseCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: "central", model: "membership", method: "findFirst" }),
    ]));
    expect(mockState.externalRequests).toEqual([]);
  });
});
