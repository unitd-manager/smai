import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [target, nameFlag, migrationName, ...extraArgs] = process.argv.slice(2);
if (
  !["central", "tenant"].includes(target) ||
  nameFlag !== "--name" ||
  !/^[A-Za-z0-9_]{1,64}$/.test(migrationName ?? "") ||
  extraArgs.length > 0
) {
  console.error("Usage: prisma:migrate:dev -- central|tenant --name migration_name");
  process.exit(2);
}
if (process.env.NODE_ENV === "production" || process.env.TENANT_DATABASE_TARGET !== "local") {
  console.error("Migration creation is restricted to local development databases.");
  process.exit(1);
}

function parseLocalDatabase(value, label) {
  let url;
  try {
    url = new URL(value ?? "");
  } catch {
    throw new Error(`${label} must be a valid MySQL URL.`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (url.protocol !== "mysql:" || !["localhost", "127.0.0.1", "::1"].includes(host) ||
    !database || database.includes("/")) {
    throw new Error(`${label} must identify a local MySQL database.`);
  }
  return { url, host, port: url.port || "3306", database };
}

let source;
let central;
let admin;
try {
  source = parseLocalDatabase(process.env.DATABASE_URL, "DATABASE_URL");
  central = parseLocalDatabase(process.env.CENTRAL_DATABASE_URL, "CENTRAL_DATABASE_URL");
  admin = parseLocalDatabase(process.env.TENANT_DATABASE_ADMIN_URL, "TENANT_DATABASE_ADMIN_URL");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Local database configuration is invalid.");
  process.exit(1);
}
if (source.database === central.database) {
  console.error("DATABASE_URL and CENTRAL_DATABASE_URL must be separate databases.");
  process.exit(1);
}

const require = createRequire(import.meta.url);
let prismaCli;
try {
  prismaCli = require.resolve("prisma/build/index.js");
} catch {
  console.error("Prisma CLI is unavailable. Install the API workspace dependencies before creating migrations.");
  process.exit(1);
}
const split = spawnSync(process.execPath, [resolve(apiRoot, "prisma/split-schemas.mjs")], {
  cwd: apiRoot,
  stdio: "inherit",
});
if (split.error || split.status !== 0) {
  console.error("Could not regenerate central and tenant Prisma schemas.");
  process.exit(split.status ?? 1);
}

let databaseUrl = central.url.toString();
let schemaPath = resolve(apiRoot, "prisma/central/schema.prisma");
if (target === "tenant") {
  const prefix = process.env.TENANT_DB_PREFIX || "smai_tenant_";
  if (!/^[a-z][a-z0-9_]{1,20}$/.test(prefix)) {
    console.error("TENANT_DB_PREFIX is invalid.");
    process.exit(1);
  }
  const databaseName = `${prefix}migrations`;
  if ([source.database, central.database, admin.database].some((database) => database === databaseName)) {
    console.error("The disposable tenant migration database must be separate from source, central, and provisioner databases.");
    process.exit(1);
  }
  const quotedDatabase = `\`${databaseName}\``;
  let centralClient;
  try {
    const { PrismaClient } = await import("../src/generated/central/index.js");
    centralClient = new PrismaClient({ datasources: { db: { url: admin.url.toString() } } });
    await centralClient.$executeRawUnsafe(
      `CREATE DATABASE IF NOT EXISTS ${quotedDatabase} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } catch (error) {
    console.error("Could not prepare the disposable local tenant migration database.", error instanceof Error ? error.message : "Unexpected MySQL error.");
    process.exit(1);
  } finally {
    if (centralClient) await centralClient.$disconnect();
  }
  const tenantUrl = new URL(admin.url);
  tenantUrl.pathname = `/${databaseName}`;
  databaseUrl = tenantUrl.toString();
  schemaPath = resolve(apiRoot, "prisma/tenant/schema.prisma");
}

const result = spawnSync(process.execPath, [
  prismaCli,
  "migrate",
  "dev",
  "--skip-generate",
  "--name",
  migrationName,
  "--schema",
  schemaPath,
], {
  cwd: apiRoot,
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: databaseUrl },
});
if (result.error) {
  console.error("Could not start Prisma migration creation.", result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
