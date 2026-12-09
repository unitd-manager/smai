export function normalizeMysqlHost(host: string) {
  const normalized = host.trim().replace(/^\[|\]$/g, "").toLowerCase();
  return normalized === "localhost" ? "127.0.0.1" : normalized;
}
