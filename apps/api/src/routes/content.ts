import { Router } from "express";
import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { createDesignDocument, renderDesignPageSvg, type DesignDocument } from "@united-technologies/shared/design-document";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { cloudflareAiConfigured, env } from "../env.js";
import { prisma } from "../db.js";
import { requireAuth, requireCompleteBrandProfile, requireWritableWorkspace, requireWorkspace } from "../middleware/auth.js";
import {
  ContentProviderError,
  contentFormats,
  selectContentProvider,
  type ContentProvider,
  type GeneratedAsset,
} from "../services/content-generator.js";
import { starterTemplates } from "../services/template-library.js";
import { getBusinessContext } from "../services/business-context.js";
import { recordDesignVersion, recordGeneratedContentVersion } from "../services/content-version-history.js";
import { getAiGenerationLimit } from "../services/plan-limits.js";
import { readStoredBytes } from "../services/object-storage.js";
import { createAiComposedDesign } from "../services/design-composition.js";
import { createAiDesignDocument, generateCloudflareArtworkImage, generateGroqSvgDesign, imageAspectRatio, imageDesignFormats, isPhotorealisticArtworkRequested, selectArtworkProviders, type ArtworkGenerationProvider, type DesignCopy } from "../services/design-image-generator.js";
import { externalizeEmbeddedMedia, registerMediaObject, resolveMediaObjectUris, syncMediaObjectReferences } from "../services/media-object-storage.js";

const router = Router();
const templateMatchesFormat = (templateFormat: string | undefined, format: string) =>
  templateFormat === format || templateFormat === "video" && format === "thumbnail";

