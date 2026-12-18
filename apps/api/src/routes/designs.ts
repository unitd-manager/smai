import { Router } from "express";
import { randomUUID } from "node:crypto";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { Prisma } from "@prisma/client";
import sharp from "sharp";
import { getLegacyDesignDocument, parseDesignDocument, renderDesignPageSvg } from "@united-technologies/shared/design-document";
import { z } from "zod";
import { cloudflareAiConfigured, env } from "../env.js";
import { prisma } from "../db.js";
import { requireAuth, requireCompleteBrandProfile, requireWritableWorkspace, requireWorkspace } from "../middleware/auth.js";
import { recordDesignVersion } from "../services/content-version-history.js";
import { createAiDesignDocument, generateCloudflareArtworkImage, generateCloudflareImageDesign, generateGroqSvgDesign, imageDesignFormats, isPhotorealisticArtworkRequested, selectArtworkProvider } from "../services/design-image-generator.js";
import { recordGeneratedContentVersion } from "../services/content-version-history.js";
import { getAiGenerationLimit } from "../services/plan-limits.js";
import { readStoredBytes } from "../services/object-storage.js";
import { compactImagePreviewUrl } from "../services/image-preview.js";
import { externalizeEmbeddedMedia, resolveMediaObjectUris, syncMediaObjectReferences } from "../services/media-object-storage.js";

const router = Router();
const filterSchema = z.object({
  status: z.string().trim().min(1).optional(),
  brandId: z.string().trim().min(1).optional(),
  library: z.enum(["media", "gallery"]).optional(),
  summary: z.enum(["true"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
const editSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  document: z.unknown().optional(),
}).refine((value) => Object.keys(value).length > 0);
const referenceImageSchema = z.object({
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  data: z.string().min(100).max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).optional();
const aiDesignSchema = z.object({
  prompt: z.string().trim().min(8).max(2200),
  format: z.enum(imageDesignFormats),
  layout: z.enum(["editorial", "split", "bold", "collage", "framed", "magazine", "type-led", "triptych", "spotlight", "grid", "sparkle", "radiant"]).default("editorial"),
  photorealistic: z.boolean().default(false),
  referenceImage: referenceImageSchema,
});

function isJsonRecord(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return value !== null && !Array.isArray(value) && typeof value === "object";
}

function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function getProviderErrorDetails(error: unknown) {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    if (current.message) messages.push(current.message);
    current = current.cause;
  }
  return [...new Set(messages)].join(" | ")
    .replace(env.CLOUDFLARE_API_TOKEN ?? "\u0000", "[redacted]")
    .replace(env.GROQ_API_KEY ?? "\u0000", "[redacted]")
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/(api[_-]?token|access[_-]?token|authorization)\s*[=:]\s*[^,\s]+/gi, "$1=[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 360);
}

async function compactPreviewUrl(designId: string, previewUrl: string | null, maxSourceLength = 1_000_000): Promise<string | null> {
  return compactImagePreviewUrl(previewUrl, maxSourceLength, designId);
}

async function previewFromSavedDesign(
  designId: string,
  workspaceId: string,
  siteId: string | null,
  title: string,
  format: string,
): Promise<string | null> {
  const saved = await prisma.design.findFirst({
    where: { id: designId, workspaceId },
    select: {
      siteId: true,
      brandId: true,
      designJson: true,
      previewUrl: true,
      brand: { select: { kit: { select: { colors: true } } } },
    },
  });
  if (!saved) return null;
  const scope = { siteId: saved.siteId ?? siteId, brandId: saved.brandId };
  const resolvedPreview = await resolveMediaObjectUris(saved.previewUrl, workspaceId, "data", scope);
  const storedPreview = await compactPreviewUrl(
    designId,
    typeof resolvedPreview === "string" ? resolvedPreview : null,
    16_000_000,
  );
  if (storedPreview) return storedPreview;

  const colors = Array.isArray(saved.brand.kit?.colors)
    ? saved.brand.kit.colors.filter((color): color is string => typeof color === "string")
    : [];
  const resolvedJson = await resolveMediaObjectUris(saved.designJson, workspaceId, "data", scope) as Prisma.JsonValue;
  const document = getLegacyDesignDocument(resolvedJson, title, colors, format);
  if (!document) return null;
  const renderedPreview = await compactPreviewUrl(designId, renderDesignPageSvg(document), 16_000_000);
  if (renderedPreview) return renderedPreview;

  const artworkLayer = document.pages.flatMap((page) => page.layers).find((layer) => layer.type === "image");
  return artworkLayer?.type === "image"
    ? compactPreviewUrl(designId, artworkLayer.src, 16_000_000)
    : null;
}

async function thumbnailFromArtwork(designId: string, image: Buffer): Promise<string | null> {
  try {
    const thumbnail = await sharp(image, { limitInputPixels: 25_000_000 })
      .resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 76 })
      .toBuffer();
    return `data:image/webp;base64,${thumbnail.toString("base64")}`;
  } catch (error) {
    console.warn("Could not create an AI design preview thumbnail", {
      designId,
      detail: error instanceof Error ? error.message : "Unknown image error",
    });
    return null;
  }
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += concurrency) {
    results.push(...await Promise.all(items.slice(index, index + concurrency).map((item, offset) => task(item, index + offset))));
  }
  return results;
}

