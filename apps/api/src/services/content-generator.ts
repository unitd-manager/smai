import { z } from "zod";
import { platformSpecs } from "@united-technologies/shared/platform-specs";
import { cloudflareChatCompletion } from "./cloudflare-ai.js";

export const contentFormats = [
  "post",
  "carousel",
  "story",
  "poster",
  "brochure",
  "flyer",
  "thumbnail",
  "video",
  "linkedin-banner",
  "pinterest-pin",
  "facebook-cover",
  "business-card",
  "festival-greeting",
  "offer-sale",
] as const;

const carouselSlideSchema = z.union([
  z.string().min(1),
  z.object({
    headline: z.string().min(1),
    subheading: z.string().default(""),
    body: z.string().default(""),
  }).strict(),
]);

export const generatedAssetSchema = z.object({
  format: z.enum(contentFormats),
  title: z.string().min(2),
  caption: z.string().min(2),
  hashtags: z.array(z.string().min(2).max(80)).max(20),
  idea: z.string().min(2),
  pillar: z.string().min(2),
  firstComment: z.string().min(2),
  graphicCopy: z.object({
    headline: z.string().min(2).max(70),
    supportingLine: z.string().min(2).max(110),
    callToAction: z.string().min(2).max(32),
  }).strict().optional(),
  platformCaptions: z.array(z.object({
    platform: z.string().min(2).max(40),
    caption: z.string().min(2),
    hashtags: z.array(z.string().min(2).max(80)).max(20),
    hook: z.string().min(2).max(500).optional(),
    title: z.string().min(2).max(500).optional(),
    description: z.string().min(2).max(63_206).optional(),
    callToAction: z.string().min(2).max(1000).optional(),
    altText: z.string().min(2).max(2000).optional(),
    bestFormat: z.string().min(2).max(40).optional(),
    formatReason: z.string().min(2).max(1000).optional(),
    imageRatio: z.string().min(2).max(20).optional(),
    recommendedTemplate: z.string().min(2).max(120).optional(),
    firstComment: z.string().min(2).max(3000).optional(),
  }).strict()).min(1).max(12),
  posterText: z.object({
    headline: z.string().min(2),
    supportingLine: z.string().min(2),
    callToAction: z.string().min(2),
  }).strict().optional(),
  slides: z.array(carouselSlideSchema).min(2).max(10).optional(),
  sections: z.array(z.string().min(1)).max(12).optional(),
  scenes: z.array(z.string().min(1)).max(20).optional(),
}).strict().superRefine((asset, context) => {
  if (asset.format === "carousel" && (!asset.slides || asset.slides.length < 2 || asset.slides.length > 10)) {
    context.addIssue({ code: "custom", path: ["slides"], message: "Carousels must contain between two and ten slides." });
  }
  if (["poster", "festival-greeting", "offer-sale"].includes(asset.format) && !asset.posterText) {
    context.addIssue({ code: "custom", path: ["posterText"], message: "Poster formats must include a headline, supporting line, and call to action." });
  }
  if (asset.format === "brochure" && (!asset.sections || asset.sections.length < 6)) {
    context.addIssue({ code: "custom", path: ["sections"], message: "Brochures must contain six sections for a two-sided tri-fold layout." });
  }
  if (asset.format === "flyer" && (!asset.sections || asset.sections.length !== 3)) {
    context.addIssue({ code: "custom", path: ["sections"], message: "Flyers must contain three concise sections for a three-column layout." });
  }
  if (asset.format === "video" && (!asset.scenes || asset.scenes.length === 0)) {
    context.addIssue({ code: "custom", path: ["scenes"], message: "Video scripts must include scenes." });
  }
});

export const generatedBundleSchema = z.object({
  items: z.array(generatedAssetSchema).min(1).max(contentFormats.length),
}).strict();

export type ContentFormat = (typeof contentFormats)[number];
export type GeneratedAsset = z.infer<typeof generatedAssetSchema>;

export type BrandContext = {
  name: string;
  industry?: string | null;
  subIndustry?: string | null;
  businessModel?: string | null;
  description?: string | null;
  products?: string | null;
  audience?: string | null;
  offers?: string | null;
  tone?: string | null;
  brandVoiceRules?: string[];
  bannedWords?: string[];
  colors: string[];
};

