import { randomUUID } from "node:crypto";
import { centralPrisma } from "../src/db.js";
import { env } from "../src/env.js";
import { groupTenantWorkspaces } from "../src/services/group-tenant-workspaces.js";
import { createTenantShardConnection, encryptTenantValue } from "../src/services/tenant-credentials.js";
import { normalizeMysqlHost } from "../src/services/mysql-host.js";

type Args =
  | { mode: "check" }
  | { mode: "apply"; confirmedDatabase: string; confirmedReset: true; confirmedApiStopped: true };

function parseArgs(args: string[]): Args {
  if (args.length === 1 && args[0] === "--check") return { mode: "check" };
  if (
    args.length === 5 &&
    args[0] === "--apply" &&
    args[1] === "--confirm-central-db" &&
    args[3] === "--confirm-test-tenant-reset" &&
    args[4] === "YES"
  ) {
    throw new Error("Apply mode also requires --confirm-api-stopped YES.");
  }
  if (
    args.length === 7 &&
    args[0] === "--apply" &&
    args[1] === "--confirm-central-db" &&
    args[3] === "--confirm-test-tenant-reset" &&
    args[4] === "YES" &&
    args[5] === "--confirm-api-stopped" &&
    args[6] === "YES"
  ) {
    return {
      mode: "apply",
      confirmedDatabase: args[2]!,
      confirmedReset: true,
      confirmedApiStopped: true,
    };
  }
  throw new Error(
    "Use --check or --apply --confirm-central-db <database-name> --confirm-test-tenant-reset YES --confirm-api-stopped YES.",
  );
}

function databaseTarget(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Configured database URLs must be valid MySQL URLs.");
  }
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (url.protocol !== "mysql:" || !url.hostname || !database || database.includes("/")) {
    throw new Error("Configured database URLs must identify a MySQL database.");
  }
  return {
    host: normalizeMysqlHost(url.hostname),
    database,
  };
}

