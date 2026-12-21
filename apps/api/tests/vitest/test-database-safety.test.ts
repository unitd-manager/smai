import { describe, expect, it } from "vitest";
import { assertTestDatabaseTargets } from "../../src/test-database-safety.js";

const safeTargets = {
  databaseUrl: "mysql://127.0.0.1:3306/smai_test_legacy",
  centralDatabaseUrl: "mysql://localhost:3306/smai_test_central",
  tenantDatabaseAdminUrl: "mysql://localhost:3306/smai_test_admin",
  tenantDatabasePrefix: "smai_test_tenant_",
};

describe("test database safety", () => {
  it("accepts loopback databases and a test-only tenant prefix", () => {
    expect(() => assertTestDatabaseTargets(safeTargets)).not.toThrow();
  });

  it("rejects remote database hosts", () => {
    expect(() => assertTestDatabaseTargets({
      ...safeTargets,
      centralDatabaseUrl: "mysql://db.example.invalid:3306/smai_test_central",
    })).toThrow(/local MySQL host/);
  });

  it("rejects database names or tenant prefixes that could target development data", () => {
    expect(() => assertTestDatabaseTargets({
      ...safeTargets,
      centralDatabaseUrl: "mysql://localhost:3306/united_technologies_central",
    })).toThrow(/prefixed with/);
    expect(() => assertTestDatabaseTargets({
      ...safeTargets,
      tenantDatabasePrefix: "smai_tenant_",
    })).toThrow(/TENANT_DB_PREFIX/);
    expect(() => assertTestDatabaseTargets({
      ...safeTargets,
      tenantDatabaseAdminUrl: "mysql://localhost:3306/mysql",
    })).toThrow(/TENANT_DATABASE_ADMIN_URL/);
  });
});