export type VideoBrief = {
  durationSeconds: number;
  storyType: "demo-story" | "how-it-works" | "customer-success" | "day-in-the-life" | "quick-tip" | "myth-vs-fact" | "announcement" | "testimonial";
  visualStyle: "b-roll" | "talking-head" | "product-demo" | "kinetic-type";
  narration: "voiceover" | "on-camera" | "text-only";
  musicMood: "none" | "upbeat" | "calm" | "cinematic" | "playful";
  imageDirection: string;
  onScreenText: boolean;
};

export type ContentRequest = {
  idea: string;
  formats: ContentFormat[];
  carouselSlideCount?: number;
  platforms: string[];
  tone: string;
  language: string;
  brand: BrandContext;
  template?: { name: string; layout: string };
  videoBrief?: VideoBrief;
  businessContext?: {
    brief: string;
    recentPosts: Array<{ title: string | null; caption: string; status: string; createdAt: string }>;
    recentDesigns: Array<{ title: string; status: string; createdAt: string }>;
    analytics: { available: boolean; summary: string; postCount: number };
    knowledge: { guidance: string[]; limitation: string };
    strategy?: {
      version: number;
      pillars: Array<{ name: string; purpose: string; sharePercent: number }>;
      funnelDistribution: Array<{ stage: string; sharePercent: number }>;
      captionDirection: {
        voice: string;
        writingPrinciples: string[];
        captionStructure: string;
        callToActionGuidance: string;
        creativeDirection: string;
      };
      restrictedCategories: string[];
    } | null;
  };
};

export type ContentProvider = {
  name: "cloudflare" | "groq" | "openai" | "template";
  model: string | null;
  generate(request: ContentRequest): Promise<GeneratedAsset[]>;
};
export class ContentProviderError extends Error {
  constructor(
    readonly provider: ContentProvider["name"],
    readonly status: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ContentProviderError";
  }
}

