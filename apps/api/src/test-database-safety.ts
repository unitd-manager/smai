type TestDatabaseTargets = {
  databaseUrl: string;
  centralDatabaseUrl: string;
  tenantDatabaseAdminUrl: string;
  tenantDatabasePrefix: string;
};

const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1"]);
const testDatabasePrefix = "smai_test_";

function isTestDatabaseName(name: string) {
  return name === "smai_test" || name.startsWith(testDatabasePrefix);
}

function parseDatabaseUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Test database URLs must be valid MySQL URLs.");
  }
  if (url.protocol !== "mysql:" || !loopbackHosts.has(url.hostname.replace(/^\[|\]$/g, "").toLowerCase())) {
    throw new Error("Test database URLs must use a local MySQL host.");
  }
  return decodeURIComponent(url.pathname.replace(/^\/+/, ""));
}

export function assertTestDatabaseTargets({
  databaseUrl,
  centralDatabaseUrl,
  tenantDatabaseAdminUrl,
  tenantDatabasePrefix,
}: TestDatabaseTargets) {
  const databaseName = parseDatabaseUrl(databaseUrl);
  const centralDatabaseName = parseDatabaseUrl(centralDatabaseUrl);
  const tenantDatabaseAdminName = parseDatabaseUrl(tenantDatabaseAdminUrl);

  if (!isTestDatabaseName(databaseName) || !isTestDatabaseName(centralDatabaseName)) {
    throw new Error(`Test DATABASE_URL and CENTRAL_DATABASE_URL must use databases prefixed with "${testDatabasePrefix}".`);
  }
  if (!isTestDatabaseName(tenantDatabaseAdminName)) {
    throw new Error(`Test TENANT_DATABASE_ADMIN_URL must use a database prefixed with "${testDatabasePrefix}".`);
  }
  if (!tenantDatabasePrefix.startsWith("smai_test_tenant_")) {
    throw new Error('Test TENANT_DB_PREFIX must start with "smai_test_tenant_".');
  }
}
