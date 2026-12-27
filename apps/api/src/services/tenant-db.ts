import { setInterval } from "node:timers";
import type { NextFunction, Response } from "express";
import { Prisma, PrismaClient as TenantPrismaClient } from "../generated/tenant/index.js";
import { runWithTenantDatabaseContext, tenantDatabaseContext } from "../database-context.js";
import { centralPrisma } from "../db.js";
import { env } from "../env.js";
import { createMediaObjectReferenceKey, createMediaObjectReferenceOwnerKey, createMediaObjectScopeKey } from "./media-object-scope.js";
import { decryptTenantValue } from "./tenant-credentials.js";

type TenantQueryArgs = {
  where?: Record<string, unknown>;
  data?: Record<string, unknown> | Record<string, unknown>[];
  create?: Record<string, unknown>;
  update?: Record<string, unknown>;
  [key: string]: unknown;
};

const workspaceScopedModels = new Set(
  Prisma.dmmf.datamodel.models
    .filter((model) => model.fields.some((field) => field.name === "workspaceId"))
    .map((model) => model.name),
);
const siteScopedModels = new Set(
  Prisma.dmmf.datamodel.models
    .filter((model) => model.name !== "Site" && model.fields.some((field) => field.name === "siteId"))
    .map((model) => model.name),
);
const workspaceReadOperations = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
]);
const templateReadOperations = new Set([...workspaceReadOperations, "findUnique", "findUniqueOrThrow"]);
const immutableMediaScopeFields = new Set(["siteId", "brandId", "scopeKey", "sha256"]);
const mediaBrandScopedModels = new Set(["MediaObject", "MediaObjectReference"]);
const mediaScopeModels = new Set([...mediaBrandScopedModels, "MediaAsset"]);
const dmmfModels = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));
const nestedWriteOperations = new Set([
  "create",
  "createMany",
  "connectOrCreate",
  "upsert",
  "update",
  "updateMany",
  "connect",
  "disconnect",
  "delete",
  "deleteMany",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function nestedWriteData(operation: string, value: unknown): unknown[] {
  if (operation === "create") return Array.isArray(value) ? value : [value];
  if (!isRecord(value)) return [];
  if (operation === "createMany") return Array.isArray(value.data) ? value.data : [value.data];
  if (operation === "connectOrCreate") return [value.create];
  if (operation === "upsert") return [value.create, value.update];
  if (operation === "update" || operation === "updateMany") return [value.data ?? value];
  return [];
}

function assertNoNestedMediaScopeWrites(modelName: string, data: unknown, depth = 0): void {
  if (!isRecord(data)) {
    if (Array.isArray(data)) for (const value of data) assertNoNestedMediaScopeWrites(modelName, value, depth);
    return;
  }
  const model = dmmfModels.get(modelName);
  if (!model) return;
  const fields = new Map(model.fields.filter((field) => field.kind === "object").map((field) => [field.name, field]));
  if (depth > 0 && modelName === "MediaAsset" &&
    ["workspaceId", "siteId", "brandId", "mediaObjectId", "mediaObjectScopeKey"].some((field) =>
      Object.hasOwn(data, field))) {
    throw new Error("Media asset scope and media-object links must be changed through scoped top-level writes.");
  }

  for (const [fieldName, value] of Object.entries(data)) {
    const relation = fields.get(fieldName);
    if (!relation) continue;
    if (mediaScopeModels.has(modelName) || mediaScopeModels.has(relation.type)) {
      throw new Error("Media-object scope relations must be changed through scoped scalar writes.");
    }
    for (const operation of nestedWriteOperations) {
      if (!isRecord(value) || !Object.hasOwn(value, operation)) continue;
      for (const nestedData of nestedWriteData(operation, value[operation])) {
        assertNoNestedMediaScopeWrites(relation.type, nestedData, depth + 1);
      }
    }
  }
}

function assertMediaScopeIsImmutable(model: string, operation: string, data: Record<string, unknown> | undefined) {
  if (!data) return;
  if (model === "MediaAsset" &&
    ["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert"].includes(operation) &&
    ["siteId", "brandId", "mediaObjectId"].some((field) => isRecord(data[field]))) {
    throw new Error("Media asset scope fields must use validated scalar values.");
  }
  if (model === "MediaAsset" &&
    ["update", "updateMany", "updateManyAndReturn", "upsert"].includes(operation) &&
    (Object.hasOwn(data, "siteId") || Object.hasOwn(data, "brandId")) &&
    !Object.hasOwn(data, "mediaObjectId")) {
    throw new Error("Changing a media asset site or brand requires an explicit media-object relation.");
  }
  if (!mediaBrandScopedModels.has(model)) return;
  if (!["update", "updateMany", "updateManyAndReturn", "upsert"].includes(operation)) return;
  const fields = model === "MediaObjectReference"
    ? [...immutableMediaScopeFields, "referenceType", "referenceId", "referencePath", "referenceKey", "ownerKey"]
    : [...immutableMediaScopeFields];
  if (fields.some((field) => Object.hasOwn(data, field))) {
    throw new Error(`${model} scope and reference identity are immutable.`);
  }
}

function addMediaScopeKey(
  model: string,
  data: Record<string, unknown>,
  workspaceId: string,
  requireAssetScope = false,
  isCreate = true,
  brandId?: string | null,
) {
  if (model === "MediaObject" || model === "MediaObjectReference") {
    if (!isCreate) return data;
    const scopedBrandId = brandId === undefined ? data.brandId : brandId;
    if (brandId !== undefined && data.brandId !== undefined && data.brandId !== brandId) {
      throw new Error("The requested media brand is outside the authorized brand scope.");
    }
    const scoped = {
      ...data,
      brandId: scopedBrandId ?? null,
      scopeKey: createMediaObjectScopeKey({
        workspaceId,
        siteId: typeof data.siteId === "string" ? data.siteId : null,
        brandId: typeof scopedBrandId === "string" ? scopedBrandId : null,
      }),
    };
    if (model === "MediaObjectReference") {
      return {
        ...scoped,
        referenceKey: createMediaObjectReferenceKey({
          workspaceId,
          referenceType: String(data.referenceType ?? ""),
          referenceId: String(data.referenceId ?? ""),
          referencePath: String(data.referencePath ?? ""),
        }),
        ownerKey: createMediaObjectReferenceOwnerKey({
          workspaceId,
          referenceType: String(data.referenceType ?? ""),
          referenceId: String(data.referenceId ?? ""),
        }),
      };
    }
    return scoped;
  }
  if (model === "MediaAsset") {
    if (Object.hasOwn(data, "mediaObject")) {
      throw new Error("Media assets must use the scoped media-object ID when linking media.");
    }
    if (!Object.hasOwn(data, "mediaObjectId")) {
      if (Object.hasOwn(data, "mediaObjectScopeKey")) {
        throw new Error("A media-object scope key cannot be set without a media-object relation.");
      }
      return data;
    }
    if (brandId !== undefined && data.brandId !== undefined && data.brandId !== brandId) {
      throw new Error("The requested media brand is outside the authorized brand scope.");
    }
    if (typeof data.mediaObjectId !== "string") {
      return { ...data, mediaObjectScopeKey: null };
    }
    if (requireAssetScope &&
      (!Object.hasOwn(data, "siteId") || (brandId === undefined && !Object.hasOwn(data, "brandId")))) {
      throw new Error("Linking an existing media asset requires explicit site and brand scope.");
    }
    const scopedBrandId = brandId === undefined ? data.brandId : brandId;
    return {
      ...data,
      mediaObjectScopeKey: createMediaObjectScopeKey({
        workspaceId,
        siteId: typeof data.siteId === "string" ? data.siteId : null,
        brandId: typeof scopedBrandId === "string" ? scopedBrandId : null,
      }),
      ...(brandId !== undefined ? {
        brandId: scopedBrandId,
      } : {}),
    };
  }
  return data;
}

export function scopeTenantQueryArgs(
  model: string,
  operation: string,
  args: TenantQueryArgs,
  workspaceId: string,
  siteId: string | null = null,
  brandId?: string | null,
): TenantQueryArgs {
  for (const candidate of [
    args.data,
    args.create,
    args.update,
  ]) {
    assertNoNestedMediaScopeWrites(model, candidate);
  }
  if (!workspaceScopedModels.has(model)) return args;
  assertMediaScopeIsImmutable(model, operation, args.data && !Array.isArray(args.data) ? args.data : undefined);
  if (operation === "upsert") assertMediaScopeIsImmutable(model, operation, args.update);

  const scoped = { ...args };
  if (model === "Template" && templateReadOperations.has(operation)) {
    const where = { ...(args.where ?? {}) };
    delete where.workspaceId;
    const existingAnd = where.AND === undefined
      ? []
      : Array.isArray(where.AND)
        ? where.AND
        : [where.AND];
    where.AND = [...existingAnd, { OR: [{ workspaceId }, { workspaceId: null }] }];
    scoped.where = where;
    return scoped;
  }

  if (args.where && (
    workspaceReadOperations.has(operation) ||
    operation === "update" ||
    operation === "updateMany" ||
    operation === "updateManyAndReturn" ||
    operation === "delete" ||
    operation === "deleteMany" ||
    operation === "upsert"
  )) {
    scoped.where = { ...args.where, workspaceId };
  } else if (workspaceReadOperations.has(operation) ||
    operation === "updateMany" ||
    operation === "updateManyAndReturn" ||
    operation === "deleteMany") {
    scoped.where = { workspaceId };
  }

  if (siteId && siteScopedModels.has(model) && scoped.where) {
    scoped.where = { ...scoped.where as Record<string, unknown>, siteId };
  } else if (siteId && siteScopedModels.has(model) &&
    (workspaceReadOperations.has(operation) || operation === "updateMany" ||
      operation === "updateManyAndReturn" || operation === "deleteMany")) {
    scoped.where = { workspaceId, siteId };
  }
  if (brandId !== undefined && mediaBrandScopedModels.has(model) && scoped.where) {
    scoped.where = { ...scoped.where as Record<string, unknown>, brandId };
  }
  if (brandId !== undefined && model === "MediaAsset" &&
    [args.data, args.update].some((data) => isRecord(data) &&
      ["mediaObjectId", "siteId", "brandId"].some((field) => Object.hasOwn(data, field))) &&
    scoped.where) {
    scoped.where = { ...scoped.where as Record<string, unknown>, brandId };
  }

  if (operation === "create") {
    if (args.data && !Array.isArray(args.data)) {
      scoped.data = {
        ...args.data,
        workspaceId,
        ...(siteId && siteScopedModels.has(model)
          ? { siteId }
          : {}),
      };
      scoped.data = addMediaScopeKey(model, scoped.data as Record<string, unknown>, workspaceId, false, true, brandId);
    }
  } else if (operation === "createMany" || operation === "createManyAndReturn") {
    if (Array.isArray(args.data)) {
      scoped.data = args.data.map((record) => ({
        ...record,
        workspaceId,
        ...(siteId && siteScopedModels.has(model) ? { siteId } : {}),
      })).map((record) => addMediaScopeKey(model, record, workspaceId, false, true, brandId));
    } else if (args.data) {
      scoped.data = {
        ...args.data,
        workspaceId,
        ...(siteId && siteScopedModels.has(model) ? { siteId } : {}),
      };
      scoped.data = addMediaScopeKey(model, scoped.data as Record<string, unknown>, workspaceId, false, true, brandId);
    }
  }

  if ((operation === "update" || operation === "updateMany" ||
    operation === "updateManyAndReturn") &&
    args.data && !Array.isArray(args.data)) {
    scoped.data = {
      ...args.data,
      workspaceId,
      ...(siteId && siteScopedModels.has(model) &&
        !(model === "MediaAsset" && !Object.hasOwn(args.data, "siteId"))
        ? { siteId }
        : {}),
    };
    scoped.data = addMediaScopeKey(model, scoped.data as Record<string, unknown>, workspaceId, true, false, brandId);
  }
  if (operation === "upsert") {
    if (args.create) scoped.create = {
      ...args.create,
      workspaceId,
      ...(siteId && siteScopedModels.has(model) ? { siteId } : {}),
    };
    if (scoped.create) {
      scoped.create = addMediaScopeKey(model, scoped.create as Record<string, unknown>, workspaceId, false, true, brandId);
    }
    if (args.update) {
      scoped.update = {
        ...args.update,
        workspaceId,
        ...(siteId && siteScopedModels.has(model) &&
          !(model === "MediaAsset" && !Object.hasOwn(args.update, "siteId"))
          ? { siteId }
          : {}),
      };
      scoped.update = addMediaScopeKey(model, scoped.update as Record<string, unknown>, workspaceId, true, false, brandId);
    }
  }
  return scoped;
}

function createTenantClient(encryptedConnection: string) {
  const url = new URL(decryptTenantValue(encryptedConnection));
  url.searchParams.set("connection_limit", String(env.TENANT_DB_CONNECTION_LIMIT));
  const client = new TenantPrismaClient({ datasources: { db: { url: url.toString() } } });
  return client.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const context = tenantDatabaseContext.getStore();
          if (!context) {
            throw new Error("Workspace database context is required for tenant data access.");
          }
          if (!model) throw new Error("Tenant model is required for tenant query scoping.");
          const scopedArgs = scopeTenantQueryArgs(
            model,
            operation,
            args as TenantQueryArgs,
            context.workspaceId,
            context.siteId,
            context.brandId,
          );
          return query(scopedArgs);
        },
      },
    },
  });
}