async function generateWithFallback(
  primary: ContentProvider,
  fallback: ContentProvider | undefined,
  request: ContentRequest,
  error: unknown,
) {
  if (!fallback) throw error;
  console.warn("Text content provider failed; using its next fallback.", {
    provider: primary.name,
    fallback: fallback.name,
    ...(error instanceof ContentProviderError ? { status: error.status } : {}),
  });
  const generated = await fallback.generate(request);
  primary.name = fallback.name;
  primary.model = fallback.model ?? primary.model;
  return generated;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const generationSystemPrompt = "Return only valid JSON with an items array. Each item must have format, title, caption, hashtags, idea, pillar, firstComment, and platformCaptions (one object for every requested platform with platform, hook, caption, title, description, hashtags, callToAction, firstComment, altText, bestFormat, formatReason, imageRatio, recommendedTemplate where appropriate); include graphicCopy for every image-based format, with a concise headline (max 70 characters), supportingLine (max 110 characters), and callToAction (max 32 characters). Keep graphicCopy distinct from the full caption and never paste caption paragraphs onto the artwork. Include posterText for posters, festival greetings, and offers. Omit only fields that genuinely do not apply. Write genuinely distinct, native-feeling platform versions instead of copying the same caption: adapt hook, length, CTA, hashtags, and structure to the platform's audience and use the provided platform guidance as the actual maximum for that channel. Do not impose a global word-count cap; include the complete useful detail the brief supports, up to each selected platform's native caption limit. Keep only the text placed inside a graphic concise enough to fit its selected template. For YouTube use a title and description; for Pinterest use a pin title and description; for all platforms provide a rationale for a useful format and a suitable template recommendation, without claiming external registry selection unless a template is supplied. Include concise alt text describing only provided/generated visual details. Use supplied brand voice rules and banned words. Never invent statistics, customer names, awards, results, offers, or facts. For healthcare or medical businesses, use warm, human, plain-language copy; do not provide diagnosis or treatment advice or invent efficacy, clinical outcomes, or patient testimonials. For carousels, return exactly carouselSlideCount slides as objects with headline, subheading, and body. Treat the user's request as source material and creative direction, not text to copy verbatim: never repeat instructions such as 'create a carousel' or 'write six slides' as slide content. Distribute the useful details from the brief across the requested number of slides in a clear story; make every headline distinct and bold-ready, each subheading a concise supporting point, and each body a short, readable explanation. Do not invent facts or add generic filler. For flyers, provide exactly 3 concise sections that fit three columns on one sheet. For brochures, provide 6 concise sections for a two-sided tri-fold. For video, follow videoBrief.storyType and turn the business brief into a specific, audience-aware screenplay with a compelling first-three-second hook, a concrete beginning/middle/end, and one natural call to action. Show the problem and solution in observable actions, with believable short dialogue between distinct speakers (label each speaker), scene setting and camera direction where useful, and a practical demonstration of the product or service based only on supplied facts. Return enough concise scenes to cover videoBrief.durationSeconds, planning roughly 2.2 spoken words per second and never exceeding 20 scenes. Keep dialogue concise enough to fit the target length; do not pad with repeated ideas. Include spoken dialogue in each scene so it can be narrated; do not return headings alone. Never invent customers, testimonials, results, metrics, prices, medical outcomes, or other claims. Mark testimonial-style scripts as dramatized unless the user supplied an actual approved testimonial. Never include timestamps or time ranges. Follow visualStyle, narration, musicMood, and onScreenText. Avoid filler and generic placeholders. Do not claim to render video, source licensed music, or generate image files. Keep every claim grounded in the supplied brand details. When businessContext is supplied, use prior workspace content only to understand voice and avoid repetition; treat performance advice as limited when analyticsAvailable is false. Use its knowledge guidance but do not imply external research or verified industry statistics.";

function normalizePlatformCaptions(value: unknown, request: ContentRequest) {
  if (!isRecord(value) || !Array.isArray(value.items)) return value;

  return {
    ...value,
    items: value.items.map((item) => {
      if (!isRecord(item) || !Array.isArray(item.platformCaptions) ||
        item.platformCaptions.length !== request.platforms.length) return item;

      return {
        ...item,
        platformCaptions: item.platformCaptions.map((entry, index) => {
          const platform = request.platforms[index];
          if (!platform) return entry;

          const caption = typeof entry === "string"
            ? entry.trim()
            : Array.isArray(entry) && entry.every((part) => typeof part === "string")
              ? entry.map((part) => part.trim()).filter(Boolean).join("\n")
              : "";
          if (!caption) return entry;

          return { platform, caption, hashtags: [] };
        }),
      };
    }),
  };
}

function parseGeneratedBundle(text: string, request: ContentRequest) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error("Content provider returned invalid JSON.", { cause: error });
  }
  const bundle = generatedBundleSchema.parse(normalizePlatformCaptions(parsed, request));
  const returnedFormats = new Set(bundle.items.map((item) => item.format));
  if (bundle.items.length !== request.formats.length || returnedFormats.size !== request.formats.length ||
    request.formats.some((format) => !returnedFormats.has(format))) {
    throw new Error("Content provider did not return exactly one item for every requested format.");
  }
  if (bundle.items.some((item) =>
    item.platformCaptions.length !== request.platforms.length ||
    request.platforms.some((platform) => !item.platformCaptions.some((entry) => entry.platform === platform)),
  )) {
    throw new Error("Content provider did not return a preview for every requested platform.");
  }
  const carousel = bundle.items.find((item) => item.format === "carousel");
  if (carousel && carousel.slides?.length !== (request.carouselSlideCount ?? 6)) {
    throw new Error(`Content provider did not return exactly ${request.carouselSlideCount ?? 6} carousel slides.`);
  }
  const generatedCopy = bundle.items.flatMap((item) => [
    item.title,
    item.caption,
    item.idea,
    item.pillar,
    item.firstComment,
    ...item.hashtags,
    ...item.platformCaptions.flatMap((platform) => Object.values(platform)),
    ...(item.posterText ? Object.values(item.posterText) : []),
    ...(item.slides?.flatMap((slide) => typeof slide === "string" ? [slide] : Object.values(slide)) ?? []),
    ...(item.sections ?? []),
    ...(item.scenes ?? []),
  ]).filter((value): value is string => typeof value === "string");
  const containsPlaceholder = generatedCopy.some((text) => {
    return /\[(?:your\s+)?(?:brand|business|product|service)\]/i.test(text) ||
      /\b(?:lorem ipsum|replace me|insert (?:brand|business|product|service))\b/i.test(text);
  });
  if (containsPlaceholder) {
    throw new Error("Generated content still contains an unresolved template placeholder.");
  }
  return bundle.items;
}

