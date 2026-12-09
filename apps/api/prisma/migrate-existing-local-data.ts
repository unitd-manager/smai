import { existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { Prisma as LegacyPrisma, PrismaClient as LegacyPrismaClient } from "@prisma/client";
import { Prisma as CentralPrisma } from "../src/generated/central/index.js";
import { Prisma as TenantPrisma } from "../src/generated/tenant/index.js";
import { centralPrisma, prisma } from "../src/db.js";
import { env } from "../src/env.js";
import { normalizeMysqlHost } from "../src/services/mysql-host.js";
import {
  inspectStoredObject,
  isObjectStorageConfigured,
  putStoredObject,
  readObjectPrefix,
  toObjectStorageKey,
} from "../src/services/object-storage.js";
import { putLocalStoredObject, readLocalStoredObject, toLocalStorageKey } from "../src/services/local-media-storage.js";
import {
  closeTenantProvisioner,
  registerTenantDatabase,
  runTenantProvisioningJobs,
} from "../src/services/tenant-provisioning.js";
import { closeTenantClients, runWithTenantContext } from "../src/services/tenant-db.js";

type Row = Record<string, unknown>;
type ModelInfo = {
  readonly name: string;
  readonly dbName?: string | null;
  readonly fields: readonly {
    readonly name: string;
    readonly dbName?: string | null;
    readonly kind: string;
    readonly isList: boolean;
    readonly isId: boolean;
    readonly isRequired: boolean;
    readonly hasDefaultValue: boolean;
  }[];
};
type Delegate = {
  count(args?: Row): Promise<number>;
  createMany(args: { data: Row[]; skipDuplicates?: boolean }): Promise<{ count: number }>;
  deleteMany(args?: Row): Promise<{ count: number }>;
  findMany(args?: Row): Promise<unknown[]>;
};

const source = new LegacyPrismaClient({
  datasources: { db: { url: env.DATABASE_URL } },
});
const batchSize = 5;
const legacyModels: readonly ModelInfo[] = LegacyPrisma.dmmf.datamodel.models;
const centralModels: readonly ModelInfo[] = CentralPrisma.dmmf.datamodel.models;
const tenantModels: readonly ModelInfo[] = TenantPrisma.dmmf.datamodel.models;
let sourceTables = new Map<string, Set<string>>();

async function inspectSourceSchema() {
  const columns = await source.$queryRaw<Array<{ tableName: string; columnName: string }>>`
    SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
  `;
  sourceTables = new Map();
  for (const { tableName, columnName } of columns) {
    const table = tableName.toLowerCase();
    const values = sourceTables.get(table) ?? new Set<string>();
    values.add(columnName.toLowerCase());
    sourceTables.set(table, values);
  }
}

function sourceModelInfo(modelName: string) {
  const model = legacyModels.find(({ name }) => name === modelName);
  const targetModel = centralModels.find(({ name }) => name === modelName)
    ?? tenantModels.find(({ name }) => name === modelName);
  if (!model || !targetModel) {
    throw new Error(`Could not map source and target Prisma models for ${modelName}.`);
  }
  const table = (model.dbName ?? model.name).toLowerCase();
  const columns = sourceTables.get(table);
  return { model, targetModel, tableExists: Boolean(columns), columns: columns ?? new Set<string>() };
}

function sourceSelect(modelName: string) {
  const { model, targetModel, tableExists, columns } = sourceModelInfo(modelName);
  if (!tableExists) return null;
  const targetFields = new Set(
    targetModel.fields
      .filter(({ kind, isList }) => !isList && kind !== "object")
      .map(({ name }) => name),
  );
  const fieldNames = model.fields
    .filter(({ name, dbName, kind, isList }) =>
      !isList &&
      kind !== "object" &&
      targetFields.has(name) &&
      columns.has((dbName ?? name).toLowerCase()),
    )
    .map(({ name }) => name);
  if (!fieldNames.includes("id") && model.fields.some(({ name, isId }) => name === "id" && isId)) {
    throw new Error(`Source table for ${modelName} is missing its id column.`);
  }
  return {
    fields: fieldNames,
    select: Object.fromEntries(fieldNames.map((name) => [name, true])),
    targetModel,
  };
}

function assertTargetFieldsAvailable(modelName: string, selectedFields: string[]) {
  const target = centralModels.find(({ name }) => name === modelName)
    ?? tenantModels.find(({ name }) => name === modelName);
  if (!target) throw new Error(`Target model ${modelName} is unavailable.`);
  const selected = new Set(selectedFields);
  const missing = target.fields.find(({ name, kind, isList, isRequired, hasDefaultValue }) =>
    !isList &&
    kind !== "object" &&
    isRequired &&
    !hasDefaultValue &&
    name !== "updatedAt" &&
    !selected.has(name),
  );
  if (missing) {
    throw new Error(`Source data for ${modelName} lacks required target field ${missing.name}; migration stopped for review.`);
  }
}

function assertSourceWhereFields(modelName: string, where: Row | undefined) {
  if (!where) return;
  const { model, columns } = sourceModelInfo(modelName);
  const fields = Object.keys(where).filter((key) => key !== "OR" && key !== "AND" && key !== "NOT");
  for (const fieldName of fields) {
    const field = model.fields.find(({ name }) => name === fieldName);
    if (!field || !columns.has((field.dbName ?? field.name).toLowerCase())) {
      throw new Error(`Source ${modelName} table cannot be safely scoped by ${fieldName}.`);
    }
  }
  for (const key of ["OR", "AND", "NOT"]) {
    const nested = where[key];
    if (Array.isArray(nested)) {
      for (const item of nested) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          assertSourceWhereFields(modelName, item as Row);
        }
      }
    }
  }
}