type TenantClient = ReturnType<typeof createTenantClient>;
type ClientEntry = {
  client: TenantClient;
  activeRequests: number;
  lastUsedAt: number;
};
const clients = new Map<string, ClientEntry>();
const activeTenantWorkers = new Set<string>();

export class TenantDatabaseUnavailable extends Error {
  readonly code = "TENANT_DATABASE_UNAVAILABLE";

  constructor(message = "This workspace database is not ready yet.") {
    super(message);
    this.name = "TenantDatabaseUnavailable";
  }
}

async function evictIdleClients(now: number) {
  const idleEntries = [...clients.entries()]
    .filter(([, entry]) => entry.activeRequests === 0 && now - entry.lastUsedAt >= env.TENANT_DB_IDLE_MS)
    .sort((left, right) => left[1].lastUsedAt - right[1].lastUsedAt);
  for (const [clientKey, entry] of idleEntries) {
    if (clients.get(clientKey) !== entry) continue;
    clients.delete(clientKey);
    await entry.client.$disconnect();
  }
}

async function acquireClient(workspaceId: string) {
  const now = Date.now();
  await evictIdleClients(now);
  const mapping = await centralPrisma.tenantDatabase.findUnique({
    where: { workspaceId },
    select: {
      tenantId: true,
      shardId: true,
      encryptedConnection: true,
      status: true,
      shard: { select: { encryptedConnection: true, status: true } },
    },
  });
  if (!mapping || mapping.status !== "READY") {
    throw new TenantDatabaseUnavailable(
      mapping?.status === "FAILED"
        ? "Workspace database setup needs attention. Retry provisioning or contact support."
        : "Workspace database setup is still in progress. Try again shortly.",
    );
  }

  if (mapping.shardId && mapping.shard?.status !== "READY") {
    throw new TenantDatabaseUnavailable("The workspace shard is not ready yet. Try again shortly.");
  }
  const encryptedConnection = mapping.shardId
    ? mapping.shard?.encryptedConnection
    : mapping.encryptedConnection;
  if (!encryptedConnection) {
    throw new TenantDatabaseUnavailable("The workspace database mapping is incomplete. Contact support.");
  }
  const clientKey = mapping.shardId ?? workspaceId;
  let entry = clients.get(clientKey);
  if (!entry) {
    if (clients.size >= env.TENANT_DB_MAX_CLIENTS) {
      const idle = [...clients.entries()]
        .filter(([, candidate]) => candidate.activeRequests === 0)
        .sort((left, right) => left[1].lastUsedAt - right[1].lastUsedAt)[0];
      if (!idle) throw new TenantDatabaseUnavailable("Tenant database capacity is temporarily full. Retry shortly.");
      clients.delete(idle[0]);
      await idle[1].client.$disconnect();
    }
    entry = {
      client: createTenantClient(encryptedConnection),
      activeRequests: 0,
      lastUsedAt: now,
    };
    clients.set(clientKey, entry);
  }
  entry.activeRequests += 1;
  entry.lastUsedAt = now;
  return { entry, tenantId: mapping.tenantId, shardId: mapping.shardId };
}