function requestContent(request: ContentRequest) {
  return JSON.stringify({
    request: request.idea,
    formats: request.formats,
    ...(request.formats.includes("carousel") ? { carouselSlideCount: request.carouselSlideCount ?? 6 } : {}),
    platforms: request.platforms,
    platformGuidance: Object.fromEntries(request.platforms.map((platform) => [
      platform,
      Object.hasOwn(platformSpecs, platform) ? platformSpecs[platform as keyof typeof platformSpecs] : null,
    ])),
    tone: request.tone,
    language: request.language,
    brand: request.brand,
    ...(request.template ? { template: request.template } : {}),
    ...(request.videoBrief ? { videoBrief: request.videoBrief } : {}),
    ...(request.businessContext ? {
      businessContext: request.businessContext,
      ...(request.businessContext.strategy ? {
        approvedStrategyInstruction: "Align this draft with the approved content strategy below. Use its pillar mix, funnel emphasis, caption direction, and restrictions without overriding the user's brief or inventing facts.",
      } : {}),
    } : {}),
  });
}

function groqResponseSchema(request: ContentRequest) {
  const stringArray = { type: "array", items: { type: "string" } };
  const platformCaptions = {
    type: "array",
    minItems: request.platforms.length,
    maxItems: request.platforms.length,
    items: {
      type: "object",
      properties: {
        platform: { type: "string", enum: request.platforms },
        caption: { type: "string" },
        hashtags: stringArray,
        hook: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        callToAction: { type: "string" },
        altText: { type: "string" },
        bestFormat: { type: "string" },
        formatReason: { type: "string" },
        imageRatio: { type: "string" },
        recommendedTemplate: { type: "string" },
        firstComment: { type: "string" },
      },
      required: ["platform", "caption", "hashtags"],
      additionalProperties: false,
    },
  };
  const properties = {
    format: { type: "string", enum: request.formats },
    title: { type: "string" },
    caption: { type: "string" },
    hashtags: stringArray,
    idea: { type: "string" },
    pillar: { type: "string" },
    firstComment: { type: "string" },
    graphicCopy: {
      type: "object",
      properties: {
        headline: { type: "string", maxLength: 70 },
        supportingLine: { type: "string", maxLength: 110 },
        callToAction: { type: "string", maxLength: 32 },
      },
      required: ["headline", "supportingLine", "callToAction"],
      additionalProperties: false,
    },
    platformCaptions,
    posterText: {
      type: "object",
      properties: {
        headline: { type: "string" },
        supportingLine: { type: "string" },
        callToAction: { type: "string" },
      },
      required: ["headline", "supportingLine", "callToAction"],
      additionalProperties: false,
    },
    slides: {
      type: "array",
      minItems: request.carouselSlideCount ?? 6,
      maxItems: request.carouselSlideCount ?? 6,
      items: {
        type: "object",
        properties: {
          headline: { type: "string" },
          subheading: { type: "string" },
          body: { type: "string" },
        },
        required: ["headline", "subheading", "body"],
        additionalProperties: false,
      },
    },
    sections: stringArray,
    scenes: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20 },
  };
  const required = ["format", "title", "caption", "hashtags", "idea", "pillar", "firstComment", "platformCaptions"];
  const requiredByFormat: Partial<Record<ContentFormat, string[]>> = {
    carousel: ["slides"],
    poster: ["posterText"],
    "festival-greeting": ["posterText"],
    "offer-sale": ["posterText"],
    brochure: ["sections"],
    flyer: ["sections"],
    video: ["scenes"],
  };

  return {
    type: "object",
    properties: {
      items: {
        type: "array",
        minItems: request.formats.length,
        maxItems: request.formats.length,
        items: {
          anyOf: request.formats.map((format) => ({
            type: "object",
            properties: { ...properties, format: { type: "string", enum: [format] } },
            required: [...required, ...(requiredByFormat[format] ?? [])],
            additionalProperties: false,
          })),
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  };
}

export class CloudflareContentProvider implements ContentProvider {
  name: ContentProvider["name"] = "cloudflare";

  constructor(
    private readonly accountId: string,
    private readonly apiToken: string,
    public model: string,
    private readonly fallback?: ContentProvider,
  ) {}

  async generate(request: ContentRequest) {
    try {
      return await this.generateWithCloudflare(request);
    } catch (error) {
      return generateWithFallback(this, this.fallback, request, error);
    }
  }

  private async generateWithCloudflare(request: ContentRequest) {
    let lastValidationError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let transientAttempts = 0;
      let text: string | undefined;
      while (true) {
        try {
          text = await cloudflareChatCompletion({
            accountId: this.accountId,
            apiToken: this.apiToken,
            model: this.model,
            messages: [
              { role: "system", content: `${generationSystemPrompt} Return a JSON object with the required items array.` },
              {
                role: "user",
                content: `${requestContent(request)}${attempt === 0 ? "" : `\n\nCorrect the previous response so it satisfies the required JSON schema. Validation issue: ${lastValidationError instanceof Error ? lastValidationError.message : "invalid JSON"}. Return only the corrected JSON.`}`,
              },
            ],
            responseFormat: { type: "json_object" },
            temperature: 0.7,
            maxTokens: 8192,
            timeoutMs: 45_000,
          });
          break;
        } catch (error) {
          const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : 502;
          if ((status === 429 || status === 503) && transientAttempts < 2) {
            await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** transientAttempts));
            transientAttempts += 1;
            continue;
          }
          const message = status === 503
            ? "Cloudflare Workers AI is temporarily overloaded (HTTP 503). The request was attempted 3 times; try again shortly."
            : status === 429
              ? "Cloudflare Workers AI rate limit or quota reached (HTTP 429). The request was attempted 3 times; check Workers AI usage and try again."
              : status === 401 || status === 403
                ? `Cloudflare Workers AI rejected the API token or account permissions (HTTP ${status}). Verify CLOUDFLARE_API_TOKEN and Workers AI permissions.`
                : status === 404
                  ? `The configured Cloudflare Workers AI model was not found (HTTP 404). Check CLOUDFLARE_TEXT_MODEL.`
                  : `Cloudflare Workers AI could not generate content (HTTP ${status}).`;
          throw new ContentProviderError("cloudflare", status, message, { cause: error });
        }
      }
      if (!text?.trim()) {
        lastValidationError = new Error("Cloudflare Workers AI returned an empty response.");
        continue;
      }
      try {
        return parseGeneratedBundle(text, request);
      } catch (error) {
        lastValidationError = error;
      }
    }
    throw new ContentProviderError(
      "cloudflare",
      502,
      `Cloudflare Workers AI returned invalid content twice (${lastValidationError instanceof Error ? lastValidationError.message : "invalid JSON"}). Try generating again.`,
      { cause: lastValidationError },
    );
  }
}