async function fetchPexelsImageDataUrls(query: string, count: number, format: string, apiKey: string | undefined) {
  if (!apiKey || !query.trim() || count < 1) return [];
  try {
    const aspectRatio = imageDesignFormats.includes(format as (typeof imageDesignFormats)[number])
      ? imageAspectRatio(format as (typeof imageDesignFormats)[number])
      : "1:1";
    const [ratioWidth, ratioHeight] = aspectRatio.split(":").map(Number);
    const orientation = ratioWidth === ratioHeight ? "square" : ratioWidth! > ratioHeight! ? "landscape" : "portrait";
    const response = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(query.trim())}&per_page=${Math.min(count, 12)}&orientation=${orientation}`, {
      headers: { Authorization: apiKey },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return [];
    const payload = await response.json() as { photos?: Array<{ src?: { large?: string; large2x?: string } }> };
    const images = await Promise.all((payload.photos ?? []).slice(0, count).map(async (photo) => {
      const source = photo.src?.large2x ?? photo.src?.large;
      if (!source) return null;
      const url = new URL(source);
      if (url.protocol !== "https:" || url.hostname !== "images.pexels.com") return null;
      const asset = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
      if (!asset.ok || !asset.headers.get("content-type")?.startsWith("image/")) return null;
      const bytes = Buffer.from(await asset.arrayBuffer());
      if (bytes.length > 12 * 1024 * 1024) return null;
      const contentType = asset.headers.get("content-type")?.split(";")[0] ?? "image/jpeg";
      return `data:${contentType};base64,${bytes.toString("base64")}`;
    }));
    return images.filter((image): image is string => typeof image === "string");
  } catch {
    return [];
  }
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += concurrency) {
    results.push(...await Promise.all(items.slice(index, index + concurrency).map((item, offset) => task(item, index + offset))));
  }
  return results;
}

function normalizeGraphicText(value: string | undefined, fallback: string, limit: number) {
  const text = value?.trim().replace(/\s+/g, " ") || fallback.trim().replace(/\s+/g, " ");
  if (text.length <= limit) return text;
  const clipped = text.slice(0, limit - 1);
  const wordBoundary = clipped.lastIndexOf(" ");
  return `${clipped.slice(0, wordBoundary > limit * 0.75 ? wordBoundary : clipped.length).trimEnd()}…`;
}

function designCopyForAsset(asset: GeneratedAsset): DesignCopy {
  const firstSlide = asset.slides?.[0];
  const leadSlide = firstSlide && typeof firstSlide === "object" ? firstSlide : undefined;
  const graphicCopy = asset.graphicCopy ?? asset.posterText;
  const platformCta = asset.platformCaptions.find((item) => item.callToAction?.trim())?.callToAction;
  const firstCaptionLine = asset.caption.split(/(?<=[.!?])\s+/)[0] ?? asset.caption;
  const sections = asset.slides?.map((slide, index) => typeof slide === "string" ? ({
    title: normalizeGraphicText(slide, `Key message ${index + 1}`, 70),
    body: normalizeGraphicText(firstCaptionLine, asset.caption, 180),
  }) : ({
    title: normalizeGraphicText(slide.headline, `Key message ${index + 1}`, 70),
    body: normalizeGraphicText(slide.body || slide.subheading, asset.caption, 180),
  })) ?? asset.sections?.map((section, index) => {
    const [title, ...body] = section.split(/:\s*/, 2);
    return {
      title: normalizeGraphicText(title, `Key message ${index + 1}`, 70),
      body: normalizeGraphicText(body.join(": "), asset.caption, 180),
    };
  }) ?? [];
  return {
    headline: normalizeGraphicText(graphicCopy?.headline, leadSlide?.headline ?? asset.title, 70),
    supportingLine: normalizeGraphicText(graphicCopy?.supportingLine, leadSlide?.subheading || leadSlide?.body || firstCaptionLine, 110),
    callToAction: normalizeGraphicText(graphicCopy?.callToAction, platformCta ?? "Learn more", 32),
    sections: sections.length ? sections : [{ title: "Learn more", body: normalizeGraphicText(asset.caption, asset.title, 180) }],
  };
}

type StoredVisual = {
  id: string;
  storageKey: string;
  mediaObjectId: string;
  mediaObjectScopeKey: string;
};

async function storeGeneratedVisuals(
  workspaceId: string,
  siteId: string | null,
  brandId: string,
  images: Map<string, Buffer>,
  tx: Prisma.TransactionClient,
) {
  const visuals = new Map<string, StoredVisual>();
  for (const [format, image] of images) {
    const object = await registerMediaObject({
      workspaceId,
      siteId,
      brandId,
      bytes: image,
      mimeType: "image/webp",
      sizeBytes: image.length,
      sha256: createHash("sha256").update(image).digest("hex"),
    }, tx);
    visuals.set(format, {
      id: randomUUID(),
      storageKey: object.storageKey,
      mediaObjectId: object.id,
      mediaObjectScopeKey: object.scopeKey,
    });
  }
  return visuals;
}

const artworkLayouts = ["editorial", "split", "bold", "collage", "framed", "magazine", "type-led", "triptych", "spotlight", "grid"] as const;

function selectArtworkLayouts(templateLayout: string | undefined, recommendedTemplate: string | undefined, format: string) {
  const template = templateLayout && artworkLayouts.includes(templateLayout as (typeof artworkLayouts)[number]) ? templateLayout : undefined;
  const recommendation = recommendedTemplate?.toLowerCase() ?? "";
  const aiChoice = artworkLayouts.find((layout) => recommendation.includes(layout) ||
    (layout === "split" && /split|image and text/.test(recommendation)) ||
    (layout === "magazine" && /editorial|cover/.test(recommendation)) ||
    (layout === "spotlight" && /product|portrait|photo/.test(recommendation)));
  const formatDefault = format === "carousel" ? "editorial" : "split";
  const selected = template ?? aiChoice ?? formatDefault;
  const alternatives = artworkLayouts.filter((layout) => layout !== selected);
  return [selected, ...alternatives].slice(0, 3);
}
const requestSchema = z.object({
  idea: z.string().trim().default(""),
  formats: z.array(z.enum(contentFormats)).min(1).max(contentFormats.length),
  carouselSlideCount: z.number().int().min(2).max(10).optional(),
  templateId: z.string().trim().min(1).optional(),
  templateCopy: z.object({
    headline: z.string().trim().max(180),
    supportingLine: z.string().trim().max(500),
    callToAction: z.string().trim().max(120),
  }).optional(),
  useBrandTemplate: z.boolean().default(false),
  platforms: z.array(z.string().trim().min(2).max(40)).min(1).max(12),
  tone: z.string().trim().max(80).default(""),
  language: z.string().trim().min(2).max(40).default("English"),
  useBrandProfile: z.boolean().default(true),
  useWorkspaceContext: z.boolean().default(true),
  videoBrief: z.object({
    durationSeconds: z.number().int().min(15).max(300),
    storyType: z.enum(["demo-story", "how-it-works", "customer-success", "day-in-the-life", "quick-tip", "myth-vs-fact", "announcement", "testimonial"]).default("demo-story"),
    visualStyle: z.enum(["b-roll", "talking-head", "product-demo", "kinetic-type"]),
    narration: z.enum(["voiceover", "on-camera", "text-only"]),
    musicMood: z.enum(["none", "upbeat", "calm", "cinematic", "playful"]),
    imageDirection: z.string().trim().default(""),
    onScreenText: z.boolean(),
  }).optional(),
  automationKey: z.string().trim().min(1).max(191).optional(),
});
const filterSchema = z.object({
  format: z.string().trim().min(1).optional(),
  platform: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  brandId: z.string().trim().min(1).optional(),
  library: z.enum(["media", "gallery"]).optional(),
  summary: z.enum(["true"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
const editSchema = z.object({
  title: z.string().trim().min(2).optional(),
  caption: z.string().trim().min(2).optional(),
  hashtags: z.array(z.string().trim().min(2).max(80)).max(20).optional(),
  platformCaptions: z.array(z.object({
    platform: z.string().trim().min(2).max(40),
    caption: z.string().trim().min(2).max(63_206),
    hashtags: z.array(z.string().trim().min(2).max(80)).max(20),
    hook: z.string().trim().min(2).max(500).optional(),
    title: z.string().trim().min(2).max(500).optional(),
    description: z.string().trim().min(2).max(63_206).optional(),
    callToAction: z.string().trim().min(2).max(1000).optional(),
    altText: z.string().trim().min(2).max(2000).optional(),
    bestFormat: z.string().trim().min(2).max(40).optional(),
    formatReason: z.string().trim().min(2).max(1000).optional(),
    imageRatio: z.string().trim().min(2).max(20).optional(),
    recommendedTemplate: z.string().trim().min(2).max(120).optional(),
    firstComment: z.string().trim().min(2).max(3000).optional(),
  }).strict()).min(1).max(12).optional(),
}).refine((value) => Object.keys(value).length > 0);
const regeneratePlatformSchema = z.object({
  platform: z.string().trim().min(2).max(40),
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

router.use(requireAuth, requireWorkspace, requireCompleteBrandProfile);

router.get("/configuration", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    provider: cloudflareAiConfigured ? "cloudflare" : env.GROQ_API_KEY ? "groq" : env.OPENAI_API_KEY ? "openai" : null,
    configured: Boolean(cloudflareAiConfigured || env.GROQ_API_KEY || env.OPENAI_API_KEY),
    cloudflareConfigured: cloudflareAiConfigured,
    groqConfigured: Boolean(env.GROQ_API_KEY),
    openaiConfigured: Boolean(env.OPENAI_API_KEY),
    setup: "Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, GROQ_API_KEY, or OPENAI_API_KEY to apps/api/.env and restart the API.",
  });
});

router.post("/generate", requireWritableWorkspace, async (req, res, next) => {
  try {
    const input = requestSchema.parse(req.body);
    const brandId = req.header("x-brand-id");
    const brand = await prisma.brand.findFirst({
      where: { workspaceId: req.workspace!.id, ...(brandId ? { id: brandId } : {}) },
      select: {
        id: true,
        name: true,
        profile: {
          select: {
            industry: true,
            description: true,
            products: true,
            audience: true,
            offers: true,
            tone: true,
            brandVoiceRules: true,
            bannedWords: true,
          },
        },
        kit: { select: { colors: true, fonts: true, templateIds: true, logoUrl: true } },
      },
    });
    if (!brand) {
      res.status(404).json({ error: "No brand profile exists in this workspace." });
      return;
    }
    if (input.automationKey) {
      const existing = await prisma.generatedContent.findFirst({
        where: { automationKey: input.automationKey, workspaceId: req.workspace!.id, brandId: brand.id },
        select: { id: true, contentJson: true },
      });
      if (existing) {
        res.json({ generatedCount: 1, items: [{ ...existing, designs: [] }] });
        return;
      }
    }
    const storedTemplate = input.templateId
      ? await prisma.template.findFirst({
          where: {
            id: input.templateId,
            active: true,
            OR: [
              { workspaceId: null, resellerId: null },
              { workspaceId: req.workspace!.id },
            ],
          },
        })
      : null;
    const starterTemplate = input.templateId
      ? starterTemplates.find((item) => item.id === input.templateId)
      : undefined;
    const requestedTemplate = storedTemplate ?? (starterTemplate
      ? {
          id: starterTemplate.id,
          name: starterTemplate.name,
          format: starterTemplate.format,
          templateJson: starterTemplate.templateJson,
        }
      : null);
    if (input.templateId && !requestedTemplate) {
      res.status(404).json({ error: "The selected template is no longer available." });
      return;
    }
    const templateFormat = requestedTemplate
      ? contentFormats.find((format) => format === requestedTemplate.format)
      : undefined;
    if (requestedTemplate && (!templateFormat || !input.formats.some((format) => templateMatchesFormat(templateFormat, format)))) {
      res.status(400).json({ error: "Choose the selected template's format before creating content." });
      return;
    }
    const preferredTemplates = new Map<string, { id: string; name: string; format: string; templateJson: Prisma.JsonValue }>();
    const preferredTemplateIds = Array.isArray(brand.kit?.templateIds)
      ? brand.kit.templateIds.filter((id): id is string => typeof id === "string")
      : [];
    if (!requestedTemplate && input.useBrandTemplate && preferredTemplateIds.length) {
      const savedTemplates = await prisma.template.findMany({
        where: {
          id: { in: preferredTemplateIds },
          active: true,
          OR: [{ workspaceId: null, resellerId: null }, { workspaceId: req.workspace!.id }],
        },
        select: { id: true, name: true, format: true, templateJson: true },
      });
      const templatesById = new Map<string, { id: string; name: string; format: string; templateJson: Prisma.JsonValue }>(
        savedTemplates.map((template) => [template.id, template]),
      );
      for (const template of starterTemplates) {
        if (preferredTemplateIds.includes(template.id)) {
          templatesById.set(template.id, template);
        }
      }
      if (preferredTemplateIds.some((id) => !templatesById.has(id))) {
        res.status(409).json({ error: "A preferred brand template is no longer available. Update the Brand Kit before generating content." });
        return;
      }
      for (const id of preferredTemplateIds) {
        const template = templatesById.get(id)!;
        const format = contentFormats.find((candidate) => candidate === template.format);
        if (format && input.formats.includes(format)) {
          if (preferredTemplates.has(format)) {
            res.status(409).json({ error: `More than one preferred brand template is configured for ${format}. Update the Brand Kit.` });
            return;
          }
          preferredTemplates.set(format, template);
        }
      }
    }
    const brandColors = Array.isArray(brand.kit?.colors)
      ? brand.kit.colors.filter((color): color is string => typeof color === "string")
      : [];
    const brandFonts = Array.isArray(brand.kit?.fonts)
      ? brand.kit.fonts.filter((font): font is string => typeof font === "string")
      : [];
    let brandLogoSrc: string | undefined;
    const logoAssetId = brand.kit?.logoUrl?.startsWith("media://") ? brand.kit.logoUrl.slice("media://".length) : "";
    if (logoAssetId) {
      const logoAsset = await prisma.mediaAsset.findFirst({
        where: { id: logoAssetId, workspaceId: req.workspace!.id, OR: [{ brandId: null }, { brandId: brand.id }], mimeType: { in: ["image/jpeg", "image/png", "image/webp"] } },
        select: { mimeType: true, fileData: true, storageKey: true },
      });
      if (logoAsset) {
        const logoBytes = await readStoredBytes(logoAsset.storageKey, logoAsset.fileData);
        if (logoBytes) brandLogoSrc = `data:${logoAsset.mimeType};base64,${logoBytes.toString("base64")}`;
      }
    }

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const usage = await prisma.generatedContent.count({
        where: { workspaceId: req.workspace!.id, provider: { not: "duplicate" }, createdAt: { gte: monthStart } },
      });
    const generationLimit = getAiGenerationLimit(
      req.workspace!.subscriptionPlan,
      req.workspace!.subscriptionStatus,
      req.workspace!.trialEndsAt,
      now,
      req.workspace!.trialExempt,
    );
    if (generationLimit !== null && usage + input.formats.length > generationLimit) {
      res.status(403).json({
        error: `This workspace has reached its ${generationLimit} monthly generation limit.`,
        code: "GENERATION_LIMIT_REACHED",
      });
      return;
    }

    let provider: ContentProvider;
    let generated: GeneratedAsset[];
    try {
      provider = selectContentProvider({
        cloudflareAccountId: env.CLOUDFLARE_ACCOUNT_ID,
        cloudflareApiToken: env.CLOUDFLARE_API_TOKEN,
        cloudflareModel: env.CLOUDFLARE_TEXT_MODEL,
        groqApiKey: env.GROQ_API_KEY,
        groqModel: env.GROQ_MODEL,
        openAiApiKey: env.OPENAI_API_KEY,
        openAiModel: env.OPENAI_MODEL,
      });
      const businessContext = input.useWorkspaceContext
        ? await getBusinessContext(req.workspace!.id, brand.id, input.idea)
        : undefined;
      const defaultTemplate = requestedTemplate ?? preferredTemplates.get(input.formats[0]!);
      generated = await provider.generate({
        idea: input.idea,
        formats: input.formats,
        ...(input.formats.includes("carousel") ? { carouselSlideCount: input.carouselSlideCount ?? 6 } : {}),
        platforms: input.platforms,
        tone: input.tone || (input.useBrandProfile ? brand.profile?.tone : undefined) || "warm and confident",
        language: input.language,
        ...(input.videoBrief && input.formats.includes("video") ? { videoBrief: input.videoBrief } : {}),
        brand: {
          name: brand.name,
          ...(input.useBrandProfile ? {
            industry: brand.profile?.industry,
            description: brand.profile?.description,
            products: brand.profile?.products,
            audience: brand.profile?.audience,
            offers: brand.profile?.offers,
            tone: brand.profile?.tone,
            brandVoiceRules: Array.isArray(brand.profile?.brandVoiceRules)
              ? brand.profile.brandVoiceRules.filter((rule): rule is string => typeof rule === "string")
              : [],
            bannedWords: Array.isArray(brand.profile?.bannedWords)
              ? brand.profile.bannedWords.filter((word): word is string => typeof word === "string")
              : [],
          } : {}),
          colors: brandColors,
        },
        ...(businessContext ? { businessContext } : {}),
        ...(defaultTemplate ? {
          template: {
            name: defaultTemplate.name,
            layout: isJsonRecord(defaultTemplate.templateJson) && typeof defaultTemplate.templateJson.layout === "string"
              ? defaultTemplate.templateJson.layout
              : "editorial",
          },
        } : {}),
      });
    } catch (error) {
      if (!(error instanceof ContentProviderError)) throw error;
      console.error("Content provider request failed.", { provider: error.provider, status: error.status });
      res.status(error.status === 429 || error.status === 503 ? error.status : 502).json({ error: error.message });
      return;
    }

    const designWarnings: string[] = [];
    let carouselArtworkFailed = false;
    const designDocumentsByFormat = new Map<string, DesignDocument[]>();
    const visualBuffersByFormat = new Map<string, Buffer>();
    const aiArtworkFormats = new Set<string>();
    await Promise.all(generated.map(async (asset) => {
      const imageFormat = imageDesignFormats.find((format) => format === asset.format);
      if (!imageFormat) return;

      const template = requestedTemplate ?? preferredTemplates.get(asset.format);
      const templateJson = template && isJsonRecord(template.templateJson) ? template.templateJson : undefined;
      const templateLayout = typeof templateJson?.layout === "string" ? templateJson.layout : undefined;
      const layouts = selectArtworkLayouts(templateLayout, asset.platformCaptions[0]?.recommendedTemplate, asset.format);
      const photoFirst = isPhotorealisticArtworkRequested(input.idea, brand.profile?.industry ?? "", brand.profile?.products ?? "");
      const artworkProviders = selectArtworkProviders({
        photorealistic: photoFirst,
        groqConfigured: Boolean(env.GROQ_API_KEY),
        cloudflareConfigured: cloudflareAiConfigured,
      });
      const query = [
        brand.profile?.industry,
        brand.profile?.products,
        asset.idea,
        asset.title,
      ].filter((value): value is string => typeof value === "string" && value.trim().length > 0)
        .join(" ").split(/\s+/).slice(0, 14).join(" ");
      const prompt = [
        `Business: ${brand.name}${brand.profile?.industry ? ` (${brand.profile.industry})` : ""}.`,
        brand.profile?.description ? `Business context: ${brand.profile.description}` : "",
        brand.profile?.products ? `Relevant products or services: ${brand.profile.products}` : "",
        `Campaign direction: ${input.idea.trim() || asset.idea}`,
        `Specific content concept: ${asset.idea}`,
        `Artwork title: ${asset.title}`,
        "Create only the visual asset. Do not add unrequested captions, logos, or watermarks. If the brief asks for visible screen content, signage, or labels, render that requested content as part of the scene; editable branded typography is composed separately.",
      ].filter(Boolean).join("\n\n").slice(0, 2200);
      let visualImage: Buffer | null = null;
      let generatedArtworkProvider: ArtworkGenerationProvider | null = null;
      for (const candidate of artworkProviders) {
        try {
          const image = candidate === "groq"
            ? (await generateGroqSvgDesign({
                apiKey: env.GROQ_API_KEY!,
                model: env.GROQ_MODEL,
                prompt,
                format: imageFormat,
                layout: layouts[0],
                brandName: brand.name,
                brandContext: [brand.profile?.description, brand.profile?.industry, brand.profile?.products, brand.profile?.audience].filter((value): value is string => Boolean(value)),
                colors: brandColors,
              })).image
            : await generateCloudflareArtworkImage({
                accountId: env.CLOUDFLARE_ACCOUNT_ID!,
                apiToken: env.CLOUDFLARE_API_TOKEN!,
                model: env.CLOUDFLARE_IMAGE_MODEL,
                prompt,
                format: imageFormat,
                layout: layouts[0],
                photoFirst,
                brandName: brand.name,
                brandContext: [brand.profile?.description, brand.profile?.industry, brand.profile?.products, brand.profile?.audience].filter((value): value is string => Boolean(value)),
                colors: brandColors,
              });
          visualImage = image;
          generatedArtworkProvider = candidate;
          aiArtworkFormats.add(asset.format);
          if (candidate !== artworkProviders[0]) {
            designWarnings.push(`${asset.title}: Groq artwork was unavailable; Cloudflare Workers AI supplied the fallback image.`);
          }
          break;
        } catch (error) {
          const detail = error instanceof Error ? error.message
            .replace(env.CLOUDFLARE_API_TOKEN ?? "\u0000", "[redacted]")
            .replace(env.GROQ_API_KEY ?? "\u0000", "[redacted]")
            .replace(/[\r\n\t]+/g, " ")
            .slice(0, 240) : "Unknown artwork provider error";
          console.warn("Artwork provider failed; trying the next fallback.", {
            format: asset.format,
            provider: candidate,
            detail,
          });
        }
      }
      if (!visualImage) {
        const stockImages = await fetchPexelsImageDataUrls(query, 1, asset.format, env.PEXELS_API_KEY);
        const encodedImage = stockImages[0]?.split(",", 2)[1];
        if (encodedImage) visualImage = Buffer.from(encodedImage, "base64");
      }
      if (!visualImage) {
        designWarnings.push(`${asset.title}: AI and stock images were unavailable; a local editable design without a background image was created.`);
        if (asset.format === "carousel") {
          carouselArtworkFailed = true;
          designWarnings.push(`${asset.title}: the carousel was not saved because it requires a distinct image for every slide.`);
        }
        return;
      }
      if (generatedArtworkProvider === null) {
        designWarnings.push(`${asset.title}: prompt-matched artwork was unavailable; licensed stock imagery was used instead.`);
      }
      const imageData = await sharp(visualImage, { limitInputPixels: 25_000_000 })
        .rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 84, effort: 4 })
        .toBuffer();
      visualBuffersByFormat.set(asset.format, imageData);
      const copy = designCopyForAsset(asset);
      if (input.templateCopy) {
        copy.headline = normalizeGraphicText(input.templateCopy.headline, copy.headline, 70);
        copy.supportingLine = normalizeGraphicText(input.templateCopy.supportingLine, copy.supportingLine, 110);
        copy.callToAction = normalizeGraphicText(input.templateCopy.callToAction, copy.callToAction, 32);
      }
      const carouselPageCount = asset.format === "carousel" ? asset.slides?.length ?? 6 : undefined;
      let carouselImageData: Buffer[] | undefined;
      if (carouselPageCount && carouselPageCount > 1) {
        if (!generatedArtworkProvider) {
          carouselArtworkFailed = true;
          designWarnings.push(`${asset.title}: unique AI carousel images are unavailable because no AI artwork provider produced the cover.`);
          return;
        }
        try {
          carouselImageData = await mapWithConcurrency(copy.sections.slice(1, carouselPageCount), 2, async (section, index) => {
            const slidePrompt = [
              prompt,
              `Create a distinct image for carousel slide ${index + 2} of ${carouselPageCount}.`,
              `This slide's specific message is "${section.title}": ${section.body}`,
              "Give this slide a different subject framing and camera composition from the other slides while keeping the same campaign palette and visual world.",
              "Do not repeat the cover image or depict text.",
            ].join("\n\n");
            const slideLayout = ["editorial", "split", "magazine", "spotlight", "framed", "triptych", "grid", "collage", "bold"][index] ?? "editorial";
            const slidePhotoFirst = isPhotorealisticArtworkRequested(slidePrompt, brand.profile?.industry ?? "", brand.profile?.products ?? "");
            const slideImage = generatedArtworkProvider === "cloudflare"
              ? await generateCloudflareArtworkImage({
                  accountId: env.CLOUDFLARE_ACCOUNT_ID!,
                  apiToken: env.CLOUDFLARE_API_TOKEN!,
                  model: env.CLOUDFLARE_IMAGE_MODEL,
                  prompt: slidePrompt,
                  format: "carousel",
                  layout: slideLayout,
                  photoFirst: slidePhotoFirst,
                  brandName: brand.name,
                  brandContext: [brand.profile?.description, brand.profile?.industry, brand.profile?.products, brand.profile?.audience].filter((value): value is string => Boolean(value)),
                  colors: brandColors,
                })
              : (await generateGroqSvgDesign({
                  apiKey: env.GROQ_API_KEY!,
                  model: env.GROQ_MODEL,
                  prompt: slidePrompt,
                  format: "carousel",
                  brandName: brand.name,
                  brandContext: [brand.profile?.description, brand.profile?.industry, brand.profile?.products, brand.profile?.audience].filter((value): value is string => Boolean(value)),
                  colors: brandColors,
                })).image;
            return sharp(slideImage, { limitInputPixels: 25_000_000 })
              .rotate()
              .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
              .webp({ quality: 84, effort: 4 })
              .toBuffer();
          });
        } catch (error) {
          carouselArtworkFailed = true;
          designWarnings.push(`${asset.title}: could not generate a separate AI image for every carousel slide. ${error instanceof Error ? error.message.replace(/[\r\n\t]+/g, " ").slice(0, 180) : "Retry the design."}`);
          console.error("Could not generate distinct AI images for every carousel slide.", {
            provider: generatedArtworkProvider,
            detail: error instanceof Error ? error.message.slice(0, 240) : "Unknown artwork provider error",
          });
          return;
        }
      }
      const documents = layouts.map((layout, variant) => createAiDesignDocument({
        id: `dynamic-${asset.format}-${variant}`,
        title: asset.title,
        format: imageFormat,
        layout,
        ...(template && variant === 0 ? { templateId: template.id } : {}),
        ...(carouselPageCount && carouselImageData ? { carouselPageCount, carouselImageData } : {}),
        brandName: brand.name,
        colors: brandColors,
        fonts: brandFonts,
        imageData,
        copy,
        prompt,
        model: generatedArtworkProvider === "cloudflare" ? env.CLOUDFLARE_IMAGE_MODEL
          : generatedArtworkProvider === "groq" ? env.GROQ_MODEL
            : "pexels",
        provider: generatedArtworkProvider ?? "pexels",
        ...(brandLogoSrc ? { logoSrc: brandLogoSrc } : {}),
      }));
      try {
        documents[0] = await createAiComposedDesign(documents[0]!, {
          format: asset.format,
          title: asset.title,
          colors: brandColors,
          fonts: brandFonts,
        });
      } catch (error) {
        designWarnings.push(`${asset.title}: AI layout planning kept the image-aware base composition (${error instanceof Error ? error.message : "layout planning failed"}).`.slice(0, 360));
      }
      designDocumentsByFormat.set(asset.format, documents);
    }));
    if (carouselArtworkFailed) {
      res.status(502).json({
        error: "Could not create separate AI images for every carousel slide. No content was saved; retry after checking image-generation provider availability.",
        designWarnings,
      });
      return;
    }

    const saved = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Workspace WHERE id = ${req.workspace!.id} FOR UPDATE`;
      const currentUsage = await tx.generatedContent.count({
        where: {
          workspaceId: req.workspace!.id,
          provider: { not: "duplicate" },
          createdAt: { gte: monthStart },
        },
      });
      if (generationLimit !== null && currentUsage + generated.length > generationLimit) {
        return { limitReached: true as const, used: currentUsage, items: [] };
      }
      const storedVisuals = await storeGeneratedVisuals(
        req.workspace!.id,
        req.workspace!.siteId,
        brand.id,
        visualBuffersByFormat,
        tx,
      );
      const items = [];
      for (const asset of generated) {
        const template = requestedTemplate ?? preferredTemplates.get(asset.format);
        const graphicCopy = designCopyForAsset(asset);
        if (input.templateCopy) {
          graphicCopy.headline = normalizeGraphicText(input.templateCopy.headline, graphicCopy.headline, 70);
          graphicCopy.supportingLine = normalizeGraphicText(input.templateCopy.supportingLine, graphicCopy.supportingLine, 110);
          graphicCopy.callToAction = normalizeGraphicText(input.templateCopy.callToAction, graphicCopy.callToAction, 32);
        }
        const posterText = asset.posterText
          ? {
              headline: graphicCopy.headline,
              supportingLine: graphicCopy.supportingLine,
              callToAction: graphicCopy.callToAction,
            }
          : undefined;
        const contentJson = await externalizeEmbeddedMedia({
          ...asset,
          ...(imageDesignFormats.includes(asset.format as (typeof imageDesignFormats)[number]) ? { graphicCopy } : {}),
          ...(posterText ? { posterText } : {}),
          ...(asset.format === "video" && input.videoBrief ? { videoBrief: input.videoBrief } : {}),
          platforms: input.platforms,
          tone: input.tone || brand.profile?.tone || "warm and confident",
          language: input.language,
        }, { workspaceId: req.workspace!.id, siteId: req.workspace!.siteId, brandId: brand.id }, tx);
        const content = await tx.generatedContent.create({
          data: {
            workspaceId: req.workspace!.id,
            siteId: req.workspace!.siteId,
            resellerId: req.workspace!.resellerId,
            brandId: brand.id,
            ...(input.automationKey ? { automationKey: input.automationKey } : {}),
            request: input.idea || null,
            contentJson: contentJson as Prisma.InputJsonValue,
            provider: provider.name,
            model: provider.model,
          },
          select: { id: true, contentJson: true, provider: true, createdAt: true },
        });
        await syncMediaObjectReferences(tx, {
          workspaceId: req.workspace!.id,
          referenceType: "GeneratedContent",
          referenceId: content.id,
          value: contentJson,
        });
        await recordGeneratedContentVersion(tx, {
          workspaceId: req.workspace!.id,
          generatedContentId: content.id,
          createdById: req.auth!.userId,
          snapshot: content.contentJson as Prisma.InputJsonValue,
          note: "Created",
        });
        const visualImage = visualBuffersByFormat.get(asset.format);
        const storedVisual = storedVisuals.get(asset.format);
        if (visualImage && !storedVisual) {
          throw new Error(`Generated visual storage was not prepared for ${asset.format}.`);
        }
        const visualAsset = visualImage && storedVisual
          ? await tx.mediaAsset.create({
              data: {
                id: storedVisual.id,
                workspaceId: req.workspace!.id,
                resellerId: req.workspace!.resellerId,
                brandId: brand.id,
                ownerId: req.auth!.userId,
                mediaObjectId: storedVisual.mediaObjectId,
                mediaObjectScopeKey: storedVisual.mediaObjectScopeKey,
                inGallery: false,
                fileName: `${asset.title.replace(/[\\/:*?"<>|]/g, "-").slice(0, 170) || "generated-design"}.webp`,
                storageKey: storedVisual.storageKey,
                mimeType: "image/webp",
                sizeBytes: BigInt(visualImage.length),
                metadata: { source: "generated-design", contentId: content.id },
              },
              select: { id: true },
            })
          : null;
        const designs = await Promise.all(
          (designDocumentsByFormat.get(asset.format)?.map((_, variant) => variant) ??
            (templateMatchesFormat(template?.format, asset.format) ? [0] : [0, 1, 2])).map(async (variant) => {
            const appliesTemplate = templateMatchesFormat(template?.format, asset.format);
            const templateJson = template && appliesTemplate && isJsonRecord(template.templateJson) ? template.templateJson : undefined;
            const preparedDocuments = designDocumentsByFormat.get(asset.format);
            const preparedDocument = preparedDocuments?.[variant];
            const layout = preparedDocument?.metadata?.layout ?? (typeof templateJson?.layout === "string" ? templateJson.layout : undefined);
            const previewTemplate = templateJson ? { ...templateJson } : undefined;
            const fallbackDocument = createDesignDocument({
              id: `${content.id}-${variant}`,
              title: asset.title,
              colors: brandColors,
              fonts: brandFonts,
              logoSrc: brandLogoSrc,
              variant,
              format: asset.format,
              template: previewTemplate,
              templateId: appliesTemplate ? template?.id : undefined,
              content: {
                brandName: brand.name,
                caption: graphicCopy.supportingLine,
                ...(asset.slides ? { slides: asset.slides } : {}),
                ...(asset.sections ? { sections: asset.sections } : {}),
                posterText: graphicCopy,
              },
            });
            const document = preparedDocument
              ? {
                  ...preparedDocument,
                  id: `${content.id}-${variant}`,
                  pages: preparedDocument.pages.map((page, pageIndex) => ({
                    ...page,
                    id: `${content.id}-${variant}-page-${pageIndex + 1}`,
                  })),
                }
              : fallbackDocument;
            const persistedDocument = await externalizeEmbeddedMedia(document, {
              workspaceId: req.workspace!.id,
              siteId: req.workspace!.siteId,
              brandId: brand.id,
            }, tx);
            const previewUrl = await externalizeEmbeddedMedia(renderDesignPageSvg(document), {
              workspaceId: req.workspace!.id,
              siteId: req.workspace!.siteId,
              brandId: brand.id,
            }, tx);
            const design = await tx.design.create({
              data: {
                workspaceId: req.workspace!.id,
                siteId: req.workspace!.siteId,
                resellerId: req.workspace!.resellerId,
                brandId: brand.id,
                templateId: appliesTemplate ? template?.id ?? null : null,
                title: `${asset.title} · ${(layout ?? ["editorial", "collage", "bold"][variant] ?? "editorial").replaceAll("-", " ")} design`,
                designJson: {
                  generatedContentId: content.id,
                  format: asset.format,
                  platforms: input.platforms,
                  document: persistedDocument,
                  variant,
                  ...(visualAsset ? { visualAssetId: visualAsset.id } : {}),
                  template: previewTemplate ?? null,
                } as Prisma.InputJsonValue,
                previewUrl: typeof previewUrl === "string" ? previewUrl : null,
                status: "DRAFT",
              },
              select: { id: true, title: true, previewUrl: true, designJson: true, status: true },
            });
            await syncMediaObjectReferences(tx, {
              workspaceId: req.workspace!.id,
              referenceType: "Design",
              referenceId: design.id,
              value: { designJson: design.designJson, previewUrl: design.previewUrl },
            });
            return design;
          }),
        );
        for (const design of designs) {
          await recordDesignVersion(tx, {
            workspaceId: req.workspace!.id,
            designId: design.id,
            createdById: req.auth!.userId,
            snapshot: {
              title: design.title,
              designJson: design.designJson as Prisma.InputJsonValue,
              previewUrl: design.previewUrl,
              status: design.status,
            },
            note: "Created",
          });
        }
        items.push({ ...content, designs });
      }
      return { limitReached: false as const, used: currentUsage + generated.length, items };
    }, { maxWait: 10_000, timeout: 30_000 }).catch((error: unknown) => {
      console.error("Could not confirm generated content metadata; stored media objects were retained.", {
        workspaceId: req.workspace!.id,
      });
      throw error;
    });
    if (saved.limitReached) {
      if (generationLimit === null) throw new Error("Unrestricted trial generation was incorrectly limited.");
      res.status(403).json({
        error: `This workspace has reached its ${generationLimit} monthly generation limit.`,
        code: "GENERATION_LIMIT_REACHED",
      });
      return;
    }

    res.status(201).json({
      provider: provider.name,
      fallbackUsed: provider.name === "template",
      ...(provider.name === "template" ? {
        fallbackNotice: "AI providers were unavailable; this draft uses a local template based only on supplied details. Review it before publishing.",
      } : {}),
      cloudflareConfigured: cloudflareAiConfigured,
      groqConfigured: Boolean(env.GROQ_API_KEY),
      openaiConfigured: Boolean(env.OPENAI_API_KEY),
      configured: Boolean(cloudflareAiConfigured || env.GROQ_API_KEY || env.OPENAI_API_KEY),
      renderer: aiArtworkFormats.size ? "prompt-led-ai-artwork"
        : visualBuffersByFormat.size ? "image-backed-stock-artwork"
          : "built-in-svg",
      aiArtworkGenerated: aiArtworkFormats.size > 0,
      ...(designWarnings.length ? { designWarnings } : {}),
      generatedCount: generated.length,
      usage: { used: saved.used, limit: generationLimit },
      items: await Promise.all(saved.items.map((item) =>
        resolveMediaObjectUris(item, req.workspace!.id, "url", {
          siteId: req.workspace!.siteId,
          brandId: brand.id,
        }))),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/", async (req, res, next) => {
  try {
    const filter = filterSchema.parse(req.query);
    const brandId = filter.brandId === "all" ? undefined : filter.brandId ?? req.header("x-brand-id") ?? undefined;
    if (filter.summary === "true") {
      const limit = filter.limit ?? 20;
      const conditions = [
        Prisma.sql`c.workspaceId = ${req.workspace!.id}`,
        Prisma.sql`c.provider <> 'platform-regeneration'`,
      ];
      if (filter.library) conditions.push(Prisma.sql`c.inGallery = ${filter.library === "gallery"}`);
      if (brandId) conditions.push(Prisma.sql`c.brandId = ${brandId}`);
      if (filter.status) conditions.push(Prisma.sql`c.status = ${filter.status.toUpperCase()}`);
      if (filter.format) conditions.push(Prisma.sql`JSON_UNQUOTE(JSON_EXTRACT(c.contentJson, '$.format')) = ${filter.format}`);
      if (filter.platform) conditions.push(Prisma.sql`JSON_CONTAINS(JSON_EXTRACT(c.contentJson, '$.platforms'), JSON_QUOTE(${filter.platform}))`);
      const rows = await prisma.$queryRaw<Array<{
        id: string;
        brandId: string;
        request: string | null;
        format: string | null;
        title: string | null;
        caption: string | null;
        hashtags: unknown;
        provider: string;
        status: string;
        createdAt: Date;
        brandName: string;
      }>>(Prisma.sql`
        SELECT c.id, c.brandId, LEFT(c.request, 320) AS request,
          JSON_UNQUOTE(JSON_EXTRACT(c.contentJson, '$.format')) AS format,
          JSON_UNQUOTE(JSON_EXTRACT(c.contentJson, '$.title')) AS title,
          LEFT(JSON_UNQUOTE(JSON_EXTRACT(c.contentJson, '$.caption')), 2200) AS caption,
          JSON_EXTRACT(c.contentJson, '$.hashtags') AS hashtags,
          c.provider, c.status, c.createdAt, b.name AS brandName
        FROM GeneratedContent c
        INNER JOIN Brand b ON b.id = c.brandId
        WHERE ${Prisma.join(conditions, " AND ")}
        ORDER BY c.createdAt DESC, c.id DESC
        LIMIT ${limit + 1} OFFSET ${filter.offset}
      `);
      const page = rows.slice(0, limit);
      res.json({
        items: page.map((row) => {
          return {
            id: row.id,
            brandId: row.brandId,
            request: row.request,
            provider: row.provider,
            status: row.status,
            createdAt: row.createdAt,
            brand: { name: row.brandName },
            contentJson: {
              ...(row.format ? { format: row.format } : {}),
              ...(row.title ? { title: row.title } : {}),
              ...(row.caption ? { caption: row.caption } : {}),
              hashtags: stringArray(row.hashtags),
            },
          };
        }),
        hasMore: rows.length > limit,
        nextOffset: filter.offset + page.length,
      });
      return;
    }
    const rows = await prisma.generatedContent.findMany({
      where: {
        workspaceId: req.workspace!.id,
        ...(filter.library ? { inGallery: filter.library === "gallery" } : {}),
        provider: { not: "platform-regeneration" },
        ...(brandId ? { brandId } : {}),
        ...(filter.status ? { status: filter.status.toUpperCase() } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        brandId: true,
        request: true,
        contentJson: true,
        provider: true,
        status: true,
        createdAt: true,
        brand: { select: { name: true, profile: { select: { country: true } } } },
      },
    });
    const [countryBrands, contentCounts] = await Promise.all([
      prisma.brand.findMany({
        where: { workspaceId: req.workspace!.id, ...(brandId ? { id: brandId } : {}) },
        select: { id: true, profile: { select: { country: true } } },
      }),
      prisma.generatedContent.groupBy({
        by: ["brandId"],
        where: {
          workspaceId: req.workspace!.id,
          provider: { not: "platform-regeneration" },
          ...(filter.library ? { inGallery: filter.library === "gallery" } : {}),
          ...(brandId ? { brandId } : {}),
          ...(filter.status ? { status: filter.status.toUpperCase() } : {}),
        },
        _count: { _all: true },
      }),
    ]);
    const countByBrand = new Map(contentCounts.map((entry) => [entry.brandId, entry._count._all]));
    const countriesByName = new Map<string, { country: string; brandCount: number; itemCount: number }>();
    for (const brand of countryBrands) {
      const country = brand.profile?.country?.trim() || "Country not set";
      const current = countriesByName.get(country) ?? { country, brandCount: 0, itemCount: 0 };
      current.brandCount += 1;
      current.itemCount += countByBrand.get(brand.id) ?? 0;
      countriesByName.set(country, current);
    }
    const filteredRows = rows.filter((row) => {
      const content = row.contentJson;
      if (!isJsonRecord(content)) return !filter.format && !filter.platform;
      const record = content;
      const formatMatches = !filter.format || record.format === filter.format;
      const platforms = Array.isArray(record.platforms) ? record.platforms : [];
      const platformMatches = !filter.platform || platforms.includes(filter.platform);
      return formatMatches && platformMatches;
    });
    res.json({
      items: filteredRows.filter((row) => row.provider !== "platform-regeneration"),
      countries: [...countriesByName.values()].sort((left, right) => left.country.localeCompare(right.country)),
      cloudflareConfigured: cloudflareAiConfigured,
      groqConfigured: Boolean(env.GROQ_API_KEY),
      openaiConfigured: Boolean(env.OPENAI_API_KEY),
      configured: Boolean(cloudflareAiConfigured || env.GROQ_API_KEY || env.OPENAI_API_KEY),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const id = z.string().min(1).parse(req.params.id);
    const item = await prisma.generatedContent.findFirst({
      where: { id, workspaceId: req.workspace!.id },
      select: { id: true, siteId: true, brandId: true, contentJson: true, request: true, provider: true, status: true, createdAt: true },
    });
    if (!item) {
      res.status(404).json({ error: "Saved content was not found in this workspace." });
      return;
    }
    res.json({
      item: await resolveMediaObjectUris(item, req.workspace!.id, "url", {
        siteId: item.siteId,
        brandId: item.brandId,
      }),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:id/versions", async (req, res, next) => {
  try {
    const contentId = z.string().min(1).parse(req.params.id);
    const content = await prisma.generatedContent.findFirst({
      where: { id: contentId, workspaceId: req.workspace!.id },
      select: { id: true, siteId: true, brandId: true },
    });
    if (!content) {
      res.status(404).json({ error: "Generated content was not found." });
      return;
    }
    const versions = await prisma.contentVersion.findMany({
      where: { workspaceId: req.workspace!.id, generatedContentId: contentId },
      orderBy: { version: "desc" },
      take: 100,
      select: { id: true, version: true, snapshot: true, note: true, createdAt: true },
    });
    res.json({
      versions: await Promise.all(versions.map((version) =>
        resolveMediaObjectUris(version, req.workspace!.id, "url", {
          siteId: content.siteId,
          brandId: content.brandId,
        }))),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/:id/versions/:version/restore", requireWritableWorkspace, async (req, res, next) => {
  try {
    const contentId = z.string().min(1).parse(req.params.id);
    const versionNumber = z.coerce.number().int().min(1).parse(req.params.version);
    const [current, version] = await Promise.all([
      prisma.generatedContent.findFirst({
        where: { id: contentId, workspaceId: req.workspace!.id },
        select: { id: true, brandId: true, contentJson: true },
      }),
      prisma.contentVersion.findFirst({
        where: { workspaceId: req.workspace!.id, generatedContentId: contentId, version: versionNumber },
        select: { snapshot: true },
      }),
    ]);
    if (!current || !version) {
      res.status(404).json({ error: "Content or selected version was not found." });
      return;
    }
    if (!isJsonRecord(current.contentJson) || !isJsonRecord(version.snapshot)) {
      res.status(409).json({ error: "This content version cannot be restored because its saved data is invalid." });
      return;
    }
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM GeneratedContent WHERE id = ${contentId} FOR UPDATE`;
      const lockedCurrent = await tx.generatedContent.findFirst({
        where: { id: contentId, workspaceId: req.workspace!.id },
        select: { siteId: true, brandId: true, contentJson: true },
      });
      if (!lockedCurrent || !isJsonRecord(lockedCurrent.contentJson)) {
        throw new Error("Generated content was removed before its version could be restored.");
      }
      await recordGeneratedContentVersion(tx, {
        workspaceId: req.workspace!.id,
        generatedContentId: contentId,
        createdById: req.auth!.userId,
        snapshot: lockedCurrent.contentJson as Prisma.InputJsonValue,
        note: `Before restoring version ${versionNumber}`,
      });
      const restoredJson = await externalizeEmbeddedMedia(version.snapshot, {
        workspaceId: req.workspace!.id,
        siteId: lockedCurrent.siteId,
        brandId: lockedCurrent.brandId,
      }, tx);
      const restored = await tx.generatedContent.update({
        where: { id: contentId },
        data: { contentJson: restoredJson as Prisma.InputJsonValue },
        select: { id: true, siteId: true, brandId: true, contentJson: true, status: true },
      });
      await syncMediaObjectReferences(tx, {
        workspaceId: req.workspace!.id,
        referenceType: "GeneratedContent",
        referenceId: contentId,
        value: restored.contentJson,
      });
      await tx.auditLog.create({
        data: {
          workspaceId: req.workspace!.id,
          actorId: req.auth!.userId,
          action: "content.version.restored",
          targetType: "generated-content",
          targetId: contentId,
          metadata: { version: versionNumber },
        },
      });
      return restored;
    });
    res.json({
      item: await resolveMediaObjectUris(updated, req.workspace!.id, "url", {
        siteId: updated.siteId,
        brandId: updated.brandId,
      }),
    });
  } catch (error) {
    next(error);
  }
});

router.patch("/:id", requireWritableWorkspace, async (req, res, next) => {
  try {
    const input = editSchema.parse(req.body);
    const contentId = z.string().min(1).parse(req.params.id);
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM GeneratedContent WHERE id = ${contentId} AND workspaceId = ${req.workspace!.id} FOR UPDATE`;
      const current = await tx.generatedContent.findFirst({
        where: { id: contentId, workspaceId: req.workspace!.id },
        select: { id: true, siteId: true, brandId: true, contentJson: true },
      });
      if (!current) return null;
      const sourceContent = current.contentJson;
      if (!isJsonRecord(sourceContent)) {
        throw new Error("Stored content is not in the expected format.");
      }
      const contentJson = await externalizeEmbeddedMedia({ ...sourceContent, ...input }, {
        workspaceId: req.workspace!.id,
        siteId: current.siteId,
        brandId: current.brandId,
      }, tx) as Prisma.InputJsonObject;
      const changed = JSON.stringify(contentJson) !== JSON.stringify(sourceContent);
      const saved = await tx.generatedContent.update({
        where: { id: current.id },
        data: { contentJson },
        select: { id: true, siteId: true, brandId: true, contentJson: true, status: true },
      });
      await syncMediaObjectReferences(tx, {
        workspaceId: req.workspace!.id,
        referenceType: "GeneratedContent",
        referenceId: current.id,
        value: saved.contentJson,
      });
      if (changed) {
        await recordGeneratedContentVersion(tx, {
          workspaceId: req.workspace!.id,
          generatedContentId: current.id,
          createdById: req.auth!.userId,
          snapshot: saved.contentJson as Prisma.InputJsonValue,
          note: "Edited",
        });
      }
      return saved;
    });
    if (!updated) {
      res.status(404).json({ error: "Generated content was not found." });
      return;
    }
    res.json({
      item: await resolveMediaObjectUris(updated, req.workspace!.id, "url", {
        siteId: updated.siteId,
        brandId: updated.brandId,
      }),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/:id/regenerate-platform", requireWritableWorkspace, async (req, res, next) => {
  try {
    const input = regeneratePlatformSchema.parse(req.body);
    const contentId = z.string().min(1).parse(req.params.id);
    const current = await prisma.generatedContent.findFirst({
      where: { id: contentId, workspaceId: req.workspace!.id },
      select: { id: true, brandId: true, request: true, contentJson: true },
    });
    if (!current || !isJsonRecord(current.contentJson)) {
      res.status(404).json({ error: "Generated content was not found." });
      return;
    }
    const content = current.contentJson;
    const format = z.enum(contentFormats).safeParse(content.format);
    const platforms = Array.isArray(content.platforms) ? content.platforms : [];
    if (!format.success || !platforms.includes(input.platform)) {
      res.status(400).json({ error: "Choose a platform already included in this content set." });
      return;
    }
    const brand = await prisma.brand.findFirst({
      where: { id: current.brandId, workspaceId: req.workspace!.id },
      select: {
        id: true,
        name: true,
        profile: {
          select: {
            industry: true, description: true, products: true, audience: true, offers: true, tone: true,
            brandVoiceRules: true, bannedWords: true,
          },
        },
        kit: { select: { colors: true } },
      },
    });
    if (!brand) {
      res.status(404).json({ error: "The brand for this content is no longer available." });
      return;
    }
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const usage = await prisma.generatedContent.count({
        where: { workspaceId: req.workspace!.id, provider: { not: "duplicate" }, createdAt: { gte: monthStart } },
      });
    const generationLimit = getAiGenerationLimit(
      req.workspace!.subscriptionPlan,
      req.workspace!.subscriptionStatus,
      req.workspace!.trialEndsAt,
      now,
      req.workspace!.trialExempt,
    );
    if (generationLimit !== null && usage >= generationLimit) {
      res.status(403).json({
        error: `This workspace has reached its ${generationLimit} monthly generation limit.`,
        code: "GENERATION_LIMIT_REACHED",
      });
      return;
    }
    let provider: ContentProvider;
    const brandColors = Array.isArray(brand.kit?.colors)
      ? brand.kit.colors.filter((color): color is string => typeof color === "string")
      : [];
    let regenerated;
    try {
      provider = selectContentProvider({
        cloudflareAccountId: env.CLOUDFLARE_ACCOUNT_ID,
        cloudflareApiToken: env.CLOUDFLARE_API_TOKEN,
        cloudflareModel: env.CLOUDFLARE_TEXT_MODEL,
        groqApiKey: env.GROQ_API_KEY,
        groqModel: env.GROQ_MODEL,
        openAiApiKey: env.OPENAI_API_KEY,
        openAiModel: env.OPENAI_MODEL,
      });
      const businessContext = await getBusinessContext(req.workspace!.id, brand.id, current.request ?? "");
      const result = await provider.generate({
        idea: current.request ?? (typeof content.idea === "string" ? content.idea : current.id),
        formats: [format.data],
        platforms: [input.platform],
        tone: typeof content.tone === "string" ? content.tone : brand.profile?.tone ?? "warm and confident",
        language: typeof content.language === "string" ? content.language : "English",
        brand: {
          name: brand.name,
          industry: brand.profile?.industry,
          description: brand.profile?.description,
          products: brand.profile?.products,
          audience: brand.profile?.audience,
          offers: brand.profile?.offers,
          tone: brand.profile?.tone,
          brandVoiceRules: Array.isArray(brand.profile?.brandVoiceRules)
            ? brand.profile.brandVoiceRules.filter((rule): rule is string => typeof rule === "string")
            : [],
          bannedWords: Array.isArray(brand.profile?.bannedWords)
            ? brand.profile.bannedWords.filter((word): word is string => typeof word === "string")
            : [],
          colors: brandColors,
        },
        businessContext,
      });
      const item = result[0];
      const platformCaption = item?.platformCaptions.find((preview) => preview.platform === input.platform);
      if (!platformCaption) throw new Error("The AI provider did not return the requested platform version.");
      regenerated = platformCaption;
    } catch (error) {
      if (!(error instanceof ContentProviderError)) throw error;
      console.error("Platform caption regeneration failed.", { provider: error.provider, status: error.status });
      res.status(error.status === 429 || error.status === 503 ? error.status : 502).json({ error: error.message });
      return;
    }
    const existingCaptions = Array.isArray(content.platformCaptions)
      ? content.platformCaptions.filter(isJsonRecord)
      : [];
    const platformCaptions = [
      ...existingCaptions.filter((preview) => preview.platform !== input.platform),
      regenerated,
    ];
    const updatedContent = { ...content, platformCaptions };
    const saved = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Workspace WHERE id = ${req.workspace!.id} FOR UPDATE`;
      const currentUsage = await tx.generatedContent.count({
        where: { workspaceId: req.workspace!.id, provider: { not: "duplicate" }, createdAt: { gte: monthStart } },
      });
      if (generationLimit !== null && currentUsage >= generationLimit) return null;
      await tx.generatedContent.create({
        data: {
          workspaceId: req.workspace!.id,
          resellerId: req.workspace!.resellerId,
          brandId: brand.id,
          request: `Regenerated ${input.platform} copy for ${current.id}`,
          contentJson: { format: format.data, platform: input.platform },
          provider: "platform-regeneration",
          model: provider.model,
          status: "INTERNAL",
        },
      });
      await tx.generatedContent.update({ where: { id: current.id }, data: { contentJson: updatedContent } });
      await recordGeneratedContentVersion(tx, {
        workspaceId: req.workspace!.id,
        generatedContentId: current.id,
        createdById: req.auth!.userId,
        snapshot: updatedContent as Prisma.InputJsonValue,
        note: `Regenerated ${input.platform} copy`,
      });
      return currentUsage + 1;
    });
    if (saved === null) {
      if (generationLimit === null) throw new Error("Unrestricted trial regeneration was incorrectly limited.");
      res.status(403).json({
        error: `This workspace has reached its ${generationLimit} monthly generation limit.`,
        code: "GENERATION_LIMIT_REACHED",
      });
      return;
    }
    res.json({
      provider: provider.name,
      cloudflareConfigured: cloudflareAiConfigured,
      groqConfigured: Boolean(env.GROQ_API_KEY),
      openaiConfigured: Boolean(env.OPENAI_API_KEY),
      configured: Boolean(cloudflareAiConfigured || env.GROQ_API_KEY || env.OPENAI_API_KEY),
      platformCaption: regenerated,
      usage: { used: saved, limit: generationLimit },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/:id/duplicate", requireWritableWorkspace, async (req, res, next) => {
  try {
    const contentId = z.string().min(1).parse(req.params.id);
    const current = await prisma.generatedContent.findFirst({
      where: { id: contentId, workspaceId: req.workspace!.id },
      select: { id: true, siteId: true, brandId: true, resellerId: true, request: true, contentJson: true, provider: true, model: true },
    });
    if (!current) {
      res.status(404).json({ error: "Generated content was not found." });
      return;
    }
    const sourceContent = current.contentJson;
    if (!isJsonRecord(sourceContent)) {
      res.status(500).json({ error: "Stored content is not in the expected format." });
      return;
    }
    const designs = await prisma.design.findMany({
      where: {
        workspaceId: req.workspace!.id,
        designJson: { path: "$.generatedContentId", equals: current.id },
      },
      select: { title: true, designJson: true, previewUrl: true, status: true },
    });
    const duplicated = await prisma.$transaction(async (tx) => {
      const scope = {
        workspaceId: req.workspace!.id,
        siteId: current.siteId,
        brandId: current.brandId,
      };
      const contentJson = await externalizeEmbeddedMedia(sourceContent, scope, tx) as Prisma.InputJsonObject;
      const content = await tx.generatedContent.create({
        data: {
          workspaceId: req.workspace!.id,
          siteId: current.siteId,
          resellerId: current.resellerId,
          brandId: current.brandId,
          request: current.request,
          contentJson,
          provider: "duplicate",
          model: null,
          status: "COMPLETED",
        },
        select: { id: true, contentJson: true, provider: true, createdAt: true },
      });
      await syncMediaObjectReferences(tx, {
        workspaceId: req.workspace!.id,
        referenceType: "GeneratedContent",
        referenceId: content.id,
        value: contentJson,
      });
      await recordGeneratedContentVersion(tx, {
        workspaceId: req.workspace!.id,
        generatedContentId: content.id,
        createdById: req.auth!.userId,
        snapshot: contentJson,
        note: "Duplicated",
      });
      const copiedDesigns = await Promise.all(designs.map(async (design) => {
        const designJson = await externalizeEmbeddedMedia(isJsonRecord(design.designJson)
          ? { ...design.designJson, generatedContentId: content.id }
          : { generatedContentId: content.id }, scope, tx) as Prisma.InputJsonObject;
        const previewUrl = await externalizeEmbeddedMedia(design.previewUrl, scope, tx);
        const copied = await tx.design.create({
          data: {
            workspaceId: req.workspace!.id,
            siteId: current.siteId,
            resellerId: current.resellerId,
            brandId: current.brandId,
            title: `${design.title} · Copy`,
            designJson,
            previewUrl: typeof previewUrl === "string" ? previewUrl : null,
            status: design.status,
          },
          select: { id: true, title: true, previewUrl: true, status: true },
        });
        await syncMediaObjectReferences(tx, {
          workspaceId: req.workspace!.id,
          referenceType: "Design",
          referenceId: copied.id,
          value: { designJson, previewUrl },
        });
        await recordDesignVersion(tx, {
          workspaceId: req.workspace!.id,
          designId: copied.id,
          createdById: req.auth!.userId,
          snapshot: {
            title: copied.title,
            designJson,
            previewUrl: copied.previewUrl,
            status: copied.status,
          },
          note: "Duplicated",
        });
        return copied;
      }));
      return { ...content, designs: copiedDesigns };
    });
    res.status(201).json({ item: duplicated });
  } catch (error) {
    next(error);
  }
});

router.delete("/:id", requireWritableWorkspace, async (req, res, next) => {
  try {
    const contentId = z.string().min(1).parse(req.params.id);
    const current = await prisma.generatedContent.findFirst({
      where: { id: contentId, workspaceId: req.workspace!.id },
      select: { id: true },
    });
    if (!current) {
      res.status(404).json({ error: "Generated content was not found." });
      return;
    }
    const designs = await prisma.design.findMany({
      where: {
        workspaceId: req.workspace!.id,
        designJson: { path: "$.generatedContentId", equals: current.id },
      },
      select: { id: true },
    });
    await prisma.$transaction([
      prisma.design.deleteMany({ where: { id: { in: designs.map((design) => design.id) }, workspaceId: req.workspace!.id } }),
      prisma.generatedContent.delete({ where: { id: current.id } }),
    ]);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

export { router as contentRouter };
