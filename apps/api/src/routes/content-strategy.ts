import { Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { requireAuth, requireWritableWorkspace, requireWorkspace, requireWorkspaceRole } from "../middleware/auth.js";
import { contentStrategySchema, validateContentStrategy } from "../services/content-strategy.js";
import { enqueueContentStrategyGeneration, loadStrategyInput } from "../services/content-strategy-worker.js";

const router = Router();
const editSchema = z.object({
  cadencePerWeek: z.number().int().min(1).max(14),
  strategy: contentStrategySchema,
}).strict();
const generateSchema = z.object({
  cadencePerWeek: z.number().int().min(1).max(14).optional(),
}).strict();

router.use(requireAuth, requireWorkspace);

async function selectedBrand(workspaceId: string, brandId: string | undefined) {
  return prisma.brand.findFirst({
    where: { workspaceId, ...(brandId ? { id: brandId } : {}) },
    select: { id: true, name: true, profile: { select: { industry: true } } },
  });
}

router.get("/", async (req, res, next) => {
  try {
    const brand = await selectedBrand(req.workspace!.id, req.header("x-brand-id") ?? undefined);
    if (!brand) {
      res.status(404).json({ error: "No brand profile exists in this workspace." });
      return;
    }
    const [strategy, latestJob] = await Promise.all([
      prisma.brandStrategy.findFirst({
        where: { workspaceId: req.workspace!.id, brandId: brand.id },
        include: {
          versions: {
            orderBy: { version: "desc" },
            take: 20,
            include: { validationRuns: { orderBy: { createdAt: "desc" }, take: 5 } },
          },
        },
      }),
      prisma.brandStrategyJob.findFirst({
        where: { workspaceId: req.workspace!.id, brandId: brand.id },
        orderBy: { createdAt: "desc" },
        select: { id: true, status: true, stage: true, error: true, createdAt: true, completedAt: true },
      }),
    ]);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      brand,
      strategy,
      latestVersion: strategy?.versions[0] ?? null,
      versions: strategy?.versions ?? [],
      latestJob,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/generate", requireWorkspaceRole("OWNER", "ADMIN"), requireWritableWorkspace, async (req, res, next) => {
  try {
    const input = generateSchema.parse(req.body ?? {});
    const brand = await selectedBrand(req.workspace!.id, req.header("x-brand-id") ?? undefined);
    if (!brand) {
      res.status(404).json({ error: "No brand profile exists in this workspace." });
      return;
    }
    const job = await enqueueContentStrategyGeneration(
      req.workspace!.id,
      brand.id,
      "manual",
      input.cadencePerWeek,
    );
    if (!job) {
      res.status(422).json({ error: "Complete the Brand Kit and profile before generating a strategy." });
      return;
    }
    res.status(202).json({ job, message: "Strategy generation is queued. It will be saved as a draft for review." });
  } catch (error) {
    next(error);
  }
});

router.put("/versions/:versionId", requireWorkspaceRole("OWNER", "ADMIN"), requireWritableWorkspace, async (req, res, next) => {
  try {
    const versionId = z.string().trim().min(1).parse(req.params.versionId);
    const input = editSchema.parse(req.body);
    const brand = await selectedBrand(req.workspace!.id, req.header("x-brand-id") ?? undefined);
    if (!brand) {
      res.status(404).json({ error: "No brand profile exists in this workspace." });
      return;
    }
    const [existing, generationInput, parent] = await Promise.all([
      prisma.brandStrategyVersion.findFirst({
        where: { id: versionId, workspaceId: req.workspace!.id, brandId: brand.id },
      }),
      loadStrategyInput(req.workspace!.id, brand.id, input.cadencePerWeek),
      prisma.brandStrategy.findFirst({
        where: { workspaceId: req.workspace!.id, brandId: brand.id },
        select: { id: true, currentVersion: true, status: true },
      }),
    ]);
    if (!existing || !parent) {
      res.status(404).json({ error: "Strategy version not found for this brand." });
      return;
    }
    if (!generationInput?.complete) {
      res.status(422).json({ error: "Complete the Brand Kit and profile before editing the strategy." });
      return;
    }
    if (parent.currentVersion !== existing.version) {
      res.status(409).json({ error: "Only the latest strategy version can be edited. Regenerate or reopen the latest version." });
      return;
    }
    const strategy = validateContentStrategy(input.strategy, generationInput.input, { enforceFreshness: false });
    const report = {
      passed: true,
      checks: ["Pillar distribution totals 100 percent", "Funnel distribution totals 100 percent", "Weekly plan matches the selected cadence and platforms"],
      warnings: ["Customer-edited strategy saved as a new version."],
    };
    const strategyJson = JSON.parse(JSON.stringify(strategy)) as Prisma.InputJsonValue;
    const inputSnapshot = JSON.parse(JSON.stringify(existing.inputSnapshot)) as Prisma.InputJsonValue;
    const version = await prisma.$transaction(async (tx) => {
      await tx.brandStrategyVersion.updateMany({
        where: { strategyId: parent.id, status: "DRAFT" },
        data: { status: "SUPERSEDED" },
      });
      const next = await tx.brandStrategyVersion.create({
        data: {
          workspaceId: req.workspace!.id,
          brandId: brand.id,
          strategyId: parent.id,
          version: parent.currentVersion + 1,
          inputFingerprint: existing.inputFingerprint,
          inputSnapshot,
          strategyJson,
          validationJson: report,
          provider: "customer",
          status: "DRAFT",
          createdById: req.auth!.userId,
        },
      });
      await tx.brandStrategy.update({
        where: { id: parent.id },
        data: {
          currentVersion: next.version,
          cadencePerWeek: input.cadencePerWeek,
          status: parent.status === "APPROVED" || parent.status === "PAUSED" ? parent.status : "DRAFT",
        },
      });
      await tx.strategyValidationRun.create({
        data: {
          workspaceId: req.workspace!.id,
          brandId: brand.id,
          strategyVersionId: next.id,
          stage: "CUSTOMIZATION",
          status: "PASSED",
          reportJson: report,
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: req.workspace!.id,
          actorId: req.auth!.userId,
          action: "content_strategy.customized",
          targetType: "brand_strategy_version",
          targetId: next.id,
          metadata: { version: next.version },
        },
      });
      return next;
    });
    res.status(201).json({ version });
  } catch (error) {
    next(error);
  }
});

router.post("/versions/:versionId/approve", requireWorkspaceRole("OWNER", "ADMIN"), requireWritableWorkspace, async (req, res, next) => {
  try {
    const versionId = z.string().trim().min(1).parse(req.params.versionId);
    const brand = await selectedBrand(req.workspace!.id, req.header("x-brand-id") ?? undefined);
    if (!brand) {
      res.status(404).json({ error: "No brand profile exists in this workspace." });
      return;
    }
    const version = await prisma.brandStrategyVersion.findFirst({
      where: { id: versionId, workspaceId: req.workspace!.id, brandId: brand.id },
      select: { id: true, strategyId: true, version: true, status: true, strategy: { select: { currentVersion: true } } },
    });
    if (!version) {
      res.status(404).json({ error: "Strategy version not found for this brand." });
      return;
    }
    if (version.version !== version.strategy.currentVersion) {
      res.status(409).json({ error: "Only the latest strategy version can be approved." });
      return;
    }
    await prisma.$transaction([
      prisma.brandStrategyVersion.updateMany({
        where: { strategyId: version.strategyId, status: "APPROVED" },
        data: { status: "SUPERSEDED" },
      }),
      prisma.brandStrategyVersion.update({
        where: { id: version.id },
        data: { status: "APPROVED", approvedAt: new Date() },
      }),
      prisma.brandStrategy.update({
        where: { id: version.strategyId },
        data: { status: "APPROVED" },
      }),
      prisma.auditLog.create({
        data: {
          workspaceId: req.workspace!.id,
          actorId: req.auth!.userId,
          action: "content_strategy.approved",
          targetType: "brand_strategy_version",
          targetId: version.id,
          metadata: { version: version.version },
        },
      }),
    ]);
    res.json({ status: "APPROVED", version: version.version });
  } catch (error) {
    next(error);
  }
});

router.post("/pause", requireWorkspaceRole("OWNER", "ADMIN"), requireWritableWorkspace, async (req, res, next) => {
  try {
    const brand = await selectedBrand(req.workspace!.id, req.header("x-brand-id") ?? undefined);
    if (!brand) {
      res.status(404).json({ error: "No brand profile exists in this workspace." });
      return;
    }
    const strategy = await prisma.brandStrategy.findFirst({
      where: { workspaceId: req.workspace!.id, brandId: brand.id },
      select: { id: true, currentVersion: true },
    });
    if (!strategy) {
      res.status(404).json({ error: "No content strategy exists for this brand." });
      return;
    }
    await prisma.$transaction([
      prisma.brandStrategy.update({ where: { id: strategy.id }, data: { status: "PAUSED" } }),
      prisma.brandStrategyVersion.updateMany({
        where: { strategyId: strategy.id, version: strategy.currentVersion, status: { in: ["DRAFT", "APPROVED"] } },
        data: { status: "PAUSED" },
      }),
      prisma.auditLog.create({
        data: {
          workspaceId: req.workspace!.id,
          actorId: req.auth!.userId,
          action: "content_strategy.paused",
          targetType: "brand_strategy",
          targetId: strategy.id,
        },
      }),
    ]);
    res.json({ status: "PAUSED" });
  } catch (error) {
    next(error);
  }
});

export { router as contentStrategyRouter };
