import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type AccountType, type EmailType } from "@prisma/client";
import { Prisma as CentralPrisma } from "../generated/central/index.js";
import { PrismaClient as CentralPrismaClient } from "../generated/central/index.js";
import { PrismaClient as TenantPrismaClient } from "../generated/tenant/index.js";
import { centralPrisma } from "../db.js";
import { env } from "../env.js";
import { decryptTenantValue, createTenantShardConnection, encryptTenantValue } from "./tenant-credentials.js";
import { starterTemplates } from "./template-library.js";

type BootstrapData = {
  companyWebsite?: string;
  accountType: AccountType;
  emailType: EmailType;
  segment: string;
  actorId: string;
  creationEvent: "workspace.created" | "agency.client_workspace.created" | "tenant.workspace.reinitialized";
};

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tenantSchemaPath = resolve(apiRoot, "prisma/tenant/schema.prisma");
const require = createRequire(import.meta.url);
const prismaCliPath = require.resolve("prisma/build/index.js");
let provisioner: CentralPrismaClient | null = null;
let workerRunning = false;

function configured() {
  return Boolean(env.CENTRAL_DATABASE_URL && env.TENANT_DATABASE_ADMIN_URL && env.TENANT_DB_ENCRYPTION_KEY);
}

export function assertTenantProvisioningConfigured() {
  if (!configured()) {
    throw new Error("Workspace registration is unavailable until central DB, tenant provisioner, and encryption settings are configured.");
  }
}

export async function registerTenantDatabase(
  tx: CentralPrisma.TransactionClient,
  workspaceId: string,
  bootstrap: BootstrapData,
) {
  assertTenantProvisioningConfigured();
  const allocatorId = "workspace-shard-allocation";
  await tx.$queryRaw`SELECT id FROM TenantShardAllocator WHERE id = ${allocatorId} FOR UPDATE`;
  const allocator = await tx.tenantShardAllocator.findUnique({ where: { id: allocatorId } });
  if (!allocator) {
    throw new Error("Tenant shard allocator is not initialized. Apply central database migrations before registering workspaces.");
  }
  const shards = await tx.tenantShard.findMany({
    where: { status: { in: ["QUEUED", "PROVISIONING", "RETRY_WAIT", "READY"] } },
    orderBy: { shardNumber: "asc" },
  });
  let shard = shards.find((candidate) => candidate.assignedWorkspaceCount < candidate.capacity);
  if (!shard) {
    const id = randomUUID();
    const credentials = createTenantShardConnection(id, allocator.nextShardNumber);
    shard = await tx.tenantShard.create({
      data: {
        id,
        shardNumber: allocator.nextShardNumber,
        databaseName: credentials.databaseName,
        databaseUser: credentials.databaseUser,
        encryptedConnection: credentials.encryptedConnection,
        capacity: env.TENANT_WORKSPACES_PER_DATABASE,
      },
    });
    await tx.tenantShardAllocator.update({
      where: { id: allocatorId },
      data: { nextShardNumber: { increment: 1 } },
    });
  }
  const reserved = await tx.tenantShard.updateMany({
    where: {
      id: shard.id,
      assignedWorkspaceCount: shard.assignedWorkspaceCount,
      capacity: { gt: shard.assignedWorkspaceCount },
      status: { in: ["QUEUED", "PROVISIONING", "RETRY_WAIT", "READY"] },
    },
    data: { assignedWorkspaceCount: { increment: 1 } },
  });
  if (reserved.count !== 1) {
    throw new Error("Tenant shard capacity changed during allocation; retry workspace registration.");
  }
  return tx.tenantDatabase.create({
    data: {
      workspaceId,
      shardId: shard.id,
      encryptedBootstrapData: encryptTenantValue(JSON.stringify(bootstrap)),
      status: "QUEUED",
      nextAttemptAt: new Date(),
    },
  });
}

function getProvisioner() {
  if (!env.TENANT_DATABASE_ADMIN_URL) {
    throw new Error("TENANT_DATABASE_ADMIN_URL is not configured.");
  }
  provisioner ??= new CentralPrismaClient({
    datasources: { db: { url: env.TENANT_DATABASE_ADMIN_URL } },
  });
  return provisioner;
}

function quoteIdentifier(identifier: string) {
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(identifier)) {
    throw new Error("Generated tenant database identifier is invalid.");
  }
  return `\`${identifier}\``;
}

