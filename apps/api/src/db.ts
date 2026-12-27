import type { PrismaClient as LegacyPrismaClient } from "@prisma/client";
import { PrismaClient as CentralPrismaClient } from "./generated/central/index.js";
import type { PrismaClient as TenantPrismaClient } from "./generated/tenant/index.js";
import { tenantDatabaseContext } from "./database-context.js";
import { env } from "./env.js";

const e2eDatabase = process.env.SMAI_E2E_API_SERVER === "1"
  ? await import("./test-support/e2e-mocks.js")
  : null;

export const centralPrisma = e2eDatabase?.centralPrisma ?? new CentralPrismaClient({
  datasources: { db: { url: env.CENTRAL_DATABASE_URL } },
});

const centralModels = new Set([
  "user",
  "reseller",
  "workspace",
  "membership",
  "subscription",
  "plan",
  "refreshToken",
  "passwordResetToken",
  "teamInvite",
  "metaDataDeletionRequest",
  "contactMessage",
  "demoRequest",
  "partnerApplication",
  "newsletterSubscriber",
  "tenantDatabase",
  "tenantShard",
  "tenantShardAllocator",
]);

type TenantOnlyModels = Pick<
  TenantPrismaClient,
  "inboxAutomationConfig" | "inboxAutomationRule" | "inboxAutomationEvent" | "site"
>;

const standardPrisma = new Proxy({} as LegacyPrismaClient & TenantOnlyModels, {
  get(_target, property) {
    if (typeof property !== "string") return undefined;
    const contextClient = tenantDatabaseContext.getStore()?.client;
    const client = centralModels.has(property)
      ? centralPrisma
      : property.startsWith("$")
        ? contextClient ?? centralPrisma
        : contextClient ?? null;
    if (!client) {
      throw new Error("Workspace database context is required for tenant data access.");
    }
    const value = Reflect.get(client, property, client) as unknown;
    return typeof value === "function" ? value.bind(client) : value;
  },
});

export const prisma = e2eDatabase?.prisma ?? standardPrisma;
