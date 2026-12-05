import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { centralPrisma } from "../db.js";
import { env } from "../env.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const subscriptionPlanSchema = z.object({
  plan: z.enum(["starter", "pro", "agency", "enterprise"]),
});

async function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  try {
    if (!env.SUPER_ADMIN_EMAIL) {
      res.status(503).json({ error: "Set SUPER_ADMIN_EMAIL to enable customer subscription management." });
      return;
    }
    const user = await centralPrisma.user.findUnique({
      where: { id: req.auth!.userId },
      select: { email: true },
    });
    if (user?.email.trim().toLowerCase() !== env.SUPER_ADMIN_EMAIL.trim().toLowerCase()) {
      res.status(403).json({ error: "Super administrator access is required." });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
}

router.use(requireAuth, requireSuperAdmin);

router.get("/customers", async (_req, res, next) => {
  try {
    const now = new Date();
    const workspaces = await centralPrisma.workspace.findMany({
      where: { billingWorkspaceId: null },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        status: true,
        trialStartsAt: true,
        trialEndsAt: true,
        createdAt: true,
        subscription: { select: { plan: true, status: true, updatedAt: true } },
        memberships: {
          where: { role: "OWNER" },
          orderBy: { createdAt: "asc" },
          take: 1,
          select: { user: { select: { name: true, email: true } } },
        },
      },
    });
    res.json({
      customers: workspaces.map(({ memberships, ...workspace }) => ({
        ...workspace,
        owner: memberships[0]?.user ?? null,
        trialExpired: workspace.subscription?.status === "trialing" && workspace.trialEndsAt <= now,
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.patch("/customers/:workspaceId/subscription", async (req, res, next) => {
  try {
    const workspaceId = z.string().trim().min(1).max(64).parse(req.params.workspaceId);
    const { plan } = subscriptionPlanSchema.parse(req.body);
    const subscription = await centralPrisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.findFirst({
        where: { id: workspaceId, billingWorkspaceId: null },
        select: { id: true },
      });
      if (!workspace) return null;
      await tx.workspace.update({
        where: { id: workspace.id },
        data: { status: "ACTIVE" },
      });
      return tx.subscription.upsert({
        where: { workspaceId: workspace.id },
        create: { workspaceId: workspace.id, plan, status: "active" },
        update: { plan, status: "active" },
        select: { workspaceId: true, plan: true, status: true, updatedAt: true },
      });
    });
    if (!subscription) {
      res.status(404).json({ error: "Billable workspace not found." });
      return;
    }
    res.json({ subscription });
  } catch (error) {
    next(error);
  }
});

export { router as adminCustomersRouter };