async function sourceFindMany(modelName: string, args: Row = {}) {
  const selection = sourceSelect(modelName);
  if (!selection) return [];
  const where = args.where as Row | undefined;
  assertSourceWhereFields(modelName, where);
  const requestedFields = args.select && typeof args.select === "object" && !Array.isArray(args.select)
    ? Object.keys(args.select as Row).filter((name) => (args.select as Row)[name] === true)
    : selection.fields;
  const unavailableField = requestedFields.find((name) => !selection.fields.includes(name));
  if (unavailableField) {
    throw new Error(`Source ${modelName} table cannot provide the requested ${unavailableField} field.`);
  }
  const rows = await modelDelegate(source, modelName).findMany({
    ...args,
    select: Object.fromEntries(requestedFields.map((name) => [name, true])),
  });
  if (rows.length > 0) assertTargetFieldsAvailable(modelName, selection.fields);
  return rows;
}

async function sourceCountRows(modelName: string, where?: Row) {
  if (!sourceSelect(modelName)) return 0;
  assertSourceWhereFields(modelName, where);
  return modelDelegate(source, modelName).count(where ? { where } : undefined);
}

function modelDelegate(client: object, modelName: string): Delegate {
  const name = `${modelName[0]!.toLowerCase()}${modelName.slice(1)}`;
  const value = Reflect.get(client, name);
  if (!value || (typeof value !== "object" && typeof value !== "function")) {
    throw new Error(`Prisma delegate for ${modelName} is unavailable.`);
  }
  const methods = {
    count: Reflect.get(value, "count"),
    createMany: Reflect.get(value, "createMany"),
    deleteMany: Reflect.get(value, "deleteMany"),
    findMany: Reflect.get(value, "findMany"),
  };
  for (const [method, implementation] of Object.entries(methods)) {
    if (typeof implementation !== "function") {
      throw new Error(`Prisma delegate ${modelName}.${method} is unavailable.`);
    }
  }
  return {
    count: (args) => Reflect.apply(methods.count, value, args ? [args] : []) as Promise<number>,
    createMany: (args) => Reflect.apply(methods.createMany, value, [args]) as Promise<{ count: number }>,
    deleteMany: (args) => Reflect.apply(methods.deleteMany, value, args ? [args] : []) as Promise<{ count: number }>,
    findMany: (args) => Reflect.apply(methods.findMany, value, args ? [args] : []) as Promise<unknown[]>,
  };
}

function asRow(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("A database row returned an invalid shape.");
  }
  return value as Row;
}

function rowsAsRecords(values: unknown[]) {
  return values.map(asRow);
}

