import { createHash } from "node:crypto";
import type { PrismaClient as LegacyPrismaClient } from "@prisma/client";
import type { PrismaClient as CentralPrismaClient } from "../generated/central/index.js";
import type { PrismaClient as TenantPrismaClient } from "../generated/tenant/index.js";

type TenantOnlyModels = Pick<
  TenantPrismaClient,
  "inboxAutomationConfig" | "inboxAutomationRule" | "inboxAutomationEvent" | "site"
>;
type MockRecord = Record<string, unknown>;

export const e2eState = {
  browserReady: false,
  passwordHash: "",
  databaseCalls: [] as Array<{ scope: string; model: string; method: string }>,
  externalRequests: [] as string[],
  providerMocks: [] as Array<{ url: string; provider: string }>,
  generatedContent: new Map<string, MockRecord>(),
  contentVersions: new Map<string, MockRecord>(),
  designs: new Map<string, MockRecord>(),
  posts: new Map<string, MockRecord>(),
  mediaAssets: new Map<string, MockRecord>(),
  mediaObjects: new Map<string, MockRecord>(),
  mediaObjectReferences: new Map<string, MockRecord>(),
  storedObjects: new Map<string, Uint8Array>(),
};

function brandFixture() {
  return {
    id: "http-test-brand",
    workspaceId: "http-test-workspace-a",
    name: "HTTP Test Brand",
    timezone: "UTC",
    profile: {
      industry: "Software",
      description: "Tools for small creative teams.",
      products: "A practical planning product",
      audience: "Small creative teams",
      offers: "",
      tone: "Clear and confident",
      brandVoiceRules: [],
      bannedWords: [],
      goals: ["awareness"],
      preferredPlatforms: ["Instagram"],
    },
    kit: { colors: ["#112233"], fonts: ["Inter"], templateIds: [], logoUrl: null },
    instagramAutopilotRuns: [],
  };
}

function workspaceMembership(userId: string) {
  const viewer = userId === "http-e2e-viewer";
  return {
    role: viewer ? "VIEWER" : "OWNER",
    user: { email: viewer ? "viewer@e2e.example.test" : "owner@e2e.example.test" },
    workspace: {
      id: "http-test-workspace-a",
      name: "Local E2E Workspace",
      resellerId: null,
      billingWorkspaceId: null,
      status: "ACTIVE",
      trialEndsAt: new Date(Date.now() + 14 * 86_400_000),
      subscription: { status: "active", plan: "pro" },
      billingWorkspace: null,
    },
  };
}

