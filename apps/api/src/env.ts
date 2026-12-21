import { config as loadDotenv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { brand } from "@united-technologies/shared/brand";
import { normalizeMysqlHost } from "./services/mysql-host.js";
import { assertTestDatabaseTargets } from "./test-database-safety.js";

const envFile = process.env.NODE_ENV === "test" ? "../.env.test" : "../.env";
const localEnv = loadDotenv({ path: resolve(dirname(fileURLToPath(import.meta.url)), envFile) });
for (const [key, value] of Object.entries(localEnv.parsed ?? {})) {
  if (process.env[key] === "") process.env[key] = value;
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.preprocess(
    (value) => {
      if (typeof value !== "string" || value.trim() === "") return "http://localhost:3000";
      const origin = value.trim();
      return /^[a-z][a-z\d+.-]*:\/\//i.test(origin) ? origin : `https://${origin}`;
    },
    z.string().url(),
  ),
  WEB_ORIGIN_LOCAL: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().url().optional(),
  ),
  PUBLIC_API_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().url().optional(),
  ),
  META_WEBHOOK_VERIFY_TOKEN: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().min(32).optional(),
  ),
  INSTAGRAM_APP_ID: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  INSTAGRAM_APP_SECRET: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  INSTAGRAM_REDIRECT_URI: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().url().optional(),
  ),
  INSTAGRAM_REDIRECT_URI_LOCAL: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().url().optional(),
  ),
  FACEBOOK_APP_ID: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  FACEBOOK_LOGIN_CONFIG_ID: z.string().optional(),
  FACEBOOK_APP_SECRET: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  FACEBOOK_REDIRECT_URI: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().url().optional(),
  ),
  FACEBOOK_REDIRECT_URI_LOCAL: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().url().optional(),
  ),
  FACEBOOK_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v26.0"),
  SOCIAL_TOKEN_ENCRYPTION_KEY: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  ),
  INSTAGRAM_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v26.0"),
  FFMPEG_PATH: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  FFPROBE_PATH: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  PRODUCT_NAME: z.string().min(1).default(brand.productName),
  TAVILY_API_KEY: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().min(1).optional()),
  APIFY_API_TOKEN: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().min(1).optional()),
  // Optional JSON overrides keyed by Instagram, Facebook, TikTok, YouTube, and X.
  // Actor-specific input shapes stay configurable because Apify Actors differ.
  APIFY_COMPETITOR_ACTORS: z.preprocess((value) => {
    if (typeof value !== "string" || value.trim() === "") return undefined;
    try { return JSON.parse(value); } catch { return value; }
  }, z.record(z.string(), z.unknown()).optional()),
  YOUTUBE_DATA_API_KEY: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().min(1).optional()),
  X_API_BEARER_TOKEN: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().min(1).optional()),
  CLOUDFLARE_ACCOUNT_ID: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().regex(/^[a-f\d]{32}$/i).optional(),
  ),
  CLOUDFLARE_API_TOKEN: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().min(1).optional(),
  ),
  CLOUDFLARE_TEXT_MODEL: z.string().min(1).default("@cf/meta/llama-3.3-70b-instruct-fp8-fast"),
  CLOUDFLARE_IMAGE_MODEL: z.string().min(1).default("@cf/black-forest-labs/flux-1-schnell"),
  CLOUDFLARE_REFERENCE_IMAGE_MODEL: z.string().min(1).default("@cf/runwayml/stable-diffusion-v1-5-img2img"),
  OPENAI_API_KEY: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  OPENAI_MODEL: z.string().min(1).default("gpt-4o-mini"),
  GROQ_API_KEY: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  GROQ_MODEL: z.string().min(1).default("openai/gpt-oss-120b"),
  RESEND_API_KEY: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  EMAIL_FROM: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  SMTP_HOST: z.preprocess((value) => typeof value === "string" && value.trim() ? value.trim() : undefined, z.string().optional()),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.enum(["true", "false"]).default("false"),
  SMTP_USER: z.preprocess((value) => typeof value === "string" && value.trim() ? value.trim() : undefined, z.string().optional()),
  SMTP_PASSWORD: z.preprocess((value) => typeof value === "string" && value ? value : undefined, z.string().optional()),
  SMTP_FROM: z.preprocess((value) => typeof value === "string" && value.trim() ? value.trim() : undefined, z.string().min(1).max(320).optional()),
  PIPER_EXECUTABLE: z.string().min(1).default("piper"),
  PIPER_VOICE_MODEL: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  PIPER_MULTISPEAKER_VOICE_MODEL: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  RHUBARB_EXECUTABLE: z.string().min(1).default("rhubarb"),
  PEXELS_API_KEY: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  MAGIC_HOUR_API_KEY: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().min(1).optional()),
  MAGIC_HOUR_API_KEY_2: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().min(1).optional()),
  S3_BUCKET: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().min(1).optional()),
  S3_REGION: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().min(1).optional()),
  S3_ENDPOINT: z.preprocess((value) => (value === "" ? undefined : value), z.string().url().optional()),
  S3_ACCESS_KEY_ID: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  S3_SECRET_ACCESS_KEY: z.preprocess((value) => (value === "" ? undefined : value), z.string().optional()),
  S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("false"),
  MEDIA_STORAGE_PROVIDER: z.enum(["auto", "local", "s3"]).default("auto"),
  MEDIA_STORAGE_DIR: z.preprocess((value) => typeof value === "string" && value.trim() ? value.trim() : undefined, z.string().optional()),
  SUPER_ADMIN_EMAIL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().email().optional(),
  ),
  CREATOR_WORKSPACE_ID: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().min(1).optional(),
  ),
  DATABASE_URL: z.string().min(1),
  CENTRAL_DATABASE_URL: z.preprocess((value) => value === "" ? undefined : value, z.string().url().optional()),
  TENANT_DATABASE_ADMIN_URL: z.preprocess((value) => value === "" ? undefined : value, z.string().url().optional()),
  TENANT_DATABASE_TARGET: z.enum(["local", "aapanel"]).default("local"),
  AAPANEL_MYSQL_HOST: z.preprocess((value) => typeof value === "string" && value.trim() ? value.trim() : undefined, z.string().optional()),
  TENANT_DB_ENCRYPTION_KEY: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  ),
  TENANT_DB_PREFIX: z.string().regex(/^[a-z][a-z0-9_]{1,20}$/).default("smai_tenant_"),
  TENANT_WORKSPACES_PER_DATABASE: z.coerce.number().int().min(1).max(100).default(5),
  TENANT_DB_MAX_CLIENTS: z.coerce.number().int().min(1).max(100).default(20),
  TENANT_DB_CONNECTION_LIMIT: z.coerce.number().int().min(1).max(10).default(3),
  TENANT_DB_IDLE_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  COOKIE_SECURE: z.enum(["true", "false"]).default("false"),
});