function localMysqlDatabase(url: string, label: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label} must be a valid MySQL URL.`);
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (parsed.protocol !== "mysql:" || !["localhost", "127.0.0.1", "::1"].includes(hostname)) {
    throw new Error(`${label} must point to a local MySQL server.`);
  }
  return decodeURIComponent(parsed.pathname.replace(/^\//, ""));
}

function assertLocalOnly() {
  if (env.NODE_ENV === "production" || env.TENANT_DATABASE_TARGET !== "local") {
    throw new Error("This data migration is restricted to local development databases.");
  }
  const centralUrl = env.CENTRAL_DATABASE_URL;
  const adminUrl = env.TENANT_DATABASE_ADMIN_URL;
  if (!process.env.CENTRAL_DATABASE_URL || !process.env.TENANT_DATABASE_ADMIN_URL || !centralUrl || !adminUrl || !env.TENANT_DB_ENCRYPTION_KEY) {
    throw new Error("Configure explicit local central/provisioner URLs and a tenant encryption key first.");
  }
  const sourceDatabase = localMysqlDatabase(env.DATABASE_URL, "DATABASE_URL");
  const centralDatabase = localMysqlDatabase(centralUrl, "CENTRAL_DATABASE_URL");
  localMysqlDatabase(adminUrl, "TENANT_DATABASE_ADMIN_URL");
  if (sourceDatabase === centralDatabase) {
    throw new Error("The source and central databases must be separate to preserve the original database.");
  }
}

function databaseTarget(url: string, label: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label} must be a valid MySQL URL.`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  if (parsed.protocol !== "mysql:" || !host || !database || database.includes("/")) {
    throw new Error(`${label} must identify a MySQL database.`);
  }
  return { host, database };
}

function assertProductionTarget(args: string[]) {
  const check = args.length === 1 && args[0] === "--check";
  const apply = args.length === 7 &&
    args[0] === "--apply" &&
    args[1] === "--confirm-source-db" &&
    args[3] === "--confirm-central-db" &&
    args[5] === "--backup";
  if (!check && !apply) {
    throw new Error(
      "Production import requires --check, or --apply --confirm-source-db <name> --confirm-central-db <name> --backup <verified-backup-path>.",
    );
  }
  if (env.TENANT_DATABASE_TARGET !== "aapanel" || !env.AAPANEL_MYSQL_HOST ||
    !process.env.CENTRAL_DATABASE_URL || !process.env.TENANT_DATABASE_ADMIN_URL ||
    !env.CENTRAL_DATABASE_URL || !env.TENANT_DATABASE_ADMIN_URL || !env.TENANT_DB_ENCRYPTION_KEY) {
    throw new Error("Production import requires explicit aaPanel source, central, provisioner, and tenant encryption settings.");
  }
  if (!isObjectStorageConfigured()) {
    throw new Error("Production import requires configured S3-compatible storage for migrated media.");
  }

  const source = databaseTarget(env.DATABASE_URL, "DATABASE_URL");
  const central = databaseTarget(env.CENTRAL_DATABASE_URL, "CENTRAL_DATABASE_URL");
  const admin = databaseTarget(env.TENANT_DATABASE_ADMIN_URL, "TENANT_DATABASE_ADMIN_URL");
  const expectedHost = normalizeMysqlHost(env.AAPANEL_MYSQL_HOST);
  if ([source, central, admin].some(({ host }) => normalizeMysqlHost(host) !== expectedHost)) {
    throw new Error("All production database URLs must use the configured aaPanel MySQL host.");
  }
  if (source.database.toLowerCase() === central.database.toLowerCase() ||
    central.database.toLowerCase() === admin.database.toLowerCase()) {
    throw new Error("The legacy source, central target, and tenant provisioner databases must be distinct.");
  }
  const systemDatabases = ["mysql", "information_schema", "performance_schema", "sys"];
  if (systemDatabases.includes(central.database.toLowerCase()) ||
    systemDatabases.includes(source.database.toLowerCase())) {
    throw new Error("The source and central target cannot be MySQL system databases.");
  }
  if (apply && (args[2] !== source.database || args[4] !== central.database)) {
    throw new Error("The confirmation database names must exactly match DATABASE_URL and CENTRAL_DATABASE_URL.");
  }
  const backupPath = apply ? args[6] : undefined;
  if (apply && (!backupPath || !existsSync(backupPath))) {
    throw new Error("The verified source backup path does not exist on this server.");
  }
  return { apply, backupPath };
}