function createDatabaseMock<T extends object>(scope: string): T {
  return new Proxy({} as T, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      if (property === "$queryRaw") return async () => {
        e2eState.databaseCalls.push({ scope, model: "$client", method: property });
        return [];
      };
      if (property === "$executeRaw") return async () => {
        e2eState.databaseCalls.push({ scope, model: "$client", method: property });
        return 0;
      };
      if (property === "$transaction") return async (operation: unknown) => {
        e2eState.databaseCalls.push({ scope, model: "$client", method: property });
        return typeof operation === "function"
          ? operation(createDatabaseMock<object>(scope))
          : Promise.all(operation as Promise<unknown>[]);
      };
      return new Proxy({}, {
        get(_model, method) {
          if (typeof method !== "string") return undefined;
          return async (args: MockRecord = {}) => {
            e2eState.databaseCalls.push({ scope, model: property, method });
            const where = (args.where ?? {}) as MockRecord;

            if (scope === "tenant" && property === "user" && method === "findUnique") {
              const users = [
                { id: "http-e2e-owner", email: "owner@e2e.example.test", name: "Local E2E Owner" },
                { id: "http-e2e-viewer", email: "viewer@e2e.example.test", name: "Local E2E Viewer" },
              ];
              const user = users.find((item) => item.id === where.id || item.email === where.email);
              return user ? { ...user, passwordHash: e2eState.passwordHash } : null;
            }
            if (scope === "central" && property === "user" && method === "findUnique") {
              if (where.id === "http-e2e-owner") return { name: "Local E2E Owner", email: "owner@e2e.example.test" };
              if (where.id === "http-e2e-viewer") return { name: "Local E2E Viewer", email: "viewer@e2e.example.test" };
              return null;
            }
            if (scope === "central" && property === "membership" && method === "findFirst") {
              if (!["http-e2e-owner", "http-e2e-viewer"].includes(String(where.userId)) ||
                (where.workspaceId && where.workspaceId !== "http-test-workspace-a")) return null;
              return workspaceMembership(String(where.userId));
            }
            if (scope === "central" && property === "membership" && method === "findMany") {
              if (!["http-e2e-owner", "http-e2e-viewer"].includes(String(where.userId))) return [];
              const membership = workspaceMembership(String(where.userId));
              return [{
                role: membership.role,
                workspace: {
                  ...membership.workspace,
                  tenantDatabase: { status: "READY" },
                  reseller: null,
                },
              }];
            }
            if (scope === "central" && property === "tenantDatabase" && method === "findUnique") {
              return where.workspaceId === "http-test-workspace-a" ? { status: "READY" } : null;
            }
            if (property === "brand" && ["findFirst", "findUnique", "findUniqueOrThrow"].includes(method)) {
              return brandFixture();
            }
            if (property === "brand" && method === "findMany") return [brandFixture()];

            if (scope === "tenant" && property === "generatedContent") {
              if (method === "findFirst" || method === "findUnique") {
                const record = typeof where.id === "string" ? e2eState.generatedContent.get(where.id) : undefined;
                return record && (!where.workspaceId || record.workspaceId === where.workspaceId) ? record : null;
              }
              if (method === "create") {
                const data = (args.data ?? {}) as MockRecord;
                const id = `http-e2e-content-${e2eState.generatedContent.size + 1}`;
                const record = { id, createdAt: new Date(), ...data };
                e2eState.generatedContent.set(id, record);
                return record;
              }
              if (method === "count") return e2eState.generatedContent.size;
            }
            if (scope === "tenant" && property === "design") {
              if (method === "findFirst" || method === "findUnique") {
                const record = typeof where.id === "string" ? e2eState.designs.get(where.id) : undefined;
                return record && (!where.workspaceId || record.workspaceId === where.workspaceId) ? record : null;
              }
              if (method === "create") {
                const data = (args.data ?? {}) as MockRecord;
                const id = `http-e2e-design-${e2eState.designs.size + 1}`;
                const record = { id, createdAt: new Date(), updatedAt: new Date(), ...data };
                e2eState.designs.set(id, record);
                return record;
              }
            }
            if (scope === "tenant" && property === "contentVersion") {
              if (method === "aggregate") {
                const matches = [...e2eState.contentVersions.values()].filter((record) =>
                  record.workspaceId === where.workspaceId &&
                  (where.generatedContentId === undefined || record.generatedContentId === where.generatedContentId) &&
                  (where.designId === undefined || record.designId === where.designId),
                );
                const version = matches.reduce<number | null>((latest, record) =>
                  typeof record.version === "number" && (latest === null || record.version > latest) ? record.version : latest,
                null);
                return { _max: { version } };
              }
              if (method === "create") {
                const data = (args.data ?? {}) as MockRecord;
                const id = `http-e2e-version-${e2eState.contentVersions.size + 1}`;
                const record = { id, createdAt: new Date(), ...data };
                e2eState.contentVersions.set(id, record);
                return record;
              }
              if (method === "findFirst" || method === "findUnique") {
                const record = typeof where.id === "string" ? e2eState.contentVersions.get(where.id) : undefined;
                if (!record || (where.workspaceId && record.workspaceId !== where.workspaceId)) return null;
                return {
                  ...record,
                  design: typeof record.designId === "string" ? e2eState.designs.get(record.designId) ?? null : null,
                  generatedContent: typeof record.generatedContentId === "string"
                    ? e2eState.generatedContent.get(record.generatedContentId) ?? null
                    : null,
                };
              }
            }
            if (scope === "tenant" && property === "mediaObject") {
              if (method === "create") {
                const data = (args.data ?? {}) as MockRecord;
                const id = typeof data.id === "string" ? data.id : `http-e2e-object-${e2eState.mediaObjects.size + 1}`;
                const record = { id, deletedAt: null, ...data };
                e2eState.mediaObjects.set(id, record);
                return record;
              }
              if (method === "findFirst" || method === "findUnique") {
                return [...e2eState.mediaObjects.values()].find((record) =>
                  Object.entries(where).every(([key, value]) => {
                    if (value === null) return record[key] == null;
                    return record[key] === value;
                  }),
                ) ?? null;
              }
              if (method === "findMany") {
                return [...e2eState.mediaObjects.values()].filter((record) =>
                  Object.entries(where).every(([key, value]) => {
                    if (value === null) return record[key] == null;
                    if (value && typeof value === "object" && "in" in value) {
                      return ((value as { in: unknown[] }).in).includes(record[key]);
                    }
                    return record[key] === value;
                  }),
                );
              }
            }
            if (scope === "tenant" && property === "mediaObjectReference") {
              if (method === "deleteMany") {
                const matches = [...e2eState.mediaObjectReferences.entries()].filter(([, record]) =>
                  Object.entries(where).every(([key, value]) => record[key] === value),
                );
                for (const [id] of matches) e2eState.mediaObjectReferences.delete(id);
                return { count: matches.length };
              }
              if (method === "createMany") {
                const rows = (args.data ?? []) as MockRecord[];
                rows.forEach((record) => {
                  e2eState.mediaObjectReferences.set(
                    `${e2eState.mediaObjectReferences.size + 1}`,
                    record,
                  );
                });
                return { count: rows.length };
              }
            }
            if (scope === "tenant" && property === "post" && method === "create") {
              const data = (args.data ?? {}) as MockRecord;
              const id = `http-e2e-post-${e2eState.posts.size + 1}`;
              const record = { id, createdAt: new Date(), ...data };
              e2eState.posts.set(id, record);
              return record;
            }
            if (scope === "tenant" && property === "mediaAsset") {
              if (method === "findFirst" || method === "findUnique") {
                const record = typeof where.id === "string" ? e2eState.mediaAssets.get(where.id) : undefined;
                return record && (!where.workspaceId || record.workspaceId === where.workspaceId) ? record : null;
              }
              if (method === "findMany") {
                return [...e2eState.mediaAssets.values()].filter((record) =>
                  (!where.workspaceId || record.workspaceId === where.workspaceId) &&
                  (!where.brandId || record.brandId === where.brandId) &&
                  (where.inGallery === undefined || record.inGallery === where.inGallery),
                );
              }
              if (method === "create") {
                const data = (args.data ?? {}) as MockRecord;
                const id = typeof data.id === "string" ? data.id : `http-e2e-media-${e2eState.mediaAssets.size + 1}`;
                const record = { id, createdAt: new Date(), ...data };
                e2eState.mediaAssets.set(id, record);
                return record;
              }
              if (method === "update") {
                const id = String(where.id ?? "");
                const record = e2eState.mediaAssets.get(id);
                if (!record) return null;
                const updated = { ...record, ...((args.data ?? {}) as MockRecord) };
                e2eState.mediaAssets.set(id, updated);
                return updated;
              }
            }

            if (["findMany", "groupBy"].includes(method)) return [];
            if (method === "count") return 0;
            if (method === "aggregate") {
              return property === "contentVersion" ? { _max: { version: null } } : {};
            }
            if (["findFirst", "findUnique", "findFirstOrThrow", "findUniqueOrThrow"].includes(method)) return null;
            if (["updateMany", "deleteMany", "createMany"].includes(method)) return { count: 0 };
            if (["create", "upsert", "update"].includes(method)) {
              const data = method === "upsert"
                ? ((args.create ?? args.update ?? {}) as MockRecord)
                : ((args.data ?? {}) as MockRecord);
              return { id: "http-e2e-record", ...data };
            }
            if (method === "delete") return { id: "http-e2e-record" };
            throw new Error(`E2E in-memory Prisma mock is not configured for ${scope}.${property}.${method}`);
          };
        },
      });
    },
  });
}

