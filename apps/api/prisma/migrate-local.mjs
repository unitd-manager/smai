import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const target = process.argv[2];
if (target !== "central") {
  console.error("Tenant migrations run only through the per-workspace provisioning worker. Direct tenant migration is disabled.");
  process.exit(1);
}
if (process.env.NODE_ENV === "production" || process.env.TENANT_DATABASE_TARGET !== "local") {
  console.error("This migration command is restricted to local development databases.");
  process.exit(1);
}

const databaseUrl = process.env.CENTRAL_DATABASE_URL;
if (!databaseUrl) {
  console.error("Set CENTRAL_DATABASE_URL explicitly to the local central database before migrating.");
  process.exit(1);
}

let host;
try {
  const parsed = new URL(databaseUrl);
  if (parsed.protocol !== "mysql:") throw new Error("Unsupported database protocol.");
  host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
} catch {
  console.error("CENTRAL_DATABASE_URL must be a valid MySQL URL.");
  process.exit(1);
}
if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
  console.error("CENTRAL_DATABASE_URL must resolve to a loopback host.");
  process.exit(1);
}

const require = createRequire(import.meta.url);
const prismaCli = require.resolve("prisma/build/index.js");
const result = spawnSync(process.execPath, [
  prismaCli,
  "migrate",
  "deploy",
  "--schema",
  resolve("prisma/central/schema.prisma"),
], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: databaseUrl },
});
if (result.error) {
  console.error("Could not start Prisma central migration.", result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
