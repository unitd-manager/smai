import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const check = args.length === 1 && args[0] === "--check";
const apply = args.length === 3 && args[0] === "--apply" && args[1] === "--confirm-database";
const confirmedDatabase = apply ? args[2] : undefined;

if (!check && !apply) {
  console.error("Choose exactly one mode: --check or --apply --confirm-database <database-name>.");
  process.exit(2);
}

if (process.env.NODE_ENV !== "production" || process.env.TENANT_DATABASE_TARGET !== "aapanel") {
  console.error("aaPanel central migrations require NODE_ENV=production and TENANT_DATABASE_TARGET=aapanel.");
  process.exit(1);
}

const centralUrl = process.env.CENTRAL_DATABASE_URL;
const sourceUrl = process.env.DATABASE_URL;
const adminUrl = process.env.TENANT_DATABASE_ADMIN_URL;
const expectedHost = process.env.AAPANEL_MYSQL_HOST?.trim().toLowerCase();
if (!centralUrl || !sourceUrl || !adminUrl || !expectedHost) {
  console.error("Set explicit central, source, and provisioner URLs plus AAPANEL_MYSQL_HOST.");
  process.exit(1);
}

function parseDatabaseUrl(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid MySQL URL.`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (url.protocol !== "mysql:" || !host || !database || database.includes("/")) {
    throw new Error(`${label} must identify a MySQL database.`);
  }
  return { host, port: url.port || "3306", database };
}

function normalizeMysqlHost(host) {
  const normalized = host.trim().replace(/^\[|\]$/g, "").toLowerCase();
  return normalized === "localhost" ? "127.0.0.1" : normalized;
}

let central;
let source;
let admin;
try {
  central = parseDatabaseUrl(centralUrl, "CENTRAL_DATABASE_URL");
  source = parseDatabaseUrl(sourceUrl, "DATABASE_URL");
  admin = parseDatabaseUrl(adminUrl, "TENANT_DATABASE_ADMIN_URL");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Database URL validation failed.");
  process.exit(1);
}

if (
  normalizeMysqlHost(central.host) !== normalizeMysqlHost(expectedHost) ||
  normalizeMysqlHost(source.host) !== normalizeMysqlHost(expectedHost) ||
  normalizeMysqlHost(admin.host) !== normalizeMysqlHost(expectedHost)
) {
  console.error("All production database URLs must use the configured aaPanel MySQL host.");
  process.exit(1);
}
if (
  central.database.toLowerCase() === source.database.toLowerCase() ||
  central.database.toLowerCase() === admin.database.toLowerCase()
) {
  console.error("The central migration target must be separate from the legacy source and provisioner databases.");
  process.exit(1);
}
if (["mysql", "information_schema", "performance_schema", "sys"].includes(central.database.toLowerCase())) {
  console.error("The central migration target cannot be a MySQL system database.");
  process.exit(1);
}
if (apply && confirmedDatabase !== central.database) {
  console.error("For safety, --apply requires --confirm-database to exactly match the central database name.");
  process.exit(1);
}

console.info(`Central migration target validated: ${central.host}:${central.port}/${central.database}.`);
if (check) process.exit(0);

const require = createRequire(import.meta.url);
let prismaCli;
try {
  prismaCli = require.resolve("prisma/build/index.js");
} catch {
  console.error("Prisma CLI is unavailable. Install the API workspace dependencies before migrating.");
  process.exit(1);
}

const result = spawnSync(process.execPath, [
  prismaCli,
  "migrate",
  "deploy",
  "--schema",
  resolve(apiRoot, "prisma/central/schema.prisma"),
], {
  cwd: apiRoot,
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: centralUrl },
});
if (result.error) {
  console.error("Could not start Prisma central migration.", result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