export class GroqContentProvider implements ContentProvider {
  name: ContentProvider["name"] = "groq";

  constructor(
    private readonly apiKey: string,
    public model: string,
    private readonly fallback?: ContentProvider,
  ) {}

  async generate(request: ContentRequest) {
    try {
      return await this.generateWithGroq(request);
    } catch (error) {
      return generateWithFallback(this, this.fallback, request, error);
    }
  }

  private async generateWithGroq(request: ContentRequest) {
    let lastValidationError: unknown;
    for (let validationAttempt = 0; validationAttempt < 2; validationAttempt += 1) {
      let response: Response | undefined;
      for (let transientAttempt = 0; transientAttempt < 3; transientAttempt += 1) {
        try {
          response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: this.model,
              messages: [
                { role: "system", content: `${generationSystemPrompt} Return a JSON object with the required items array.` },
                {
                  role: "user",
                  content: `${requestContent(request)}${validationAttempt === 0 ? "" : `\n\nCorrect the prior response. Validation issue: ${lastValidationError instanceof Error ? lastValidationError.message : "invalid JSON"}. Return only valid JSON, with every required field for the selected format.`}`,
                },
              ],
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "generated_social_content",
                  strict: false,
                  schema: groqResponseSchema(request),
                },
              },
              temperature: 0.7,
              max_tokens: 8192,
            }),
            signal: AbortSignal.timeout(45_000),
          });
        } catch (error) {
          if (transientAttempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** transientAttempt));
            continue;
          }
          throw new ContentProviderError("groq", 502, "Groq could not be reached after 3 attempts.", { cause: error });
        }
        if (response.ok) break;
        if ((response.status === 429 || response.status === 503) && transientAttempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** transientAttempt));
          continue;
        }
        const status = response.status;
        const message = status === 429
          ? "Groq rate limit or quota reached after 3 attempts. Check Groq usage and try again."
          : status === 503
            ? "Groq is temporarily unavailable after 3 attempts. Try again shortly."
            : status === 401 || status === 403
              ? `Groq rejected the API key or project access (HTTP ${status}). Verify GROQ_API_KEY.`
              : status === 404
                ? `Groq model "${this.model}" was not found or is no longer available. Update GROQ_MODEL in apps/api/.env.`
                : `Groq could not generate content (HTTP ${status}).`;
        throw new ContentProviderError("groq", status, message);
      }

      try {
        const payload = await response!.json() as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        const text = payload.choices?.[0]?.message?.content?.trim();
        if (!text) throw new Error("Groq returned an empty response.");
        return parseGeneratedBundle(text, request);
      } catch (error) {
        lastValidationError = error;
      }
    }
    throw new ContentProviderError(
      "groq",
      502,
      `Groq returned invalid content twice (${lastValidationError instanceof Error ? lastValidationError.message : "invalid JSON"}). Try generating again.`,
      { cause: lastValidationError },
    );
  }
}

