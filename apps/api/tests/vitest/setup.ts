import { config as loadDotenv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertTestDatabaseTargets } from "../../src/test-database-safety.js";

process.env.NODE_ENV = "test";
loadDotenv({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../.env.test") });

const safeDefaults: Record<string, string> = {
  API_PORT: "4101",
  DATABASE_URL: "mysql://127.0.0.1:3306/smai_test_central",
  CENTRAL_DATABASE_URL: "mysql://127.0.0.1:3306/smai_test_central",
  TENANT_DATABASE_ADMIN_URL: "mysql://127.0.0.1:3306/smai_test_admin",
  TENANT_DATABASE_TARGET: "local",
  TENANT_DB_PREFIX: "smai_test_tenant_",
  JWT_ACCESS_SECRET: "test-only-access-secret-never-used-outside-tests",
  JWT_REFRESH_SECRET: "test-only-refresh-secret-never-used-outside-tests",
  COOKIE_SECURE: "false",
};

for (const [key, value] of Object.entries(safeDefaults)) {
  if (!process.env[key]) process.env[key] = value;
}

assertTestDatabaseTargets({
  databaseUrl: process.env.DATABASE_URL!,
  centralDatabaseUrl: process.env.CENTRAL_DATABASE_URL!,
  tenantDatabaseAdminUrl: process.env.TENANT_DATABASE_ADMIN_URL!,
  tenantDatabasePrefix: process.env.TENANT_DB_PREFIX!,
});
