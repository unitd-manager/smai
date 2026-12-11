import { setInterval } from "node:timers";
import type { NextFunction, Response } from "express";
import { Prisma, PrismaClient as TenantPrismaClient } from "../generated/tenant/index.js";
import { runWithTenantDatabaseContext, tenantDatabaseContext } from "../database-context.js";
import { centralPrisma } from "../db.js";
import { env } from "../env.js";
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

export function scopeTenantQueryArgs(
  model: string,
  operation: string,
  args: TenantQueryArgs,
  workspaceId: string,
  siteId: string | null = null,
): TenantQueryArgs {
  if (!workspaceScopedModels.has(model)) return args;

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

  if (operation === "create") {
    if (args.data && !Array.isArray(args.data)) {
      scoped.data = {
        ...args.data,
        workspaceId,
        ...(siteId && siteScopedModels.has(model)
          ? { siteId }
          : {}),
      };
    }
  } else if (operation === "createMany" || operation === "createManyAndReturn") {
    if (Array.isArray(args.data)) {
      scoped.data = args.data.map((record) => ({
        ...record,
        workspaceId,
        ...(siteId && siteScopedModels.has(model) ? { siteId } : {}),
      }));
    } else if (args.data) {
      scoped.data = {
        ...args.data,
        workspaceId,
        ...(siteId && siteScopedModels.has(model) ? { siteId } : {}),
      };
    }
  }

  if ((operation === "update" || operation === "updateMany" ||
    operation === "updateManyAndReturn") &&
    args.data && !Array.isArray(args.data)) {
    scoped.data = {
      ...args.data,
      workspaceId,
      ...(siteId && siteScopedModels.has(model) ? { siteId } : {}),
    };
  }
  if (operation === "upsert") {
    if (args.create) scoped.create = {
      ...args.create,
      workspaceId,
      ...(siteId && siteScopedModels.has(model) ? { siteId } : {}),
    };
    if (args.update) scoped.update = {
      ...args.update,
      workspaceId,
      ...(siteId && siteScopedModels.has(model) ? { siteId } : {}),
    };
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
          if (!model || !workspaceScopedModels.has(model)) return query(args);
          const scopedArgs = scopeTenantQueryArgs(
            model,
            operation,
            args as TenantQueryArgs,
            context.workspaceId,
            context.siteId,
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
): Promise<T> {
  const lease = await acquireClient(workspaceId);
  try {
    return await runWithTenantDatabaseContext({
      workspaceId,
      tenantId: lease.tenantId,
      shardId: lease.shardId,
      siteId,
      client: lease.entry.client,
    }, callback);
  } finally {
    releaseClient(lease.entry);
  }
}

export async function forEachReadyTenant(callback: (workspaceId: string) => Promise<unknown>) {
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
) {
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