function quoteLiteral(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

async function createDatabaseAndUser(input: {
  databaseName: string;
  databaseUser: string;
  encryptedConnection: string;
}) {
  const admin = getProvisioner();
  const databaseUrl = new URL(decryptTenantValue(input.encryptedConnection));
  const urlDatabaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\/+/, ""));
  const urlDatabaseUser = decodeURIComponent(databaseUrl.username);
  if (urlDatabaseName !== input.databaseName || urlDatabaseUser !== input.databaseUser) {
    throw new Error("Stored tenant database credentials do not match the registry mapping.");
  }
  const password = decodeURIComponent(databaseUrl.password);
  const database = quoteIdentifier(input.databaseName);
  const user = quoteLiteral(input.databaseUser);
  const host = quoteLiteral("%");
  await admin.$executeRawUnsafe(
    `CREATE DATABASE IF NOT EXISTS ${database} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );
  await admin.$executeRawUnsafe(
    `CREATE USER IF NOT EXISTS ${user}@${host} IDENTIFIED BY ${quoteLiteral(password)}`,
  );
  await admin.$executeRawUnsafe(`GRANT ALL PRIVILEGES ON ${database}.* TO ${user}@${host}`);
  return databaseUrl.toString();
}

async function latestTenantSchemaVersion() {
  const migrationFolders = await import("node:fs/promises").then(({ readdir }) =>
    readdir(resolve(apiRoot, "prisma/tenant/migrations"), { withFileTypes: true }),
  );
  return migrationFolders.filter((item) => item.isDirectory()).map((item) => item.name).sort().at(-1) ?? null;
}

function runTenantMigrations(databaseUrl: string) {
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [
      prismaCliPath,
      "migrate",
      "deploy",
      "--schema",
      tenantSchemaPath,
    ], {
      cwd: apiRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-3000); });
    child.once("error", rejectPromise);
    child.once("close", (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      const safeDetail = stderr
        .replace(/mysql:\/\/[^\s@]+@[^\s]+/gi, "[tenant database URL]")
        .replace(/password=[^\s&]+/gi, "password=[redacted]")
        .trim();
      rejectPromise(new Error(`Tenant schema migration failed (exit ${code ?? "unknown"}). ${safeDetail}`));
    });
  });
}

function parseBootstrapData(encryptedBootstrapData: string | null): BootstrapData {
  if (!encryptedBootstrapData) throw new Error("Tenant bootstrap data is missing.");
  const parsed: unknown = JSON.parse(decryptTenantValue(encryptedBootstrapData));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Tenant bootstrap data is invalid.");
  }
  const value = parsed as Record<string, unknown>;
  const accountTypes: AccountType[] = ["BUSINESS", "AGENCY", "CREATOR", "PERSONAL"];
  const emailTypes: EmailType[] = ["WORK", "FREE"];
  if (!accountTypes.includes(value.accountType as AccountType) ||
    !emailTypes.includes(value.emailType as EmailType) ||
    typeof value.segment !== "string" ||
    typeof value.actorId !== "string" ||
    !["workspace.created", "agency.client_workspace.created", "tenant.workspace.reinitialized"].includes(String(value.creationEvent)) ||
    (value.companyWebsite !== undefined && typeof value.companyWebsite !== "string")) {
    throw new Error("Tenant bootstrap data is invalid.");
  }
  return {
    ...(typeof value.companyWebsite === "string" ? { companyWebsite: value.companyWebsite } : {}),
    accountType: value.accountType as AccountType,
    emailType: value.emailType as EmailType,
    segment: value.segment,
    actorId: value.actorId,
    creationEvent: value.creationEvent as BootstrapData["creationEvent"],
  };
}

async function initializeTenant(input: {
  workspaceId: string;
  resellerId: string | null;
  encryptedConnection: string;
  encryptedBootstrapData: string | null;
}) {
  const url = decryptTenantValue(input.encryptedConnection);
  const tenant = new TenantPrismaClient({ datasources: { db: { url } } });
  try {
    const workspace = await centralPrisma.workspace.findUnique({
      where: { id: input.workspaceId },
      select: { name: true },
    });
    if (!workspace) throw new Error("The central workspace was removed during tenant provisioning.");
    const bootstrap = parseBootstrapData(input.encryptedBootstrapData);
    await tenant.$transaction(async (tx) => {
      await tx.workspace.upsert({
        where: { id: input.workspaceId },
        create: { id: input.workspaceId },
        update: {},
      });
      const existingBrand = await tx.brand.findFirst({
        where: { workspaceId: input.workspaceId },
        select: { id: true },
      });
      if (existingBrand) return;
      const brand = await tx.brand.create({
        data: {
          workspaceId: input.workspaceId,
          resellerId: input.resellerId,
          name: workspace.name,
        },
        select: { id: true },
      });
      const website = bootstrap.companyWebsite?.trim() || null;
      const siteUrl = website ? new URL(website) : null;
      const site = siteUrl
        ? await tx.site.create({
            data: {
              workspaceId: input.workspaceId,
              name: siteUrl.hostname,
              url: siteUrl.toString(),
              normalizedHost: siteUrl.hostname.toLowerCase(),
            },
            select: { siteId: true },
          })
        : null;
      await tx.companyProfile.create({
        data: {
          workspaceId: input.workspaceId,
          resellerId: input.resellerId,
          brandId: brand.id,
          siteId: site?.siteId,
          companyWebsite: bootstrap.companyWebsite,
          accountType: bootstrap.accountType,
          emailType: bootstrap.emailType,
          segment: bootstrap.segment,
        },
      });
      for (const template of starterTemplates) {
        await tx.template.upsert({
          where: { id: template.id },
          update: {
            name: template.name,
            format: template.format,
            language: template.language,
            templateJson: template.templateJson,
            active: true,
          },
          create: {
            id: template.id,
            name: template.name,
            format: template.format,
            language: template.language,
            templateJson: template.templateJson,
            workspaceId: null,
            resellerId: null,
            active: true,
          },
        });
      }
      await tx.auditLog.create({
        data: {
          workspaceId: input.workspaceId,
          actorId: bootstrap.actorId || null,
          action: bootstrap.creationEvent,
          targetType: "workspace",
          targetId: input.workspaceId,
          metadata: {
            accountType: bootstrap.accountType,
            segment: bootstrap.segment,
          },
        },
      });
    }, { maxWait: 10_000, timeout: 120_000 });
  } finally {
    await tenant.$disconnect();
  }
}

function redactError(error: unknown) {
  const message = error instanceof Error ? error.message : "Unexpected tenant provisioning error.";
  return message
    .replace(/mysql:\/\/[^\s@]+@[^\s]+/gi, "[tenant database URL]")
    .replace(/password=[^\s&]+/gi, "password=[redacted]")
    .slice(0, 2000);
}

async function provisionShard(mapping: {
  id: string;
  databaseName: string;
  databaseUser: string;
  encryptedConnection: string;
}) {
  const databaseUrl = await createDatabaseAndUser(mapping);
  await runTenantMigrations(databaseUrl);
  const schemaVersion = await latestTenantSchemaVersion();
  if (!schemaVersion) throw new Error("No tenant database migrations were found.");
  await centralPrisma.tenantShard.update({
    where: { id: mapping.id },
    data: {
      status: "READY",
      schemaVersion,
      lastError: null,
      lockedAt: null,
      nextAttemptAt: new Date(),
      provisionedAt: new Date(),
    },
  });
}

async function provisionLegacyTenant(mapping: {
  id: string;
  workspaceId: string;
  databaseName: string | null;
  databaseUser: string | null;
  encryptedConnection: string | null;
  encryptedBootstrapData: string | null;
}) {
  if (!mapping.databaseName || !mapping.databaseUser || !mapping.encryptedConnection) {
    throw new Error("Legacy workspace database credentials are incomplete.");
  }
  const workspace = await centralPrisma.workspace.findUnique({
    where: { id: mapping.workspaceId },
    select: { resellerId: true },
  });
  if (!workspace) throw new Error("The central workspace is missing.");
  const databaseUrl = await createDatabaseAndUser({
    databaseName: mapping.databaseName,
    databaseUser: mapping.databaseUser,
    encryptedConnection: mapping.encryptedConnection,
  });
  await runTenantMigrations(databaseUrl);
  await initializeTenant({
    workspaceId: mapping.workspaceId,
    resellerId: workspace.resellerId,
    encryptedConnection: mapping.encryptedConnection,
    encryptedBootstrapData: mapping.encryptedBootstrapData,
  });
  const schemaVersion = await latestTenantSchemaVersion();
  await centralPrisma.tenantDatabase.update({
    where: { id: mapping.id },
    data: {
      status: "READY",
      schemaVersion,
      encryptedBootstrapData: null,
      lastError: null,
      lockedAt: null,
      nextAttemptAt: new Date(),
      provisionedAt: new Date(),
    },
  });
}

async function migratePendingTenantSchemas() {
  if (!configured()) return;
  const latestSchemaVersion = await latestTenantSchemaVersion();
  if (!latestSchemaVersion) throw new Error("No tenant database migrations were found.");

  const now = new Date();
  const staleBefore = new Date(now.getTime() - 30 * 60 * 1000);
  const shardCandidates = await centralPrisma.tenantShard.findMany({
    where: {
      status: "READY",
      nextAttemptAt: { lte: now },
      AND: [
        { OR: [{ schemaVersion: null }, { schemaVersion: { lt: latestSchemaVersion } }] },
        { OR: [{ lockedAt: null }, { lockedAt: { lte: staleBefore } }] },
      ],
    },
    orderBy: { shardNumber: "asc" },
    take: 2,
    select: { id: true, encryptedConnection: true, schemaVersion: true },
  });

  for (const candidate of shardCandidates) {
    const claimed = await centralPrisma.tenantShard.updateMany({
      where: {
        id: candidate.id,
        status: "READY",
        schemaVersion: candidate.schemaVersion,
        OR: [{ lockedAt: null }, { lockedAt: { lte: staleBefore } }],
      },
      data: { lockedAt: now, lastError: null },
    });
    if (claimed.count !== 1) continue;

    try {
      await runTenantMigrations(decryptTenantValue(candidate.encryptedConnection));
      await centralPrisma.tenantShard.update({
        where: { id: candidate.id },
        data: {
          schemaVersion: latestSchemaVersion,
          lockedAt: null,
          lastError: null,
          nextAttemptAt: new Date(),
        },
      });
      console.info("Tenant shard database schema was updated.", { shardId: candidate.id, schemaVersion: latestSchemaVersion });
    } catch (error) {
      const message = redactError(error);
      await centralPrisma.tenantShard.update({
        where: { id: candidate.id },
        data: {
          lockedAt: null,
          lastError: message,
          nextAttemptAt: new Date(Date.now() + 5 * 60 * 1000),
        },
      });
      console.error("Tenant shard database schema update failed; it will retry.", {
        shardId: candidate.id,
        error: message,
      });
    }
  }

  const legacyCandidates = await centralPrisma.tenantDatabase.findMany({
    where: {
      shardId: null,
      status: "READY",
      nextAttemptAt: { lte: now },
      AND: [
        { OR: [{ schemaVersion: null }, { schemaVersion: { lt: latestSchemaVersion } }] },
        { OR: [{ lockedAt: null }, { lockedAt: { lte: staleBefore } }] },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: 2,
    select: { id: true, workspaceId: true, encryptedConnection: true, schemaVersion: true },
  });
  for (const candidate of legacyCandidates) {
    if (!candidate.encryptedConnection) continue;
    const claimed = await centralPrisma.tenantDatabase.updateMany({
      where: {
        id: candidate.id,
        status: "READY",
        schemaVersion: candidate.schemaVersion,
        shardId: null,
        OR: [{ lockedAt: null }, { lockedAt: { lte: staleBefore } }],
      },
      data: { lockedAt: now, lastError: null },
    });
    if (claimed.count !== 1) continue;
    try {
      await runTenantMigrations(decryptTenantValue(candidate.encryptedConnection));
      await centralPrisma.tenantDatabase.update({
        where: { id: candidate.id },
        data: { schemaVersion: latestSchemaVersion, lockedAt: null, lastError: null, nextAttemptAt: new Date() },
      });
    } catch (error) {
      const message = redactError(error);
      await centralPrisma.tenantDatabase.update({
        where: { id: candidate.id },
        data: { lockedAt: null, lastError: message, nextAttemptAt: new Date(Date.now() + 5 * 60 * 1000) },
      });
      console.error("Legacy tenant schema update failed; it will retry.", {
        workspaceId: candidate.workspaceId,
        error: message,
      });
    }
  }
}

export async function runTenantProvisioningJobs() {
  if (workerRunning) return;
  workerRunning = true;
  try {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - 15 * 60 * 1000);
    const shardCandidates = await centralPrisma.tenantShard.findMany({
      where: {
        OR: [
          { status: { in: ["QUEUED", "PROVISIONING", "RETRY_WAIT"] }, nextAttemptAt: { lte: now } },
          { status: "RUNNING", updatedAt: { lte: staleBefore } },
        ],
      },
      orderBy: [{ nextAttemptAt: "asc" }, { shardNumber: "asc" }],
      take: 2,
      select: {
        id: true,
        shardNumber: true,
        databaseName: true,
        databaseUser: true,
        encryptedConnection: true,
        attempts: true,
        status: true,
        updatedAt: true,
      },
    });

    for (const candidate of shardCandidates) {
      if (!configured()) {
        console.error("Tenant shard provisioning is queued but central/provisioner/encryption configuration is incomplete.", {
          shardId: candidate.id,
        });
        return;
      }
      const claimed = await centralPrisma.tenantShard.updateMany({
        where: {
          id: candidate.id,
          status: candidate.status,
          updatedAt: candidate.updatedAt,
        },
        data: { status: "RUNNING", lockedAt: now, attempts: { increment: 1 }, lastError: null },
      });
      if (claimed.count !== 1) continue;

      try {
        await provisionShard(candidate);
        console.info("Tenant shard database is ready.", { shardId: candidate.id });
      } catch (error) {
        const delayMs = Math.min(30_000 * (2 ** Math.min(candidate.attempts, 10)), 6 * 60 * 60 * 1000);
        const message = redactError(error);
        await centralPrisma.tenantShard.update({
          where: { id: candidate.id },
          data: {
            status: "RETRY_WAIT",
            lockedAt: null,
            nextAttemptAt: new Date(Date.now() + delayMs),
            lastError: message,
          },
        });
        console.error("Tenant shard database provisioning failed; it will retry.", {
          shardId: candidate.id,
          attempt: candidate.attempts + 1,
          error: message,
        });
      }
    }

    const tenantCandidates = await centralPrisma.tenantDatabase.findMany({
      where: {
        OR: [
          { status: { in: ["QUEUED", "PROVISIONING", "RETRY_WAIT"] }, nextAttemptAt: { lte: now } },
          { status: "RUNNING", updatedAt: { lte: staleBefore } },
        ],
      },
      orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
      take: 2,
      select: {
        id: true,
        workspaceId: true,
        shardId: true,
        databaseName: true,
        databaseUser: true,
        encryptedConnection: true,
        encryptedBootstrapData: true,
        attempts: true,
        status: true,
        updatedAt: true,
        shard: { select: { status: true, encryptedConnection: true, schemaVersion: true } },
      },
    });
    for (const candidate of tenantCandidates) {
      if (candidate.shardId && candidate.shard?.status !== "READY") continue;
      if (!candidate.shardId && (!candidate.databaseName || !candidate.databaseUser || !candidate.encryptedConnection)) {
        console.error("Legacy tenant mapping is incomplete; workspace bootstrap cannot run.", {
          workspaceId: candidate.workspaceId,
        });
        continue;
      }
      const claimed = await centralPrisma.tenantDatabase.updateMany({
        where: {
          id: candidate.id,
          status: candidate.status,
          updatedAt: candidate.updatedAt,
        },
        data: { status: "RUNNING", lockedAt: now, attempts: { increment: 1 }, lastError: null },
      });
      if (claimed.count !== 1) continue;
      try {
        if (candidate.shardId) {
          const workspace = await centralPrisma.workspace.findUnique({
            where: { id: candidate.workspaceId },
            select: { resellerId: true },
          });
          if (!workspace || !candidate.shard) throw new Error("Tenant shard or workspace is missing.");
          await initializeTenant({
            workspaceId: candidate.workspaceId,
            resellerId: workspace.resellerId,
            encryptedConnection: candidate.shard.encryptedConnection,
            encryptedBootstrapData: candidate.encryptedBootstrapData,
          });
          await centralPrisma.tenantDatabase.update({
            where: { id: candidate.id },
            data: {
              status: "READY",
              schemaVersion: candidate.shard.schemaVersion,
              encryptedBootstrapData: null,
              lastError: null,
              lockedAt: null,
              nextAttemptAt: new Date(),
              provisionedAt: new Date(),
            },
          });
        } else {
          await provisionLegacyTenant(candidate);
        }
        console.info("Tenant workspace is ready.", { workspaceId: candidate.workspaceId, shardId: candidate.shardId });
      } catch (error) {
        const delayMs = Math.min(30_000 * (2 ** Math.min(candidate.attempts, 10)), 6 * 60 * 60 * 1000);
        const message = redactError(error);
        await centralPrisma.tenantDatabase.update({
          where: { id: candidate.id },
          data: {
            status: "RETRY_WAIT",
            lockedAt: null,
            nextAttemptAt: new Date(Date.now() + delayMs),
            lastError: message,
          },
        });
        console.error("Tenant workspace bootstrap failed; it will retry.", {
          workspaceId: candidate.workspaceId,
          attempt: candidate.attempts + 1,
          error: message,
        });
      }
    }
    await migratePendingTenantSchemas();
  } finally {
    workerRunning = false;
  }
}

export async function closeTenantProvisioner() {
  if (provisioner) {
    await provisioner.$disconnect();
    provisioner = null;
  }
}