export const env = envSchema.parse({
  ...process.env,
  PUBLIC_API_URL: process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL,
  CENTRAL_DATABASE_URL: process.env.CENTRAL_DATABASE_URL || process.env.DATABASE_URL,
  TENANT_DATABASE_ADMIN_URL: process.env.TENANT_DATABASE_ADMIN_URL || process.env.DATABASE_URL,
});

function databaseHost(databaseUrl: string) {
  try {
    return new URL(databaseUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    throw new Error("Database URLs must be valid MySQL connection URLs.");
  }
}

function isLoopbackHost(host: string) {
  return ["localhost", "127.0.0.1", "::1"].includes(host);
}

if (env.NODE_ENV === "production") {
  if (env.TENANT_DATABASE_TARGET !== "aapanel" || !env.AAPANEL_MYSQL_HOST ||
    !process.env.CENTRAL_DATABASE_URL || !process.env.TENANT_DATABASE_ADMIN_URL || !env.TENANT_DB_ENCRYPTION_KEY) {
    throw new Error("Production requires aaPanel-only central/provisioner URLs, AAPANEL_MYSQL_HOST, and TENANT_DB_ENCRYPTION_KEY.");
  }
  const expectedHost = normalizeMysqlHost(env.AAPANEL_MYSQL_HOST);
  if (normalizeMysqlHost(databaseHost(env.DATABASE_URL)) !== expectedHost ||
    normalizeMysqlHost(databaseHost(env.CENTRAL_DATABASE_URL ?? "")) !== expectedHost ||
    normalizeMysqlHost(databaseHost(env.TENANT_DATABASE_ADMIN_URL ?? "")) !== expectedHost) {
    throw new Error("Production database URLs must use the configured aaPanel MySQL host.");
  }
  if (env.MEDIA_STORAGE_PROVIDER === "local" || !env.S3_BUCKET || !env.S3_REGION) {
    throw new Error("Production requires S3-compatible object storage; media files cannot be stored in tenant databases.");
  }
} else {
  if (env.TENANT_DATABASE_TARGET !== "local") {
    throw new Error("Development and test processes may only target local databases.");
  }
  for (const databaseUrl of [env.DATABASE_URL, env.CENTRAL_DATABASE_URL, env.TENANT_DATABASE_ADMIN_URL]) {
    if (databaseUrl && !isLoopbackHost(databaseHost(databaseUrl))) {
      throw new Error("Development and test central/provisioner database URLs must resolve to localhost.");
    }
  }
  if (env.NODE_ENV === "test") {
    assertTestDatabaseTargets({
      databaseUrl: env.DATABASE_URL,
      centralDatabaseUrl: env.CENTRAL_DATABASE_URL ?? env.DATABASE_URL,
      tenantDatabaseAdminUrl: env.TENANT_DATABASE_ADMIN_URL ?? env.DATABASE_URL,
      tenantDatabasePrefix: env.TENANT_DB_PREFIX,
    });
  }
  if (env.MEDIA_STORAGE_PROVIDER === "s3" && (!env.S3_BUCKET || !env.S3_REGION)) {
    throw new Error("MEDIA_STORAGE_PROVIDER=s3 requires S3_BUCKET and S3_REGION.");
  }
}

export const cloudflareAiConfigured = Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN);
export const smtpApprovalEmailConfigured = Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD && (env.SMTP_FROM || env.SMTP_USER));
export const resendApprovalEmailConfigured = Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);
export const approvalEmailConfigured = smtpApprovalEmailConfigured || resendApprovalEmailConfigured;
export const approvalEmailProvider = smtpApprovalEmailConfigured ? "SMTP" : resendApprovalEmailConfigured ? "Resend" : undefined;
export const hasPartialSmtpConfiguration = Boolean(env.SMTP_HOST || env.SMTP_USER || env.SMTP_PASSWORD || env.SMTP_FROM) && !smtpApprovalEmailConfigured;
