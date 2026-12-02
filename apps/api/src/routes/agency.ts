import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { centralPrisma, prisma } from "../db.js";
import { requireAuth, requireWritableWorkspace, requireWorkspace, requireWorkspaceRole } from "../middleware/auth.js";
import { plans } from "@united-technologies/shared/plans";
import { assertTenantProvisioningConfigured, registerTenantDatabase } from "../services/tenant-provisioning.js";
import { runWithTenantContext } from "../services/tenant-db.js";

const router = Router();
const createClientSchema = z.object({
  name: z.string().trim().min(2).max(120),
});

async function getAgencyContext(req: Request, res: Response) {
  const workspaceId = req.workspace?.billingWorkspaceId ?? req.workspace?.id;
  const userId = req.auth?.userId;
  if (!workspaceId || !userId || req.workspace?.role !== "OWNER") {
    res.status(403).json({ error: "Only the agency owner can manage client workspaces." });
    return null;
  }

  const [workspace, agencyProfile] = await Promise.all([
    centralPrisma.workspace.findFirst({
      where: {
        id: workspaceId,
        status: "ACTIVE",
        memberships: { some: { userId, role: "OWNER" } },
      },
      select: { id: true, name: true, resellerId: true, trialStartsAt: true, trialEndsAt: true },
    }),
    runWithTenantContext(workspaceId, () => prisma.companyProfile.findFirst({
      where: { workspaceId, accountType: "AGENCY" },
      select: { id: true },
    })),
  ]);
  if (!workspace || !agencyProfile) {
    res.status(403).json({ error: "Agency workspace management is available only to the owner of an agency account." });
    return null;
  }

  const reseller = await centralPrisma.$transaction(async (tx) => {
    const existing = await tx.reseller.findUnique({ where: { ownerUserId: userId } });
    if (existing && workspace.resellerId && existing.id !== workspace.resellerId) {
      throw new Error("This agency workspace is linked to a different reseller account.");
    }
    const current = await tx.reseller.upsert({
      where: { ownerUserId: userId },
      create: {
        ownerUserId: userId,
        name: workspace.name,
        status: "ACTIVE",
        plan: "agency",
      },
      update: {},
    });
    if (workspace.resellerId !== current.id) {
      await tx.workspace.update({ where: { id: workspace.id }, data: { resellerId: current.id } });
    }
    return current;
  });

  if (workspace.resellerId !== reseller.id) {
    await runWithTenantContext(workspace.id, async () => {
      await prisma.$transaction(async (tx) => {
        await tx.brand.updateMany({ where: { workspaceId: workspace.id }, data: { resellerId: reseller.id } });
        await tx.companyProfile.updateMany({ where: { workspaceId: workspace.id }, data: { resellerId: reseller.id } });
        await tx.brandKit.updateMany({ where: { workspaceId: workspace.id }, data: { resellerId: reseller.id } });
      });
    });
  }

  const clientCount = await centralPrisma.workspace.count({ where: { resellerId: reseller.id, billingWorkspaceId: workspace.id, status: "ACTIVE" } });
  return { workspace, reseller, clientCount, clientLimit: plans.agency.brands };
}

router.use(requireAuth, requireWorkspace);

router.get("/clients", async (req, res, next) => {
  try {
    const context = await getAgencyContext(req, res);
    if (!context) return;
    const clients = await centralPrisma.workspace.findMany({
      where: {
        resellerId: context.reseller.id,
        billingWorkspaceId: context.workspace.id,
        status: "ACTIVE",
      },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        createdAt: true,
        tenantDatabase: { select: { status: true } },
        _count: { select: { memberships: true } },
      },
    });
    const clientDetails = [];
    for (const client of clients) {
      const brand = client.tenantDatabase?.status === "READY"
        ? await runWithTenantContext(client.id, () => prisma.brand.findFirst({
            where: { workspaceId: client.id },
            select: { id: true },
            orderBy: { createdAt: "asc" },
          }))
        : null;
      clientDetails.push({
        id: client.id,
        name: client.name,
        brandId: brand?.id ?? null,
        memberCount: client._count.memberships,
        tenantStatus: client.tenantDatabase?.status ?? "MISSING",
        createdAt: client.createdAt,
      });
    }
    res.json({
      agency: { name: context.reseller.name, workspaceId: context.workspace.id, clientCount: context.clientCount, clientLimit: context.clientLimit },
      clients: clientDetails,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/clients", requireWorkspaceRole("OWNER"), requireWritableWorkspace, async (req, res, next) => {
  try {
    const input = createClientSchema.parse(req.body);
    const context = await getAgencyContext(req, res);
    if (!context) return;
    if (context.clientCount >= context.clientLimit) {
      res.status(409).json({ error: `Your Agency plan supports up to ${context.clientLimit} client workspaces.` });
      return;
    }
    try {
      assertTenantProvisioningConfigured();
    } catch (error) {
      res.status(503).json({
        error: error instanceof Error ? error.message : "Workspace registration is not configured.",
        code: "TENANT_PROVISIONING_UNAVAILABLE",
      });
      return;
    }
    const client = await centralPrisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({
        data: {
          name: input.name,
          resellerId: context.reseller.id,
          billingWorkspaceId: context.workspace.id,
          trialStartsAt: context.workspace.trialStartsAt,
          trialEndsAt: context.workspace.trialEndsAt,
          memberships: { create: { userId: req.auth!.userId, role: "OWNER" } },
        },
      });
      await registerTenantDatabase(tx, workspace.id, {
        accountType: "BUSINESS",
        emailType: "WORK",
        segment: "agency-client",
        actorId: req.auth!.userId,
        creationEvent: "agency.client_workspace.created",
      });
      return { id: workspace.id, name: workspace.name, brandId: null, tenantStatus: "PROVISIONING", createdAt: workspace.createdAt };
    });
    res.status(201).json({ client });
  } catch (error) {
    next(error);
  }
});

export { router as agencyRouter };
