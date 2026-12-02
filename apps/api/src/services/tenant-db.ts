import { setInterval } from "node:timers";
import type { NextFunction, Response } from "express";
import { PrismaClient as TenantPrismaClient } from "../generated/tenant/index.js";
import { tenantDatabaseContext } from "../database-context.js";
import { centralPrisma } from "../db.js";
import { env } from "../env.js";
import { decryptTenantValue } from "./tenant-credentials.js";

type TenantClient = InstanceType<typeof TenantPrismaClient>;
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

function createTenantClient(encryptedConnection: string) {
  const url = new URL(decryptTenantValue(encryptedConnection));
  url.searchParams.set("connection_limit", String(env.TENANT_DB_CONNECTION_LIMIT));
  return new TenantPrismaClient({ datasources: { db: { url: url.toString() } } });
}

async function evictIdleClients(now: number) {
  const idleEntries = [...clients.entries()]
    .filter(([, entry]) => entry.activeRequests === 0 && now - entry.lastUsedAt >= env.TENANT_DB_IDLE_MS)
    .sort((left, right) => left[1].lastUsedAt - right[1].lastUsedAt);
  for (const [workspaceId, entry] of idleEntries) {
    if (clients.get(workspaceId) !== entry) continue;
    clients.delete(workspaceId);
    await entry.client.$disconnect();
  }
}

async function acquireClient(workspaceId: string) {
  const now = Date.now();
  await evictIdleClients(now);
  const mapping = await centralPrisma.tenantDatabase.findUnique({
    where: { workspaceId },
    select: { encryptedConnection: true, status: true },
  });
  if (!mapping || mapping.status !== "READY") {
    throw new TenantDatabaseUnavailable(
      mapping?.status === "FAILED"
        ? "Workspace database setup needs attention. Retry provisioning or contact support."
        : "Workspace database setup is still in progress. Try again shortly.",
    );
  }

  let entry = clients.get(workspaceId);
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
      client: createTenantClient(mapping.encryptedConnection),
      activeRequests: 0,
      lastUsedAt: now,
    };
    clients.set(workspaceId, entry);
  }
  entry.activeRequests += 1;
  entry.lastUsedAt = now;
  return entry;
}

function releaseClient(entry: ClientEntry) {
  entry.activeRequests = Math.max(0, entry.activeRequests - 1);
  entry.lastUsedAt = Date.now();
}

export async function runWithTenantContext<T>(workspaceId: string, callback: () => T | Promise<T>): Promise<T> {
  const entry = await acquireClient(workspaceId);
  try {
    return await tenantDatabaseContext.run({ workspaceId, client: entry.client }, callback);
  } finally {
    releaseClient(entry);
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
) {
  const entry = await acquireClient(workspaceId);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseClient(entry);
  };
  response.once("finish", release);
  response.once("close", release);
  try {
    tenantDatabaseContext.run({ workspaceId, client: entry.client }, next);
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
