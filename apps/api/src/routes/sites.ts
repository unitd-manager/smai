import { Router } from "express";
import type { PrismaClient as TenantPrismaClient } from "../generated/tenant/index.js";
import { z } from "zod";
import { prisma } from "../db.js";
import {
  requireAuth,
  requireWritableWorkspace,
  requireWorkspace,
  requireWorkspaceRole,
} from "../middleware/auth.js";

const router = Router();
const tenantPrisma = prisma as unknown as TenantPrismaClient;

const siteUrlSchema = z.string().trim().url().max(2048).refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === "http:" || protocol === "https:";
}, "Site URLs must use HTTP or HTTPS.");
const siteInputSchema = z.object({
  name: z.string().trim().min(1).max(191).optional(),
  url: siteUrlSchema.nullable().optional(),
  isActive: z.boolean().optional(),
});

function getNormalizedHost(url: string | null | undefined) {
  if (!url) return null;
  const parsed = new URL(url);
  return parsed.hostname.toLowerCase();
}

router.use(requireAuth, requireWorkspace);

router.get("/", async (req, res, next) => {
  try {
    const sites = await prisma.site.findMany({
      where: { workspaceId: req.workspace!.id },
      orderBy: [{ createdAt: "asc" }, { siteId: "asc" }],
    });
    res.json({ sites });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/",
  requireWorkspaceRole("OWNER", "ADMIN"),
  requireWritableWorkspace,
  async (req, res, next) => {
    try {
      const input = siteInputSchema.extend({
        name: z.string().trim().min(1).max(191),
        brandId: z.string().trim().min(1).optional(),
      }).parse(req.body);
      const normalizedHost = getNormalizedHost(input.url);
      const site = await tenantPrisma.$transaction(async (tx) => {
        if (input.brandId) {
          const brand = await tx.brand.findFirst({
            where: { id: input.brandId, workspaceId: req.workspace!.id },
            select: { id: true },
          });
          if (!brand) return null;
        }

        const created = await tx.site.create({
          data: {
            workspaceId: req.workspace!.id,
            name: input.name,
            url: input.url ?? null,
            normalizedHost,
          },
        });
        if (input.brandId) {
          await tx.companyProfile.updateMany({
            where: { workspaceId: req.workspace!.id, brandId: input.brandId },
            data: { siteId: created.siteId },
          });
        }
        return created;
      });

      if (!site) {
        res.status(404).json({ error: "Brand not found in this workspace." });
        return;
      }
      res.status(201).json({ site });
    } catch (error) {
      next(error);
    }
  },
);

router.patch(
  "/:siteId",
  requireWorkspaceRole("OWNER", "ADMIN"),
  requireWritableWorkspace,
  async (req, res, next) => {
    try {
      const { siteId } = z.object({ siteId: z.string().trim().min(1) }).parse(req.params);
      const input = siteInputSchema.refine((value) => Object.keys(value).length > 0, {
        message: "Provide at least one site field to update.",
      }).parse(req.body);
      const site = await prisma.site.findFirst({
        where: { siteId, workspaceId: req.workspace!.id },
        select: { siteId: true },
      });
      if (!site) {
        res.status(404).json({ error: "Site not found in this workspace." });
        return;
      }
      const updated = await prisma.site.update({
        where: { siteId },
        data: {
          ...input,
          ...(input.url !== undefined ? { normalizedHost: getNormalizedHost(input.url) } : {}),
        },
      });
      res.json({ site: updated });
    } catch (error) {
      next(error);
    }
  },
);

export { router as sitesRouter };