export const centralPrisma = createDatabaseMock<CentralPrismaClient>("central");
export const prisma = createDatabaseMock<LegacyPrismaClient & TenantOnlyModels>("tenant");

export const e2eStorage = {
  putStoredObject(key: string, bytes: Uint8Array) {
    e2eState.storedObjects.set(key, Uint8Array.from(bytes));
  },
  hashStoredObject(key: string) {
    const stored = e2eState.storedObjects.get(key);
    if (!stored) throw new Error("The requested E2E object is missing from in-memory storage.");
    const bytes = Buffer.from(stored);
    return {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.length,
      prefix: bytes.subarray(0, 16),
    };
  },
  readStoredBytes(storageKey: string, fileData: Uint8Array | null) {
    const key = storageKey.startsWith("s3://") ? storageKey.slice("s3://".length) : storageKey;
    const stored = e2eState.storedObjects.get(key);
    return stored ? Buffer.from(stored) : fileData ? Buffer.from(fileData) : null;
  },
  deleteStoredObject(key: string) {
    e2eState.storedObjects.delete(key);
  },
};

export function resetE2EState() {
  e2eState.databaseCalls.length = 0;
  e2eState.externalRequests.length = 0;
  e2eState.providerMocks.length = 0;
  e2eState.generatedContent.clear();
  e2eState.contentVersions.clear();
  e2eState.designs.clear();
  e2eState.posts.clear();
  e2eState.mediaAssets.clear();
  e2eState.mediaObjects.clear();
  e2eState.mediaObjectReferences.clear();
  e2eState.storedObjects.clear();
}