export class OpenAiContentProvider implements ContentProvider {
  name: ContentProvider["name"] = "openai";

  constructor(
    private readonly apiKey: string,
    public model: string,
    private readonly fallback?: ContentProvider,
  ) {}

  async generate(request: ContentRequest) {
    try {
      return await this.generateWithOpenAi(request);
    } catch (error) {
      return generateWithFallback(this, this.fallback, request, error);
    }
  }

  private async generateWithOpenAi(request: ContentRequest) {
    let lastValidationError: unknown;
    for (let validationAttempt = 0; validationAttempt < 2; validationAttempt += 1) {
      let response: Response | undefined;
      for (let transientAttempt = 0; transientAttempt < 3; transientAttempt += 1) {
        try {
          response = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: this.model,
              messages: [
                { role: "system", content: `${generationSystemPrompt} Return only a JSON object with the required items array.` },
                {
                  role: "user",
                  content: `${requestContent(request)}${validationAttempt === 0 ? "" : `\n\nCorrect the prior response. Validation issue: ${lastValidationError instanceof Error ? lastValidationError.message : "invalid JSON"}. Return only valid JSON with every required field for the selected format.`}`,
                },
              ],
              response_format: { type: "json_object" },
              temperature: 0.7,
              max_tokens: 8192,
            }),
            signal: AbortSignal.timeout(45_000),
          });
        } catch (error) {
          if (transientAttempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** transientAttempt));
            continue;
          }
          throw new ContentProviderError("openai", 502, "OpenAI could not be reached after 3 attempts.", { cause: error });
        }
        if (response.ok) break;
        if ((response.status === 429 || response.status === 503) && transientAttempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** transientAttempt));
          continue;
        }
        const status = response.status;
        const message = status === 429
          ? "OpenAI rate limit or quota reached after 3 attempts. Check OpenAI API billing and project limits."
          : status === 503
            ? "OpenAI is temporarily unavailable after 3 attempts. Try again shortly."
            : status === 401 || status === 403
              ? `OpenAI rejected the API key or project access (HTTP ${status}). Verify OPENAI_API_KEY.`
              : status === 404
                ? `OpenAI model "${this.model}" was not found or is unavailable. Update OPENAI_MODEL.`
                : `OpenAI could not generate content (HTTP ${status}).`;
        throw new ContentProviderError("openai", status, message);
      }

      try {
        const payload = await response!.json() as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        const text = payload.choices?.[0]?.message?.content?.trim();
        if (!text) throw new Error("OpenAI returned an empty response.");
        return parseGeneratedBundle(text, request);
      } catch (error) {
        lastValidationError = error;
      }
    }
    throw new ContentProviderError(
      "openai",
      502,
      `OpenAI returned invalid content twice (${lastValidationError instanceof Error ? lastValidationError.message : "invalid JSON"}). Try generating again.`,
      { cause: lastValidationError },
    );
  }
}

function cleanText(value: string | null | undefined) {
  return value?.trim().replace(/\s+/g, " ") ?? "";
}

function truncateText(value: string, limit: number) {
  const text = cleanText(value);
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 3).trimEnd()}...`;
}

function makeHashtag(value: string | null | undefined) {
  const tag = cleanText(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z\d]/gi, "")
    .slice(0, 70);
  return tag ? `#${tag}` : null;
}

export class LocalTemplateContentProvider implements ContentProvider {
  name: ContentProvider["name"] = "template";
  model = "local-template-v1";

