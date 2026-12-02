import "dotenv/config";
import bcrypt from "bcryptjs";
import { centralPrisma, prisma } from "../src/db.js";
import { env } from "../src/env.js";
import { plans } from "@united-technologies/shared/plans";
import { starterTemplates } from "../src/services/template-library.js";
import { assertTenantProvisioningConfigured, registerTenantDatabase } from "../src/services/tenant-provisioning.js";
import { closeTenantClients, runWithTenantContext } from "../src/services/tenant-db.js";

const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.SEED_ADMIN_PASSWORD;

if (env.NODE_ENV === "production" || env.TENANT_DATABASE_TARGET !== "local") {
  throw new Error("The development seed is restricted to local databases and cannot run in production.");
}
if (!email || !password || Buffer.byteLength(password, "utf8") < 12 || Buffer.byteLength(password, "utf8") > 72) {
  throw new Error("Set SEED_ADMIN_EMAIL and a SEED_ADMIN_PASSWORD of 12 to 72 bytes in apps/api/.env.");
}

assertTenantProvisioningConfigured();

try {
  const passwordHash = await bcrypt.hash(password, 12);
  const seededWorkspace = await centralPrisma.$transaction(async (tx) => {
    for (const [key, plan] of Object.entries(plans)) {
      await tx.plan.upsert({
        where: { key },
        update: { name: plan.name, limits: plan, active: true },
        create: { key, name: plan.name, limits: plan },
      });
    }

    const user = await tx.user.upsert({
      where: { email },
      update: { name: `${env.PRODUCT_NAME} Administrator`, passwordHash },
      create: { name: `${env.PRODUCT_NAME} Administrator`, email, passwordHash },
    });
    let workspace = await tx.workspace.findFirst({
      where: {
        name: "United Studio",
        resellerId: null,
        memberships: { some: { userId: user.id, role: "OWNER" } },
      },
    });
    if (!workspace) {
      workspace = await tx.workspace.create({
        data: {
          name: "United Studio",
          trialEndsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
          subscription: { create: { plan: "trial", status: "trialing" } },
          memberships: { create: { userId: user.id, role: "OWNER" } },
        },
      });
    } else {
      await tx.membership.upsert({
        where: { userId_workspaceId: { userId: user.id, workspaceId: workspace.id } },
        update: { role: "OWNER" },
        create: { userId: user.id, workspaceId: workspace.id, role: "OWNER" },
      });
    }

    const tenantDatabase = await tx.tenantDatabase.findUnique({
      where: { workspaceId: workspace.id },
      select: { status: true },
    });
    if (!tenantDatabase) {
      await registerTenantDatabase(tx, workspace.id, {
        accountType: "BUSINESS",
        emailType: "WORK",
        segment: "seed",
        actorId: user.id,
        creationEvent: "workspace.created",
      });
    }
    return { id: workspace.id, status: tenantDatabase?.status ?? "QUEUED" };
  });

  if (seededWorkspace.status === "READY") {
    await runWithTenantContext(seededWorkspace.id, async () => {
      for (const template of starterTemplates) {
        await prisma.template.upsert({
          where: { id: template.id },
          update: {
            name: template.name,
            format: template.format,
            language: template.language,
            templateJson: template.templateJson,
            active: true,
          },
          create: {
            id: template.id,
            name: template.name,
            format: template.format,
            language: template.language,
            templateJson: template.templateJson,
            workspaceId: null,
            resellerId: null,
            active: true,
          },
        });
      }
    });
  }
  console.info(`Seeded the local central workspace ${seededWorkspace.id} and administrator ${email}. Tenant status: ${seededWorkspace.status}.`);
} finally {
  await Promise.all([closeTenantClients(), centralPrisma.$disconnect()]);
}