async function main() {
  if (env.NODE_ENV !== "production" || env.TENANT_DATABASE_TARGET !== "aapanel") {
    throw new Error("This existing-workspace cutover is restricted to production aaPanel.");
  }
  if (!env.CENTRAL_DATABASE_URL || !env.TENANT_DATABASE_ADMIN_URL || !env.AAPANEL_MYSQL_HOST ||
    !env.TENANT_DB_ENCRYPTION_KEY) {
    throw new Error("Central, tenant provisioner, host, and encryption configuration must be set.");
  }

  const args = parseArgs(process.argv.slice(2));
  const central = databaseTarget(env.CENTRAL_DATABASE_URL);
  const source = databaseTarget(env.DATABASE_URL);
  const admin = databaseTarget(env.TENANT_DATABASE_ADMIN_URL);
  const expectedHost = normalizeMysqlHost(env.AAPANEL_MYSQL_HOST);
  if ([central.host, source.host, admin.host].some((host) => host !== expectedHost)) {
    throw new Error("All production database URLs must use the configured aaPanel MySQL host.");
  }
  if (
    central.database.toLowerCase() === source.database.toLowerCase() ||
    central.database.toLowerCase() === admin.database.toLowerCase() ||
    source.database.toLowerCase() === admin.database.toLowerCase()
  ) {
    throw new Error("Central, legacy source, and provisioner databases must remain separate.");
  }
  if (args.mode === "apply" && args.confirmedDatabase !== central.database) {
    throw new Error("The confirmed database name must exactly match CENTRAL_DATABASE_URL.");
  }

  const [workspaces, mappings, shards, allocator] = await Promise.all([
    centralPrisma.workspace.findMany({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, memberships: { orderBy: { createdAt: "asc" }, take: 1, select: { userId: true } } },
    }),
    centralPrisma.tenantDatabase.findMany({
      orderBy: [{ createdAt: "asc" }, { workspaceId: "asc" }],
      select: { id: true, workspaceId: true, shardId: true, status: true },
    }),
    centralPrisma.tenantShard.findMany({
      orderBy: { shardNumber: "asc" },
      select: { id: true, shardNumber: true, capacity: true, assignedWorkspaceCount: true, status: true },
    }),
    centralPrisma.tenantShardAllocator.findUnique({ where: { id: "workspace-shard-allocation" } }),
  ]);
  if (!allocator) throw new Error("Apply the central shard-registry migration before this cutover.");

  const mappingByWorkspace = new Map(mappings.map((mapping) => [mapping.workspaceId, mapping]));
  const missingMappings = workspaces.filter((workspace) => !mappingByWorkspace.has(workspace.id));
  if (missingMappings.length) {
    throw new Error(`${missingMappings.length} workspaces have no central tenant mapping; cutover stopped.`);
  }
  const notReady = workspaces.filter((workspace) => mappingByWorkspace.get(workspace.id)?.status !== "READY");
  if (notReady.length) {
    throw new Error(`${notReady.length} workspace mappings are not READY; resolve them before cutover.`);
  }

  const legacyWorkspaces = workspaces.filter((workspace) => !mappingByWorkspace.get(workspace.id)?.shardId);
  const alreadyGrouped = workspaces.length - legacyWorkspaces.length;
  const planGroups = groupTenantWorkspaces(legacyWorkspaces, env.TENANT_WORKSPACES_PER_DATABASE);
  console.info(`Central database target validated: ${central.database}.`);
  console.info(`Workspaces: ${workspaces.length}; already grouped: ${alreadyGrouped}; to re-home: ${legacyWorkspaces.length}.`);
  console.info(`New shard groups required: ${planGroups.length}; capacity per new shard: ${env.TENANT_WORKSPACES_PER_DATABASE}.`);
  console.info("Old tenant databases will not be dropped or modified; tenant data in the new shards starts fresh.");
  if (args.mode === "check") return;
  if (legacyWorkspaces.length === 0) {
    console.info("All workspaces are already grouped; no changes were made.");
    return;
  }

  await centralPrisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM TenantShardAllocator WHERE id = 'workspace-shard-allocation' FOR UPDATE`;
    const currentMappings = await tx.tenantDatabase.findMany({
      where: { workspaceId: { in: legacyWorkspaces.map((workspace) => workspace.id) } },
      select: { workspaceId: true, shardId: true, status: true },
    });
    if (currentMappings.length !== legacyWorkspaces.length ||
      currentMappings.some((mapping) => mapping.shardId || mapping.status !== "READY")) {
      throw new Error("Workspace mappings changed during preflight. No cutover was applied.");
    }

    const currentShards = await tx.tenantShard.findMany({
      orderBy: { shardNumber: "asc" },
      select: { shardNumber: true },
    });

    const allocatorState = await tx.tenantShardAllocator.findUniqueOrThrow({
      where: { id: "workspace-shard-allocation" },
      select: { nextShardNumber: true },
    });
    let shardNumber = Math.max(
      allocatorState.nextShardNumber,
      (currentShards.at(-1)?.shardNumber ?? 0) + 1,
    );
    for (const group of planGroups) {
      const id = randomUUID();
      const credentials = createTenantShardConnection(id, shardNumber);
      await tx.tenantShard.create({
        data: {
          id,
          shardNumber,
          databaseName: credentials.databaseName,
          databaseUser: credentials.databaseUser,
          encryptedConnection: credentials.encryptedConnection,
          capacity: env.TENANT_WORKSPACES_PER_DATABASE,
          assignedWorkspaceCount: group.length,
          status: "QUEUED",
        },
      });
      for (const workspace of group) {
        const mapping = mappingByWorkspace.get(workspace.id)!;
        const bootstrap = {
          accountType: "BUSINESS",
          emailType: "WORK",
          segment: "business-unverified",
          actorId: workspace.memberships[0]?.userId ?? "system:tenant-reset",
          creationEvent: "tenant.workspace.reinitialized",
        };
        await tx.tenantDatabase.update({
          where: { id: mapping.id },
          data: {
            shardId: id,
            encryptedBootstrapData: encryptTenantValue(JSON.stringify(bootstrap)),
            status: "QUEUED",
            attempts: 0,
            nextAttemptAt: new Date(),
            lockedAt: null,
            lastError: null,
            schemaVersion: null,
            provisionedAt: null,
          },
        });
      }
      shardNumber += 1;
    }

    await tx.tenantShardAllocator.update({
      where: { id: "workspace-shard-allocation" },
      data: { nextShardNumber: shardNumber },
    });
  }, { timeout: 120_000 });

  console.info(`Queued ${legacyWorkspaces.length} workspaces for fresh grouped-shard provisioning.`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Grouped tenant cutover failed.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await centralPrisma.$disconnect();
  });