router.use(requireAuth, requireWorkspace, requireCompleteBrandProfile);

router.get("/image-generation-status", (_req, res) => {
  const usesGroq = Boolean(env.GROQ_API_KEY);
  const usesCloudflare = cloudflareAiConfigured;
  res.json({
    configured: usesGroq || usesCloudflare,
    photorealisticAvailable: usesCloudflare,
    provider: usesCloudflare && usesGroq ? "Cloudflare Workers AI and Groq vector artwork" : usesCloudflare ? "Cloudflare Workers AI image generation" : "Groq vector artwork",
    model: usesCloudflare ? env.CLOUDFLARE_IMAGE_MODEL : env.GROQ_MODEL,
  });
});

router.post(
  "/generate",
  requireWritableWorkspace,
  rateLimit({
    windowMs: 60_000,
    limit: 3,
    keyGenerator: (req) => req.workspace?.id ?? ipKeyGenerator(req.ip ?? "0.0.0.0"),
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: "This workspace can create up to three AI artworks per minute. Wait a moment and try again.", code: "IMAGE_REQUEST_RATE_LIMIT" }),
  }),
  async (req, res, next) => {
    try {
      const input = aiDesignSchema.parse(req.body);
      const brand = await prisma.brand.findFirst({
        where: { workspaceId: req.workspace!.id, ...(req.header("x-brand-id") ? { id: req.header("x-brand-id")! } : {}) },
        select: {
          id: true,
          name: true,
          profile: { select: { industry: true, products: true, audience: true, tone: true, description: true, offers: true } },
          kit: { select: { colors: true, fonts: true, logoUrl: true } },
        },
      });
      if (!brand) {
        res.status(404).json({ error: "Choose a brand profile before creating artwork." });
        return;
      }
      const photoFirst = input.photorealistic || isPhotorealisticArtworkRequested(
        input.prompt,
        brand.profile?.industry ?? "",
        brand.profile?.products ?? "",
      );
      const artworkProvider = selectArtworkProvider({
        photorealistic: photoFirst,
        groqConfigured: Boolean(env.GROQ_API_KEY),
        cloudflareConfigured: cloudflareAiConfigured,
      });
      if (!artworkProvider) {
        res.status(503).json({ error: photoFirst
          ? "Photo-rich artwork needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in apps/api/.env. Configure Workers AI and restart the API."
          : "AI artwork is not configured. Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN or GROQ_API_KEY to apps/api/.env and restart the API." });
        return;
      }
      const usage = await prisma.generatedContent.count({ where: { workspaceId: req.workspace!.id, provider: { not: "duplicate" }, createdAt: { gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1) } } });
      const limit = getAiGenerationLimit(
        req.workspace!.subscriptionPlan,
        req.workspace!.subscriptionStatus,
        req.workspace!.trialEndsAt,
        undefined,
        req.workspace!.trialExempt,
      );
      if (limit !== null && usage >= limit) {
        res.status(403).json({ error: `This workspace has reached its ${limit} monthly AI generation limit.`, code: "GENERATION_LIMIT_REACHED" });
        return;
      }
      if (input.referenceImage) {
        const referenceBytes = Buffer.from(input.referenceImage.data, "base64");
        if (referenceBytes.length > 2_000_000) {
          res.status(413).json({ error: "Reference images must be under 2 MB after upload." });
          return;
        }
        let metadata: sharp.Metadata;
        try {
          metadata = await sharp(referenceBytes, { limitInputPixels: 25_000_000 }).metadata();
        } catch {
          res.status(415).json({ error: "That reference image could not be read. Choose an intact JPEG, PNG, or WebP image." });
          return;
        }
        if (!metadata.format || !["jpeg", "png", "webp"].includes(metadata.format)) {
          res.status(415).json({ error: "Use a valid JPEG, PNG, or WebP reference image." });
          return;
        }
      }

      let generated;
      try {
        const commonInput = {
          prompt: input.prompt,
          format: input.format,
          layout: input.layout,
          brandName: brand.name,
          brandContext: [brand.profile?.description, brand.profile?.industry, brand.profile?.products, brand.profile?.audience, brand.profile?.offers, brand.profile?.tone].filter((value): value is string => Boolean(value)),
          colors: Array.isArray(brand.kit?.colors) ? brand.kit.colors.filter((value): value is string => typeof value === "string") : [],
          ...(input.referenceImage ? { referenceImage: input.referenceImage } : {}),
        };
        if (artworkProvider === "cloudflare" && cloudflareAiConfigured) {
          generated = await generateCloudflareImageDesign({
            ...commonInput,
            accountId: env.CLOUDFLARE_ACCOUNT_ID!,
            apiToken: env.CLOUDFLARE_API_TOKEN!,
            model: input.referenceImage ? env.CLOUDFLARE_REFERENCE_IMAGE_MODEL : env.CLOUDFLARE_IMAGE_MODEL,
            referenceImageModel: env.CLOUDFLARE_REFERENCE_IMAGE_MODEL,
            textModel: env.CLOUDFLARE_TEXT_MODEL,
            photoFirst,
          });
        } else if (artworkProvider === "groq" && env.GROQ_API_KEY) {
          generated = await generateGroqSvgDesign({ ...commonInput, apiKey: env.GROQ_API_KEY, model: env.GROQ_MODEL });
        } else {
          res.status(503).json({ error: "AI artwork is not configured. Add Cloudflare Workers AI credentials or GROQ_API_KEY to apps/api/.env and restart the API." });
          return;
        }
      } catch (error) {
        const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status
          : error && typeof error === "object" && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 502;
        const safeProviderMessage = getProviderErrorDetails(error) || "Unknown image provider error";
        const usesGroq = artworkProvider === "groq";
        const providerName = usesGroq ? "Groq" : "Cloudflare Workers AI";
        const providerModel = usesGroq ? env.GROQ_MODEL : input.referenceImage ? env.CLOUDFLARE_REFERENCE_IMAGE_MODEL : env.CLOUDFLARE_IMAGE_MODEL;
        console.error(`${providerName} artwork generation failed`, { status, model: providerModel, detail: safeProviderMessage });
        const incompleteResponse = /returned invalid|returned an empty|omitted|specific content sections|invalid copy json/i.test(safeProviderMessage);
        const incompleteDetail = safeProviderMessage.split(" | ").slice(1)
          .find((detail) => /omitted|invalid|specific content sections|invalid section/i.test(detail))
          ?.replace(/[.\s]+$/, "");
        const message = status === 429
          ? usesGroq
            ? "Groq returned HTTP 429 for vector artwork. Check the Groq project rate limits and usage quota, then try again."
            : "Cloudflare Workers AI returned HTTP 429 for artwork generation. Check Workers AI account permissions, model availability, rate limits, and usage."
          : status === 403 || status === 401
            ? `${providerName} denied access for this API token or model. Check account permissions and model availability.`
            : status === 404
              ? `The ${providerName} model "${providerModel}" is unavailable. Check the model configured in apps/api/.env.`
              : error instanceof Error && (error.message.includes("no artwork") || error.message.includes("could not create this design"))
                ? error.message
                : incompleteResponse
                  ? `${providerName} returned incomplete artwork or copy${incompleteDetail ? `: ${incompleteDetail}` : ""}. No design was saved; retry the request.`
                  : status === 400 || status === 422
                    ? `${providerName} rejected the artwork request: ${safeProviderMessage}`
                    : status >= 500 || /fetch failed|timed out|timeout|network|socket/i.test(safeProviderMessage)
                      ? `${providerName} could not complete the request. The API server may have lost connectivity, timed out, or received a temporary provider error. No design was saved. Check the server’s outbound connection and API logs, then retry.`
                      : `Image generation failed (${status}): ${safeProviderMessage}`;
        res.status(status >= 400 && status < 500 ? status : 502).json({ error: message });
        return;
      }

      const imageData = await sharp(generated.image, { limitInputPixels: 25_000_000 })
        .rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 84, effort: 4 })
        .toBuffer();
      const colors = Array.isArray(brand.kit?.colors) ? brand.kit.colors.filter((value): value is string => typeof value === "string") : [];
      const carouselPageCount = input.format === "carousel" ? 6 : undefined;
      let carouselImageData: Buffer[] | undefined;
      if (carouselPageCount) {
        try {
          const slideSections = generated.copy.sections.slice(0, carouselPageCount - 1);
          carouselImageData = await mapWithConcurrency(slideSections, 2, async (section, index) => {
            const slidePrompt = [
              input.prompt,
              `Create a distinct visual for carousel slide ${index + 2} of ${carouselPageCount}.`,
              `This slide's specific message is "${section.title}": ${section.body}`,
              "Use a different subject framing and camera composition from the other slides while keeping the same campaign palette and visual world.",
            ].join("\n\n");
            const slideLayout = ["editorial", "split", "magazine", "spotlight", "framed"][index] ?? "editorial";
            const slideImage = artworkProvider === "cloudflare"
              ? await generateCloudflareArtworkImage({
                  accountId: env.CLOUDFLARE_ACCOUNT_ID!,
                  apiToken: env.CLOUDFLARE_API_TOKEN!,
                  model: env.CLOUDFLARE_IMAGE_MODEL,
                  prompt: slidePrompt,
                  format: "carousel",
                  layout: slideLayout,
                  photoFirst,
                  brandName: brand.name,
                  brandContext: [brand.profile?.description, brand.profile?.industry, brand.profile?.products, brand.profile?.audience].filter((value): value is string => Boolean(value)),
                  colors,
                })
              : (await generateGroqSvgDesign({
                  apiKey: env.GROQ_API_KEY!,
                  model: env.GROQ_MODEL,
                  prompt: slidePrompt,
                  format: "carousel",
                  layout: slideLayout,
                  brandName: brand.name,
                  brandContext: [brand.profile?.description, brand.profile?.industry, brand.profile?.products, brand.profile?.audience].filter((value): value is string => Boolean(value)),
                  colors,
                })).image;
            return sharp(slideImage, { limitInputPixels: 25_000_000 })
              .rotate()
              .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
              .webp({ quality: 84, effort: 4 })
              .toBuffer();
          });
        } catch (error) {
          console.error("Could not generate distinct AI images for every carousel slide.", {
            provider: artworkProvider,
            detail: error instanceof Error ? error.message.slice(0, 240) : "Unknown artwork provider error",
          });
          res.status(502).json({ error: "Could not create a separate AI image for every carousel slide. Try again, or choose another format." });
          return;
        }
      }
      const layouts = [input.layout, ...["editorial", "split", "magazine", "collage", "spotlight", "framed"].filter((value) => value !== input.layout)].slice(0, 3);
      const title = generated.copy.headline || input.prompt.slice(0, 110);
      const fonts = Array.isArray(brand.kit?.fonts) ? brand.kit.fonts.filter((value): value is string => typeof value === "string") : [];
      let logoSrc: string | undefined;
      const logoAssetId = brand.kit?.logoUrl?.startsWith("media://") ? brand.kit.logoUrl.slice("media://".length) : "";
      if (logoAssetId) {
        const logoAsset = await prisma.mediaAsset.findFirst({
          where: {
            id: logoAssetId,
            workspaceId: req.workspace!.id,
            OR: [{ brandId: null }, { brandId: brand.id }],
            mimeType: { in: ["image/jpeg", "image/png", "image/webp"] },
          },
          select: { mimeType: true, fileData: true, storageKey: true },
        });
        if (logoAsset) {
          const logoBytes = await readStoredBytes(logoAsset.storageKey, logoAsset.fileData);
          if (logoBytes) logoSrc = `data:${logoAsset.mimeType};base64,${logoBytes.toString("base64")}`;
        }
      }
      const designVariants = await Promise.all(layouts.map(async (layout) => {
        const designId = randomUUID();
        const designTitle = `${title} · ${layout.replaceAll("-", " ")} design`;
        const document = createAiDesignDocument({
          id: designId,
          title: designTitle,
          format: input.format,
          layout,
          ...(carouselPageCount ? { carouselPageCount, carouselImageData } : {}),
          brandName: brand.name,
          colors,
          fonts,
          imageData,
          copy: generated.copy,
          prompt: input.prompt,
          model: generated.model,
          provider: artworkProvider,
          ...(logoSrc ? { logoSrc } : {}),
        });
        const previewUrl = renderDesignPageSvg(document, 0);
        const storedPreviewUrl = await compactPreviewUrl(designId, previewUrl, 16_000_000)
          ?? await thumbnailFromArtwork(designId, imageData);
        const scope = {
          workspaceId: req.workspace!.id,
          siteId: req.workspace!.siteId,
          brandId: brand.id,
        };
        const persistedDocument = await externalizeEmbeddedMedia(document, scope);
        const persistedPreviewUrl = await externalizeEmbeddedMedia(storedPreviewUrl, scope);
        const persistedFallbackPreviewUrl = await externalizeEmbeddedMedia(previewUrl, scope);
        return {
          designId,
          designTitle,
          document: persistedDocument,
          previewUrl: persistedFallbackPreviewUrl,
          storedPreviewUrl: persistedPreviewUrl,
          layout,
        };
      }));
      const generatedContentJson: Prisma.InputJsonObject = {
        format: input.format,
        title,
        caption: generated.copy.supportingLine,
        hashtags: [],
        idea: input.prompt,
        pillar: "AI artwork",
        firstComment: generated.copy.callToAction,
        platforms: ["Instagram"],
        tone: brand.profile?.tone ?? "Professional and friendly",
        language: "English",
        platformCaptions: [{ platform: "Instagram", caption: generated.copy.supportingLine, hashtags: [] }],
        posterText: { headline: generated.copy.headline, supportingLine: generated.copy.supportingLine, callToAction: generated.copy.callToAction },
        ...(input.format === "flyer" || input.format === "brochure" ? { sections: generated.copy.sections.map((section) => `${section.title}: ${section.body}`) } : {}),
        ...(input.referenceImage ? { hasStyleReference: true } : {}),
      };
      const saved = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM Workspace WHERE id = ${req.workspace!.id} FOR UPDATE`;
        const currentUsage = await tx.generatedContent.count({
          where: { workspaceId: req.workspace!.id, provider: { not: "duplicate" }, createdAt: { gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1) } },
        });
        if (limit !== null && currentUsage >= limit) return null;
        const content = await tx.generatedContent.create({
          data: {
            workspaceId: req.workspace!.id,
            siteId: req.workspace!.siteId,
            resellerId: req.workspace!.resellerId,
            brandId: brand.id,
            request: input.prompt,
            contentJson: generatedContentJson,
            provider: artworkProvider === "groq" ? "groq-vector-artwork" : "cloudflare-image",
            model: generated.model,
          },
          select: { id: true, contentJson: true },
        });
        await recordGeneratedContentVersion(tx, {
          workspaceId: req.workspace!.id, generatedContentId: content.id, createdById: req.auth!.userId,
          snapshot: content.contentJson as Prisma.InputJsonValue, note: "AI artwork created",
        });
        const designs = [];
        for (const variant of designVariants) {
          const design = await tx.design.create({
            data: {
              id: variant.designId,
              workspaceId: req.workspace!.id,
              siteId: req.workspace!.siteId,
              resellerId: req.workspace!.resellerId,
              brandId: brand.id,
              title: variant.designTitle,
              designJson: { format: input.format, prompt: input.prompt, generatedContentId: content.id, layout: variant.layout, document: variant.document } as unknown as Prisma.InputJsonValue,
              previewUrl: typeof variant.storedPreviewUrl === "string" ? variant.storedPreviewUrl : null,
              status: "DRAFT",
              inGallery: true,
            },
            select: { id: true, title: true, status: true, createdAt: true },
          });
          await syncMediaObjectReferences(tx, {
            workspaceId: req.workspace!.id,
            referenceType: "Design",
            referenceId: design.id,
            value: { document: variant.document, previewUrl: variant.storedPreviewUrl },
          });
          await recordDesignVersion(tx, {
            workspaceId: req.workspace!.id, designId: design.id, createdById: req.auth!.userId,
            snapshot: {
              title: design.title,
              designJson: { format: input.format, prompt: input.prompt, generatedContentId: content.id, layout: variant.layout, document: variant.document } as Prisma.InputJsonValue,
              previewUrl: variant.storedPreviewUrl,
              status: design.status,
            } as Prisma.InputJsonValue,
            note: "Created with AI artwork",
          });
          designs.push(design);
        }
        await tx.auditLog.create({
          data: {
            workspaceId: req.workspace!.id, actorId: req.auth!.userId,
            action: "design.ai_generated", targetType: "design", targetId: designs[0]!.id,
            metadata: { format: input.format, model: generated.model, referenceImage: Boolean(input.referenceImage), variantCount: designs.length },
          },
        });
        return { designs, contentId: content.id };
      });
      if (!saved) {
        if (limit === null) throw new Error("Unrestricted trial artwork generation was incorrectly limited.");
        res.status(403).json({ error: `This workspace reached its ${limit} monthly AI generation limit while the artwork was being generated. The image was not saved.`, code: "GENERATION_LIMIT_REACHED" });
        return;
      }
      res.status(201).json({
        designs: await Promise.all(saved.designs.map(async (design, index) => {
          const variant = designVariants[index]!;
          return {
            ...design,
            contentId: saved.contentId,
            format: input.format,
            previewUrl: await resolveMediaObjectUris(variant.storedPreviewUrl ?? variant.previewUrl, req.workspace!.id, "url", {
              siteId: req.workspace!.siteId,
              brandId: brand.id,
            }),
            document: await resolveMediaObjectUris(variant.document, req.workspace!.id, "url", {
              siteId: req.workspace!.siteId,
              brandId: brand.id,
            }),
          };
        })),
        usage: { used: usage + 1, limit },
      });
    } catch (error) {
      next(error);
    }
  },
);

router.get("/", async (req, res, next) => {
  try {
    const filter = filterSchema.parse(req.query);
    const brandId = filter.brandId === "all" ? undefined : filter.brandId ?? req.header("x-brand-id") ?? undefined;
    const limit = filter.limit ?? (filter.summary === "true" ? 30 : 100);
    if (filter.summary === "true") {
      const conditions = [Prisma.sql`d.workspaceId = ${req.workspace!.id}`];
      if (filter.library) conditions.push(Prisma.sql`d.inGallery = ${filter.library === "gallery"}`);
      if (brandId) conditions.push(Prisma.sql`d.brandId = ${brandId}`);
      if (filter.status) conditions.push(Prisma.sql`d.status = ${filter.status.toUpperCase()}`);
      const rows = await prisma.$queryRaw<Array<{
        id: string;
        brandId: string;
        siteId: string | null;
        templateId: string | null;
        title: string;
        previewUrl: string | null;
        status: string;
        createdAt: Date | string;
        brandName: string;
        timezone: string;
        format: string | null;
        generatedContentId: string | null;
        variant: number | bigint | null;
        platforms: unknown;
        demo: boolean | number | string | null;
      }>>(Prisma.sql`
        SELECT d.id, d.brandId, d.siteId, d.templateId, d.title,
          CASE WHEN CHAR_LENGTH(d.previewUrl) <= 1000000 THEN d.previewUrl ELSE NULL END AS previewUrl,
          d.status, d.createdAt, b.name AS brandName, b.timezone,
          JSON_UNQUOTE(JSON_EXTRACT(d.designJson, '$.format')) AS format,
          JSON_UNQUOTE(JSON_EXTRACT(d.designJson, '$.generatedContentId')) AS generatedContentId,
          CAST(JSON_UNQUOTE(JSON_EXTRACT(d.designJson, '$.variant')) AS SIGNED) AS variant,
          JSON_EXTRACT(d.designJson, '$.platforms') AS platforms,
          JSON_EXTRACT(d.designJson, '$.demo') AS demo
        FROM Design d
        INNER JOIN Brand b ON b.id = d.brandId
        WHERE ${Prisma.join(conditions, " AND ")}
        ORDER BY d.createdAt DESC, d.id DESC
        LIMIT ${limit + 1} OFFSET ${filter.offset}
      `);
      const page = rows.slice(0, limit);
      const designs = await mapWithConcurrency(page, 4, async (design) => {
        const resolvedPreview = await resolveMediaObjectUris(
          design.previewUrl,
          req.workspace!.id,
          "data",
          { siteId: design.siteId ?? req.workspace!.siteId, brandId: design.brandId },
        );
        return ({
          id: design.id,
          brandId: design.brandId,
          templateId: design.templateId,
          title: design.title,
          previewUrl: await compactPreviewUrl(design.id, typeof resolvedPreview === "string" ? resolvedPreview : null)
            ?? await previewFromSavedDesign(design.id, req.workspace!.id, req.workspace!.siteId, design.title, design.format ?? "post"),
          status: design.status,
          createdAt: design.createdAt instanceof Date
            ? design.createdAt.toISOString()
            : typeof design.createdAt === "string"
              ? design.createdAt
              : String(design.createdAt),
          brand: { name: design.brandName, timezone: design.timezone },
          designJson: {
            ...(design.format ? { format: design.format } : {}),
            ...(design.generatedContentId ? { generatedContentId: design.generatedContentId } : {}),
            ...(design.variant !== null ? { variant: Number(design.variant) } : {}),
            platforms: stringArray(design.platforms),
            ...(design.demo === true || design.demo === 1 || design.demo === "true" ? { demo: true } : {}),
          },
        });
      });
      res.json({
        designs,
        hasMore: rows.length > limit,
        nextOffset: filter.offset + page.length,
      });
      return;
    }
    const designs = await prisma.design.findMany({
      where: {
        workspaceId: req.workspace!.id,
        ...(filter.library ? { inGallery: filter.library === "gallery" } : {}),
        ...(brandId ? { brandId } : {}),
        ...(filter.status ? { status: filter.status.toUpperCase() } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      skip: filter.offset,
      select: {
        id: true,
        siteId: true,
        brandId: true,
        templateId: true,
        title: true,
        designJson: true,
        previewUrl: true,
        status: true,
        createdAt: true,
        brand: { select: { name: true, timezone: true, kit: { select: { colors: true } } } },
      },
    });
    const page = designs.slice(0, limit);
    const compatibleDesigns = await Promise.all(page.map(async (design) => {
      const colors = Array.isArray(design.brand.kit?.colors)
        ? design.brand.kit.colors.filter((color): color is string => typeof color === "string")
        : [];
      const resolved = await resolveMediaObjectUris(design, req.workspace!.id, "url", {
        siteId: design.siteId,
        brandId: design.brandId,
      }) as typeof design;
      const designJson = isJsonRecord(resolved.designJson) ? resolved.designJson : {};
      const format = typeof designJson.format === "string" ? designJson.format : "post";
      const document = getLegacyDesignDocument(resolved.designJson, design.title, colors, format);
      if (!document) throw new Error(`Saved design "${design.id}" has no compatible design document.`);
      return { ...resolved, designJson: { ...designJson, document } };
    }));
    res.json({
      designs: compatibleDesigns,
      hasMore: designs.length > limit,
      nextOffset: filter.offset + page.length,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:id/versions", async (req, res, next) => {
  try {
    const designId = z.string().min(1).parse(req.params.id);
    const design = await prisma.design.findFirst({
      where: { id: designId, workspaceId: req.workspace!.id },
      select: { id: true, siteId: true, brandId: true },
    });
    if (!design) {
      res.status(404).json({ error: "Design not found." });
      return;
    }
    const versions = await prisma.contentVersion.findMany({
      where: { workspaceId: req.workspace!.id, designId },
      orderBy: { version: "desc" },
      take: 100,
      select: { id: true, version: true, snapshot: true, note: true, createdAt: true },
    });
    res.json({
      versions: await Promise.all(versions.map(async (version) =>
        resolveMediaObjectUris(version, req.workspace!.id, "url", {
          siteId: design.siteId,
          brandId: design.brandId,
        }))),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const designId = z.string().min(1).parse(req.params.id);
    const design = await prisma.design.findFirst({
      where: { id: designId, workspaceId: req.workspace!.id },
      select: {
        id: true,
        siteId: true,
        brandId: true,
        templateId: true,
        title: true,
        designJson: true,
        previewUrl: true,
        status: true,
        createdAt: true,
        brand: { select: { name: true, timezone: true, kit: { select: { colors: true, fonts: true, logoUrl: true } } } },
      },
    });
    if (!design) {
      res.status(404).json({ error: "Design not found." });
      return;
    }
    const colors = Array.isArray(design.brand.kit?.colors)
      ? design.brand.kit.colors.filter((color): color is string => typeof color === "string")
      : [];
    const resolved = await resolveMediaObjectUris(design, req.workspace!.id, "url", {
      siteId: design.siteId,
      brandId: design.brandId,
    }) as typeof design;
    const designJson = isJsonRecord(resolved.designJson) ? resolved.designJson : {};
    const format = typeof designJson.format === "string" ? designJson.format : "post";
    const document = getLegacyDesignDocument(resolved.designJson, design.title, colors, format);
    if (!document) throw new Error(`Saved design "${design.id}" has no compatible design document.`);
    res.json({
      design: {
        ...resolved,
        designJson: { ...designJson, document },
      },
    });
  } catch (error) {
    next(error);
  }
});

router.patch("/:id", requireWritableWorkspace, async (req, res, next) => {
  try {
    const designId = z.string().min(1).parse(req.params.id);
    const input = editSchema.parse(req.body);
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Design WHERE id = ${designId} AND workspaceId = ${req.workspace!.id} FOR UPDATE`;
      const current = await tx.design.findFirst({
        where: { id: designId, workspaceId: req.workspace!.id },
        select: { id: true, siteId: true, title: true, brandId: true, designJson: true, previewUrl: true, status: true },
      });
      if (!current) return null;
      if (!isJsonRecord(current.designJson)) throw new Error("Stored design is not in the expected format.");
      const nextTitle = input.title ?? current.title;
      const nextJson = { ...current.designJson };
      let nextPreview = current.previewUrl;
      if (input.document !== undefined) {
        const document = parseDesignDocument(input.document);
        nextJson.document = JSON.parse(JSON.stringify(document)) as Prisma.JsonValue;
        nextPreview = renderDesignPageSvg(document);
        nextJson.previewUrl = nextPreview;
      }
      const changed = nextTitle !== current.title || JSON.stringify(nextJson) !== JSON.stringify(current.designJson);
      const scope = {
        workspaceId: req.workspace!.id,
        siteId: current.siteId,
        brandId: current.brandId,
      };
      const persistedJson = await externalizeEmbeddedMedia(nextJson, scope, tx) as Prisma.InputJsonObject;
      const persistedPreview = await externalizeEmbeddedMedia(nextPreview, scope, tx);
      const saved = await tx.design.update({
        where: { id: designId },
        data: { title: nextTitle, designJson: persistedJson, previewUrl: typeof persistedPreview === "string" ? persistedPreview : null },
        select: { id: true, siteId: true, brandId: true, title: true, designJson: true, previewUrl: true, status: true, updatedAt: true },
      });
      await syncMediaObjectReferences(tx, {
        workspaceId: req.workspace!.id,
        referenceType: "Design",
        referenceId: saved.id,
        value: { designJson: saved.designJson, previewUrl: saved.previewUrl },
      });
      if (changed) {
        await recordDesignVersion(tx, {
          workspaceId: req.workspace!.id,
          designId,
          createdById: req.auth!.userId,
          snapshot: {
            title: saved.title,
            designJson: saved.designJson as Prisma.InputJsonValue,
            previewUrl: saved.previewUrl,
            status: saved.status,
          },
          note: "Edited",
        });
      }
      return saved;
    });
    if (!updated) {
      res.status(404).json({ error: "Design not found." });
      return;
    }
    res.json({ design: await resolveMediaObjectUris(updated, req.workspace!.id, "url", {
      siteId: updated.siteId,
      brandId: updated.brandId,
    }) });
  } catch (error) {
    next(error);
  }
});