function releaseClient(entry: ClientEntry) {
  entry.activeRequests = Math.max(0, entry.activeRequests - 1);
  entry.lastUsedAt = Date.now();
}

export async function runWithTenantContext<T>(
  workspaceId: string,
  callback: () => T | Promise<T>,
  siteId: string | null = null,
  brandId?: string | null,
): Promise<T> {
  if (process.env.SMAI_E2E_API_SERVER === "1") return await callback();
  const lease = await acquireClient(workspaceId);
  try {
    return await runWithTenantDatabaseContext({
      workspaceId,
      tenantId: lease.tenantId,
      shardId: lease.shardId,
      siteId,
      brandId,
      client: lease.entry.client,
    }, callback);
  } finally {
    releaseClient(lease.entry);
  }
}

export async function forEachReadyTenant(callback: (workspaceId: string) => Promise<unknown>) {
  if (process.env.SMAI_E2E_API_SERVER === "1") return;
  const tenants = await centralPrisma.tenantDatabase.findMany({
    where: { status: "READY" },
    orderBy: { createdAt: "asc" },
    select: { workspaceId: true },
  });
  for (const { workspaceId } of tenants) {
    await runWithTenantContext(workspaceId, () => callback(workspaceId));
  }
}

export async function runForEachReadyTenant(workerName: string, callback: () => Promise<unknown>) {
  if (process.env.SMAI_E2E_API_SERVER === "1") return;
  if (activeTenantWorkers.has(workerName)) return;
  activeTenantWorkers.add(workerName);
  try {
    await forEachReadyTenant(async (workspaceId) => {
      try {
        await callback();
      } catch (error) {
        console.error(`Tenant background worker "${workerName}" failed for workspace.`, { workspaceId, error });
      }
    });
  } finally {
    activeTenantWorkers.delete(workerName);
  }
}

export async function attachTenantContext(
  workspaceId: string,
  response: Response,
  next: NextFunction,
  siteId: string | null = null,
  brandId?: string | null,
) {
  if (process.env.SMAI_E2E_API_SERVER === "1") {
    next();
    return;
  }
  const lease = await acquireClient(workspaceId);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseClient(lease.entry);
  };
  response.once("finish", release);
  response.once("close", release);
  try {
    tenantDatabaseContext.run({
      workspaceId,
      tenantId: lease.tenantId,
      shardId: lease.shardId,
      siteId,
      brandId,
      client: lease.entry.client,
    }, next);
  } catch (error) {
    release();
    throw error;
  }
}

const idleCleaner = setInterval(() => {
  void evictIdleClients(Date.now()).catch((error: unknown) => {
    console.error("Could not close idle tenant database clients.", error);
  });
}, Math.min(env.TENANT_DB_IDLE_MS, 60_000));
idleCleaner.unref();

export async function closeTenantClients() {
  clearInterval(idleCleaner);
  const entries = [...clients.values()];
  clients.clear();
  await Promise.all(entries.map((entry) => entry.client.$disconnect()));
}