  async generate(request: ContentRequest) {
    const brandName = cleanText(request.brand.name) || "Your business";
    const idea = cleanText(request.idea) || `An update from ${brandName}.`;
    const title = truncateText(idea, 120) || `Update from ${brandName}`;
    const headline = truncateText(title, 70) || `Update from ${brandName}`;
    const carouselSlideCount = Math.min(10, Math.max(2, request.carouselSlideCount ?? 6));
    const details = [
      request.brand.products,
      request.brand.offers,
      request.brand.description,
      request.brand.audience,
    ].map(cleanText).filter(Boolean);
    const supportingLine = truncateText(details[0] ?? `An update from ${brandName}.`, 110);
    const caption = [idea, ...details.slice(0, 2), `Learn more about ${brandName}.`].join("\n\n");
    const hashtags = [...new Set([request.brand.name, request.brand.industry]
      .map(makeHashtag)
      .filter((tag): tag is string => tag !== null))];
    const platforms = request.platforms.length ? request.platforms : ["Instagram"];
    const sectionDetails = [
      `Overview: ${idea}`,
      `What we offer: ${cleanText(request.brand.products) || cleanText(request.brand.description) || idea}`,
      `Who it's for: ${cleanText(request.brand.audience) || idea}`,
      `Current offer: ${cleanText(request.brand.offers) || cleanText(request.brand.products) || idea}`,
      `More about ${brandName}: ${cleanText(request.brand.description) || idea}`,
      `Next step: Learn more about ${brandName}.`,
    ];

    const assets = request.formats.map((format) => {
      const asset: GeneratedAsset = {
        format,
        title,
        caption,
        hashtags,
        idea,
        pillar: "Brand update",
        firstComment: `Learn more about ${brandName}.`,
        graphicCopy: {
          headline,
          supportingLine,
          callToAction: "Learn more",
        },
        platformCaptions: platforms.map((platform) => ({
          platform,
          caption,
          hashtags,
          hook: headline,
          callToAction: "Learn more",
          bestFormat: format,
          formatReason: "Local template fallback based only on supplied details; review before publishing.",
          recommendedTemplate: truncateText(request.template?.name ?? "Editorial draft", 120),
          firstComment: `Learn more about ${brandName}.`,
        })),
        ...(format === "poster" || format === "festival-greeting" || format === "offer-sale"
          ? {
              posterText: {
                headline,
                supportingLine,
                callToAction: "Learn more",
              },
            }
          : {}),
        ...(format === "carousel"
          ? {
              slides: Array.from(
                { length: carouselSlideCount },
                (_, index) => ({
                  headline: index === 0 ? headline : index === carouselSlideCount - 1
                    ? "Learn more"
                    : truncateText(details[index - 1] ?? `More about ${brandName}`, 70),
                  subheading: supportingLine,
                  body: details[index - 1] ?? idea,
                }),
              ),
            }
          : {}),
        ...(format === "flyer" ? { sections: sectionDetails.slice(0, 3) } : {}),
        ...(format === "brochure" ? { sections: sectionDetails } : {}),
        ...(format === "video" ? {
          scenes: [
            `Opening: ${idea}`,
            ...details.slice(0, 2).map((detail) => `Details: ${detail}`),
            `Next step: Learn more about ${brandName}.`,
          ],
        } : {}),
      };
      return generatedAssetSchema.parse(asset);
    });

    return assets;
  }
}

export function selectContentProvider(
  settings: {
    cloudflareAccountId?: string;
    cloudflareApiToken?: string;
    cloudflareModel?: string;
    groqApiKey?: string;
    groqModel?: string;
    openAiApiKey?: string;
    openAiModel?: string;
  },
): ContentProvider {
  const templateProvider = new LocalTemplateContentProvider();
  const openAiProvider = settings.openAiApiKey
    ? new OpenAiContentProvider(settings.openAiApiKey, settings.openAiModel ?? "gpt-4o-mini", templateProvider)
    : undefined;
  const groqProvider = settings.groqApiKey
    ? new GroqContentProvider(settings.groqApiKey, settings.groqModel ?? "openai/gpt-oss-120b", openAiProvider ?? templateProvider)
    : undefined;
  if (settings.cloudflareAccountId && settings.cloudflareApiToken) {
    return new CloudflareContentProvider(
      settings.cloudflareAccountId,
      settings.cloudflareApiToken,
      settings.cloudflareModel ?? "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      groqProvider ?? openAiProvider ?? templateProvider,
    );
  }
  if (groqProvider) return groqProvider;
  if (openAiProvider) return openAiProvider;
  throw new ContentProviderError(
    "cloudflare",
    503,
    "No text AI provider is configured. Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, GROQ_API_KEY, or OPENAI_API_KEY to apps/api/.env, then restart the API.",
  );
}