router.post("/:id/versions/:version/restore", requireWritableWorkspace, async (req, res, next) => {
  try {
    const designId = z.string().min(1).parse(req.params.id);
    const versionNumber = z.coerce.number().int().min(1).parse(req.params.version);
    const [current, version] = await Promise.all([
      prisma.design.findFirst({
        where: { id: designId, workspaceId: req.workspace!.id },
        select: { id: true, title: true, designJson: true, previewUrl: true, status: true },
      }),
      prisma.contentVersion.findFirst({
        where: { workspaceId: req.workspace!.id, designId, version: versionNumber },
        select: { snapshot: true },
      }),
    ]);
    if (!current || !version) {
      res.status(404).json({ error: "Design or selected version was not found." });
      return;
    }
    const snapshot = version.snapshot;
    if (!isJsonRecord(snapshot)) {
      res.status(409).json({ error: "This design version cannot be restored because its saved data is invalid." });
      return;
    }
    const snapshotTitle = snapshot.title;
    const snapshotDesignJson = snapshot.designJson;
    if (typeof snapshotTitle !== "string" || snapshotDesignJson === undefined || !isJsonRecord(snapshotDesignJson)) {
      res.status(409).json({ error: "This design version cannot be restored because its saved data is invalid." });
      return;
    }
    const snapshotPreviewUrl = snapshot.previewUrl;
    const snapshotStatus = snapshot.status;
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Design WHERE id = ${designId} AND workspaceId = ${req.workspace!.id} FOR UPDATE`;
      const lockedCurrent = await tx.design.findFirst({
        where: { id: designId, workspaceId: req.workspace!.id },
        select: { title: true, siteId: true, designJson: true, previewUrl: true, status: true, brandId: true },
      });
      if (!lockedCurrent || !isJsonRecord(lockedCurrent.designJson)) {
        throw new Error("Design was removed before its version could be restored.");
      }
      await recordDesignVersion(tx, {
        workspaceId: req.workspace!.id,
        designId,
        createdById: req.auth!.userId,
        snapshot: {
          title: lockedCurrent.title,
          designJson: lockedCurrent.designJson as Prisma.InputJsonValue,
          previewUrl: lockedCurrent.previewUrl,
          status: lockedCurrent.status,
        },
        note: `Before restoring version ${versionNumber}`,
      });
      const scope = {
        workspaceId: req.workspace!.id,
        siteId: lockedCurrent.siteId,
        brandId: lockedCurrent.brandId,
      };
      const restoredDesignJson = await externalizeEmbeddedMedia(snapshotDesignJson, scope, tx) as Prisma.InputJsonObject;
      const restoredPreviewUrl = await externalizeEmbeddedMedia(
        typeof snapshotPreviewUrl === "string" ? snapshotPreviewUrl : null,
        scope,
        tx,
      );
      const restored = await tx.design.update({
        where: { id: designId },
        data: {
          title: snapshotTitle,
          designJson: restoredDesignJson,
          previewUrl: typeof restoredPreviewUrl === "string" ? restoredPreviewUrl : null,
          status: typeof snapshotStatus === "string" ? snapshotStatus : "DRAFT",
        },
        select: { id: true, siteId: true, brandId: true, title: true, designJson: true, previewUrl: true, status: true, updatedAt: true },
      });
      await syncMediaObjectReferences(tx, {
        workspaceId: req.workspace!.id,
        referenceType: "Design",
        referenceId: designId,
        value: { designJson: restoredDesignJson, previewUrl: restoredPreviewUrl },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: req.workspace!.id,
          actorId: req.auth!.userId,
          action: "design.version.restored",
          targetType: "design",
          targetId: designId,
          metadata: { version: versionNumber },
        },
      });
      return restored;
    });
    res.json({ design: await resolveMediaObjectUris(updated, req.workspace!.id, "url", {
      siteId: updated.siteId,
      brandId: updated.brandId,
    }) });
  } catch (error) {
    next(error);
  }
});

router.post("/:id/duplicate", requireWritableWorkspace, async (req, res, next) => {
  try {
    const designId = z.string().parse(req.params.id);
    const current = await prisma.design.findFirst({
      where: { id: designId, workspaceId: req.workspace!.id },
    });
    if (!current) {
      res.status(404).json({ error: "Design not found." });
      return;
    }
    if (current.designJson === null) {
      res.status(409).json({ error: "This design cannot be duplicated because it has no design data." });
      return;
    }
    const duplicate = await prisma.$transaction(async (tx) => {
      const scope = {
        workspaceId: current.workspaceId,
        siteId: current.siteId,
        brandId: current.brandId,
      };
      const designJson = await externalizeEmbeddedMedia(current.designJson, scope, tx) as Prisma.InputJsonObject;
      const previewUrl = await externalizeEmbeddedMedia(current.previewUrl, scope, tx);
      const created = await tx.design.create({
        data: {
          workspaceId: current.workspaceId,
          siteId: current.siteId,
          resellerId: current.resellerId,
          brandId: current.brandId,
          templateId: current.templateId,
          title: `${current.title} · Copy`,
          designJson,
          previewUrl: typeof previewUrl === "string" ? previewUrl : null,
        },
        select: { id: true, title: true, designJson: true, previewUrl: true },
      });
      await syncMediaObjectReferences(tx, {
        workspaceId: req.workspace!.id,
        referenceType: "Design",
        referenceId: created.id,
        value: { designJson, previewUrl },
      });
      await recordDesignVersion(tx, {
        workspaceId: req.workspace!.id,
        designId: created.id,
        createdById: req.auth!.userId,
        note: "Duplicated",
        snapshot: {
          title: created.title,
          designJson,
          previewUrl: typeof previewUrl === "string" ? previewUrl : null,
          status: current.status,
        },
      });
      return created;
    });
    res.status(201).json({ design: await resolveMediaObjectUris(duplicate, req.workspace!.id, "url", {
      siteId: current.siteId,
      brandId: current.brandId,
    }) });
  } catch (error) {
    next(error);
  }
});

router.delete("/:id", requireWritableWorkspace, async (req, res, next) => {
  try {
    const designId = z.string().parse(req.params.id);
    const result = await prisma.design.deleteMany({
      where: { id: designId, workspaceId: req.workspace!.id },
    });
    if (result.count === 0) {
      res.status(404).json({ error: "Design not found." });
      return;
    }
    res.json({ deleted: true });
  } catch (error) {
    next(error);
  }
});

export { router as designsRouter };