async function assertApiStopped() {
  const port = env.API_PORT;
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(1_000);
    socket.once("connect", () => {
      socket.destroy();
      rejectPromise(new Error(`Stop the API on port ${port} before migrating account data.`));
    });
    socket.once("timeout", () => {
      socket.destroy();
      rejectPromise(new Error(`Could not confirm the API is stopped on port ${port}.`));
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      if (error.code === "ECONNREFUSED") resolvePromise();
      else rejectPromise(error);
    });
  });
}

function chunkRows(rows: Row[]) {
  const batches: Row[][] = [];
  let batch: Row[] = [];
  let batchBytes = 0;
  const maxBatchBytes = 4 * 1024 * 1024;
  for (const row of rows) {
    const rowBytes = Buffer.byteLength(JSON.stringify(row, (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    ));
    if (batch.length > 0 && (batch.length >= batchSize || batchBytes + rowBytes > maxBatchBytes)) {
      batches.push(batch);
      batch = [];
      batchBytes = 0;
    }
    batch.push(row);
    batchBytes += rowBytes;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

async function createRows(delegate: Delegate, rows: Row[]) {
  let count = 0;
  for (const data of chunkRows(rows)) {
    count += (await delegate.createMany({ data, skipDuplicates: true })).count;
  }
  return count;
}

async function withForeignKeysDisabled(
  transaction: { $executeRawUnsafe(query: string): Promise<number> },
  operation: () => Promise<void>,
) {
  await transaction.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS=0");
  let operationError: unknown;
  let didFail = false;
  try {
    await operation();
  } catch (error) {
    operationError = error;
    didFail = true;
  }
  let resetError: unknown;
  try {
    await transaction.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS=1");
  } catch (error) {
    resetError = error;
  }
  if (didFail && resetError) {
    const operationMessage = operationError instanceof Error ? operationError.message : String(operationError);
    const resetMessage = resetError instanceof Error ? resetError.message : String(resetError);
    throw new Error(`Import failed (${operationMessage}) and foreign-key checks could not be restored (${resetMessage}).`);
  }
  if (didFail) throw operationError;
  if (resetError) throw resetError;
}

function templateWhere(workspaceId: string, resellerId: string | null): Row {
  return {
    OR: [
      { workspaceId: null, resellerId: null },
      { workspaceId },
      ...(resellerId ? [{ resellerId }] : []),
    ],
  };
}

async function countRows(
  client: object,
  modelName: string,
  where?: Row,
) {
  return modelDelegate(client, modelName).count(where ? { where } : undefined);
}

async function runDryRun(workspaces: Row[], tenantModelNames: string[]) {
  let centralCount = 0;
  for (const model of centralModels.map(({ name }) => name).filter((name) => name !== "TenantDatabase")) {
    centralCount += await sourceCountRows(model);
  }
  let tenantCount = 0;
  for (const workspace of workspaces) {
    const workspaceId = String(workspace.id);
    const resellerId = typeof workspace.resellerId === "string" ? workspace.resellerId : null;
    for (const modelName of tenantModelNames) {
      const where = modelName === "Template"
        ? templateWhere(workspaceId, resellerId)
        : { workspaceId };
      tenantCount += await sourceCountRows(modelName, where);
    }
  }
  const mediaBlobs = await sourceFindMany("MediaAsset", {
    where: { fileData: { not: null } },
    select: { id: true, sizeBytes: true },
  });
  const mediaBytes = rowsAsRecords(mediaBlobs).reduce(
    (total, row) => total + Number(row.sizeBytes ?? 0),
    0,
  );
  console.log(
    `Dry run only: ${centralCount} central records, ${workspaces.length} workspaces, ${tenantCount} tenant records, ${mediaBlobs.length} database-backed media files (${mediaBytes} bytes).`,
  );
}

async function copyCentralRecords() {
  await centralPrisma.$transaction(async (transaction) => {
    await withForeignKeysDisabled(transaction, async () => {
      for (const { name } of centralModels) {
        if (name === "TenantDatabase") continue;
        const rows = rowsAsRecords(await sourceFindMany(name, {
          orderBy: { id: "asc" },
        }));
        await createRows(modelDelegate(transaction, name), rows);
      }
    });
  });
}

async function registerWorkspaceMappings(workspaces: Row[]) {
  const memberships = rowsAsRecords(await sourceFindMany("Membership", {
    where: { role: "OWNER" },
    orderBy: { createdAt: "asc" },
  }));
  const profiles = rowsAsRecords(await sourceFindMany("CompanyProfile", {
  }));
  const ownerByWorkspace = new Map<string, string>();
  const profileByWorkspace = new Map<string, Row>();
  for (const membership of memberships) {
    const workspaceId = String(membership.workspaceId);
    if (!ownerByWorkspace.has(workspaceId)) ownerByWorkspace.set(workspaceId, String(membership.userId));
  }
  for (const profile of profiles) {
    const workspaceId = String(profile.workspaceId);
    if (!profileByWorkspace.has(workspaceId)) profileByWorkspace.set(workspaceId, profile);
  }

  await centralPrisma.$transaction(async (transaction) => {
    for (const workspace of workspaces) {
      const workspaceId = String(workspace.id);
      if (await transaction.tenantDatabase.findUnique({ where: { workspaceId }, select: { id: true } })) {
        continue;
      }
      const profile = profileByWorkspace.get(workspaceId);
      const accountType = ["BUSINESS", "AGENCY", "CREATOR", "PERSONAL"].includes(String(profile?.accountType))
        ? profile!.accountType as "BUSINESS" | "AGENCY" | "CREATOR" | "PERSONAL"
        : "BUSINESS";
      const emailType = profile?.emailType === "FREE" ? "FREE" : "WORK";
      await registerTenantDatabase(transaction, workspaceId, {
        ...(typeof profile?.companyWebsite === "string" ? { companyWebsite: profile.companyWebsite } : {}),
        accountType,
        emailType,
        segment: typeof profile?.segment === "string" ? profile.segment : "existing-workspace",
        actorId: ownerByWorkspace.get(workspaceId) ?? "",
        creationEvent: workspace.billingWorkspaceId
          ? "agency.client_workspace.created"
          : "workspace.created",
      });
    }
  });
}

async function provisionWorkspaces(workspaceIds: string[], allowRetryResume: boolean) {
  let mayResetDelayedRetries = allowRetryResume;
  for (let round = 0; round < Math.ceil(workspaceIds.length / 2) + 2; round += 1) {
    const mappings = await centralPrisma.tenantDatabase.findMany({
      where: { workspaceId: { in: workspaceIds } },
      select: { workspaceId: true, status: true, lastError: true },
    });
    if (mappings.length === workspaceIds.length && mappings.every(({ status }) => status === "READY")) return;
    const failed = mappings.find(({ status }) => status === "FAILED");
    if (failed) {
      throw new Error(`Workspace ${failed.workspaceId} provisioning failed: ${failed.lastError ?? failed.status}`);
    }
    const delayedRetries = mappings.filter(({ status }) => status === "RETRY_WAIT");
    if (delayedRetries.length > 0) {
      if (!mayResetDelayedRetries) {
        const failedRetry = delayedRetries[0]!;
        throw new Error(
          `Workspace ${failedRetry.workspaceId} provisioning failed: ${failedRetry.lastError ?? failedRetry.status}`,
        );
      }
      await centralPrisma.tenantDatabase.updateMany({
        where: {
          workspaceId: { in: delayedRetries.map(({ workspaceId }) => workspaceId) },
          status: "RETRY_WAIT",
        },
        data: { status: "QUEUED", nextAttemptAt: new Date() },
      });
      mayResetDelayedRetries = false;
      continue;
    }
    await runTenantProvisioningJobs();
  }
  throw new Error("Not all local workspace databases became ready within the bounded migration retries.");
}

async function prepareMediaFiles(workspaceId: string) {
  const assets = rowsAsRecords(await sourceFindMany("MediaAsset", {
    where: { workspaceId, fileData: { not: null } },
    select: { id: true, fileData: true, mimeType: true },
  }));
  const storageKeys = new Map<string, string>();
  let bytesCopied = 0;
  const objectStorage = isObjectStorageConfigured();
  for (const asset of assets) {
    if (!(asset.fileData instanceof Uint8Array)) {
      throw new Error(`Media asset ${String(asset.id)} has an invalid database blob.`);
    }
    const id = String(asset.id);
    const key = `workspaces/${workspaceId}/media/${id}`;
    const bytes = Buffer.from(asset.fileData);
    const mimeType = typeof asset.mimeType === "string" ? asset.mimeType : "application/octet-stream";
    if (objectStorage) {
      await putStoredObject(key, bytes, mimeType, { workspaceid: workspaceId });
      const stored = await inspectStoredObject(key);
      const prefix = await readObjectPrefix(key);
      if (stored.workspaceId !== workspaceId || stored.sizeBytes !== bytes.length ||
        stored.mimeType.toLowerCase() !== mimeType.toLowerCase() ||
        !prefix.subarray(0, Math.min(bytes.length, 16)).equals(bytes.subarray(0, 16))) {
        throw new Error(`S3 media verification failed for asset ${id}; its source database blob was left intact.`);
      }
      storageKeys.set(id, toObjectStorageKey(key));
    } else {
      try {
        const existing = await readLocalStoredObject(key);
        if (!existing.equals(bytes)) {
          throw new Error(`Existing local media for asset ${id} does not match the database blob.`);
        }
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
          throw error;
        }
        await putLocalStoredObject(key, bytes);
      }
      storageKeys.set(id, toLocalStorageKey(key));
    }
    bytesCopied += bytes.length;
  }
  return { storageKeys, filesCopied: assets.length, bytesCopied };
}

function tenantWhere(modelName: string, workspaceId: string, resellerId: string | null): Row {
  return modelName === "Template"
    ? templateWhere(workspaceId, resellerId)
    : { workspaceId };
}

async function migrateTenantWorkspace(
  workspaceId: string,
  resellerId: string | null,
  tenantModelNames: string[],
) {
  const media = await prepareMediaFiles(workspaceId);
  await runWithTenantContext(workspaceId, async () => {
    for (const modelName of tenantModelNames) {
      await prisma.$transaction(async (transaction) => {
        await withForeignKeysDisabled(transaction, async () => {
          const target = modelDelegate(transaction, modelName);
          if (modelName === "Template") await target.deleteMany();
          else await target.deleteMany({ where: { workspaceId } });
        });
      }, { maxWait: 30_000, timeout: 600_000 });
    }

    for (const modelName of tenantModelNames) {
      const model = tenantModels.find(({ name }) => name === modelName);
      if (!model) throw new Error(`Tenant model ${modelName} is missing.`);
      const where = tenantWhere(modelName, workspaceId, resellerId);
      let skip = 0;
      let announced = false;
      while (true) {
        const rows = rowsAsRecords(await sourceFindMany(modelName, {
          where,
          orderBy: { id: "asc" },
          skip,
          take: batchSize,
        }));
        if (rows.length === 0) break;
        if (!announced) {
          console.info("Importing tenant records.", { workspaceId, modelName });
          announced = true;
        }
        if (modelName === "MediaAsset") {
          for (const row of rows) {
            if (row.fileData === null || row.fileData === undefined) continue;
            const key = media.storageKeys.get(String(row.id));
            if (!key) throw new Error(`Media asset ${String(row.id)} was not copied to local file storage.`);
            row.storageKey = key;
            row.fileData = null;
          }
        }
        for (const batch of chunkRows(rows)) {
          await prisma.$transaction(async (transaction) => {
            await withForeignKeysDisabled(transaction, async () => {
              await modelDelegate(transaction, modelName).createMany({
                data: batch,
                skipDuplicates: true,
              });
            });
          }, { maxWait: 30_000, timeout: 600_000 });
        }
        skip += rows.length;
      }
    }
  });

  for (const modelName of tenantModelNames) {
    const where = tenantWhere(modelName, workspaceId, resellerId);
    const [sourceCount, targetCount] = await Promise.all([
      sourceCountRows(modelName, where),
      runWithTenantContext(workspaceId, () => countRows(prisma, modelName, where)),
    ]);
    if (sourceCount !== targetCount) {
      throw new Error(
        `Workspace ${workspaceId} validation failed for ${modelName}: source=${sourceCount}, tenant=${targetCount}.`,
      );
    }
  }
  const remainingBlobs = await runWithTenantContext(workspaceId, () =>
    prisma.mediaAsset.count({ where: { workspaceId, fileData: { not: null } } }),
  );
  if (remainingBlobs !== 0) {
    throw new Error(`Workspace ${workspaceId} still has ${remainingBlobs} database-backed media files.`);
  }
  return media;
}

async function main() {
  const production = env.NODE_ENV === "production";
  const productionOptions = production ? assertProductionTarget(process.argv.slice(2)) : null;
  if (!production) assertLocalOnly();
  const apply = productionOptions?.apply ?? process.argv.includes("--apply");
  const backupPath = productionOptions?.backupPath ?? process.env.LOCAL_MIGRATION_BACKUP;
  if (apply && (!backupPath || !existsSync(backupPath) || (await stat(backupPath)).size === 0)) {
    throw new Error(production
      ? "The verified source backup must be a non-empty file on this server."
      : "Set LOCAL_MIGRATION_BACKUP to a non-empty local database backup before applying.");
  }
  if (apply) await assertApiStopped();

  await inspectSourceSchema();
  for (const requiredModel of ["User", "Workspace", "Membership"]) {
    if (!sourceSelect(requiredModel)) {
      throw new Error(`Required source table for ${requiredModel} is missing; account migration cannot continue.`);
    }
  }
  const workspaces = rowsAsRecords(await sourceFindMany("Workspace", {
    orderBy: { createdAt: "asc" },
  }));
  const tenantModelNames = tenantModels
    .filter(({ name }) => name !== "Workspace")
    .map(({ name }) => name);
  for (const modelName of tenantModelNames) {
    const model = tenantModels.find(({ name }) => name === modelName)!;
    if (!model.fields.some(({ name }) => name === "workspaceId")) {
      throw new Error(`Tenant model ${modelName} is not workspace-scoped; migration requires manual review.`);
    }
  }

  if (!apply) {
    await runDryRun(workspaces, tenantModelNames);
    return;
  }

  const statePath = `${backupPath}.tenant-migration.json`;
  const stateExists = existsSync(statePath);
  if (existsSync(statePath)) {
    const state = JSON.parse(await readFile(statePath, "utf8")) as { status?: string };
    if (state.status === "completed") {
      throw new Error("This local data migration is already complete; refusing to run it again.");
    }
  }
  const existingCentralRows = await Promise.all(
    centralModels.map(({ name }) => modelDelegate(centralPrisma, name).count()),
  );
  if (existingCentralRows.some((count) => count > 0) && !stateExists) {
    throw new Error("The local central database is not empty; refusing to merge unrelated local data.");
  }
  if (!stateExists) {
    await writeFile(statePath, JSON.stringify({
      status: "in_progress",
      startedAt: new Date().toISOString(),
      workspaceCount: workspaces.length,
    }, null, 2), "utf8");
  }

  await copyCentralRecords();
  await registerWorkspaceMappings(workspaces);
  const workspaceIds = workspaces.map(({ id }) => String(id));
  await provisionWorkspaces(workspaceIds, stateExists);

  let mediaFilesCopied = 0;
  let mediaBytesCopied = 0;
  for (const workspace of workspaces) {
    const media = await migrateTenantWorkspace(
      String(workspace.id),
      typeof workspace.resellerId === "string" ? workspace.resellerId : null,
      tenantModelNames,
    );
    mediaFilesCopied += media.filesCopied;
    mediaBytesCopied += media.bytesCopied;
  }

  for (const { name } of centralModels) {
    if (name === "TenantDatabase") continue;
    const [sourceCount, targetCount] = await Promise.all([
      sourceCountRows(name),
      countRows(centralPrisma, name),
    ]);
    if (sourceCount !== targetCount) {
      throw new Error(`Central validation failed for ${name}: source=${sourceCount}, target=${targetCount}.`);
    }
  }
  await writeFile(statePath, JSON.stringify({
    status: "completed",
    completedAt: new Date().toISOString(),
    workspaceCount: workspaces.length,
    mediaFilesCopied,
    mediaBytesCopied,
  }, null, 2), "utf8");
  console.log(
    `Local migration complete: preserved ${workspaces.length} workspaces and their data; copied ${mediaFilesCopied} media files (${mediaBytesCopied} bytes) to local file storage.`,
  );
}

main()
  .catch((error: unknown) => {
    console.error("Local account/workspace migration failed; the source database was not modified. The target may be partially populated.", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.all([
      source.$disconnect(),
      closeTenantClients(),
      closeTenantProvisioner(),
      centralPrisma.$disconnect(),
    ]);
  });
