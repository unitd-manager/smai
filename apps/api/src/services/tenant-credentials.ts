import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { env } from "../env.js";

function encryptionKey() {
  const key = env.TENANT_DB_ENCRYPTION_KEY;
  if (!key) throw new Error("Tenant database provisioning is disabled until TENANT_DB_ENCRYPTION_KEY is configured.");
  return Buffer.from(key, "hex");
}

export function encryptTenantValue(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

export function decryptTenantValue(value: string) {
  const packed = Buffer.from(value, "base64");
  if (packed.length < 29) throw new Error("Stored tenant database credentials are invalid.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), packed.subarray(0, 12));
  decipher.setAuthTag(packed.subarray(12, 28));
  return Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString("utf8");
}

export function createTenantConnection(workspaceId: string) {
  const adminUrl = env.TENANT_DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error("Tenant database provisioning requires TENANT_DATABASE_ADMIN_URL.");
  const suffix = createHash("sha256").update(workspaceId).digest("hex").slice(0, 20);
  const databaseName = `${env.TENANT_DB_PREFIX}${suffix}`;
  const databaseUser = `t_${suffix}`;
  const password = randomBytes(32).toString("base64url");
  const url = new URL(adminUrl);
  url.pathname = `/${databaseName}`;
  url.username = databaseUser;
  url.password = password;

  return {
    databaseName,
    databaseUser,
    connectionUrl: url.toString(),
    encryptedConnection: encryptTenantValue(url.toString()),
  };
}
