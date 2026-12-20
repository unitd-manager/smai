import { z } from "zod";
import { cloudflareAiConfigured, env } from "../env.js";
import { cloudflareChatCompletion } from "./cloudflare-ai.js";

const funnelStages = ["Awareness", "Consideration", "Conversion", "Retention"] as const;
const strategyFormats = [
  "post", "carousel", "story", "poster", "brochure", "flyer", "thumbnail", "video",
  "linkedin-banner", "pinterest-pin", "facebook-cover", "business-card", "festival-greeting", "offer-sale",
] as const;
const shortText = z.string().trim().min(2).max(1000);
const strategySchema = z.object({
  businessUnderstanding: z.object({
    summary: shortText,
    audience: shortText,
    industryFit: shortText,
    assumptions: z.array(shortText).max(8),
    informationGaps: z.array(shortText).max(8),
  }).strict(),
  pillars: z.array(z.object({
    name: z.string().trim().min(2).max(80),
    purpose: shortText,
    sharePercent: z.number().int().min(1).max(100),
    topics: z.array(shortText).min(2).max(8),
    formats: z.array(z.enum(strategyFormats)).min(1).max(8),
  }).strict()).min(3).max(6),
  funnelDistribution: z.array(z.object({
    stage: z.enum(funnelStages),
    sharePercent: z.number().int().min(0).max(100),
    rationale: shortText,
  }).strict()).length(4),
  industryRecommendations: z.array(shortText).min(2).max(8),
  recommendedFormats: z.array(z.object({
    format: z.enum(strategyFormats),
    reason: shortText,
  }).strict()).min(2).max(8),
  weeklyPlan: z.array(z.object({
    day: z.enum(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]),
    platform: z.string().trim().min(2).max(40),
    format: z.enum(strategyFormats),
    objective: shortText,
    pillar: z.string().trim().min(2).max(80),
    topic: shortText,
    creativeBrief: shortText,
  }).strict()).min(1).max(14),
  monthlyPlan: z.array(z.object({
    week: z.number().int().min(1).max(5),
    focus: shortText,
    objective: shortText,
    topics: z.array(shortText).min(2).max(8),
  }).strict()).length(4),
  captionDirection: z.object({
    voice: shortText,
    writingPrinciples: z.array(shortText).min(3).max(8),
    captionStructure: shortText,
    callToActionGuidance: shortText,
    creativeDirection: shortText,
  }).strict(),
  campaignOpportunities: z.array(z.object({
    name: z.string().trim().min(2).max(100),
    objective: shortText,
    concept: shortText,
  }).strict()).min(1).max(6),
  seasonalOpportunities: z.array(z.object({
    name: z.string().trim().min(2).max(100),
    date: z.string().date(),
    reason: shortText,
  }).strict()).max(8),
  restrictedCategories: z.array(shortText).max(12),
  marketingObjectives: z.array(z.object({
    objective: shortText,
    kpis: z.array(shortText).min(1).max(5),
    measurementNote: shortText,
  }).strict()).min(2).max(8),
}).strict();

export type ContentStrategy = z.infer<typeof strategySchema>;

export type StrategyGenerationInput = {
  brand: {
    name: string;
    timezone: string;
    industry: string | null;
    subIndustry: string | null;
    businessModel: string | null;
    description: string | null;
    products: string | null;
    audience: string | null;
    offers: string | null;
    tone: string | null;
    brandVoiceRules: string[];
    bannedWords: string[];
    city: string | null;
    country: string | null;
    languages: string[];
    goals: string[];
    preferredPlatforms: string[];
    colors: string[];
    fonts: string[];
  };
  cadencePerWeek: number;
  recentContent: Array<{ title: string | null; format: string | null; createdAt: string }>;
  previousStrategyPosts: Array<{
    version: number;
    topic: string;
    format: string;
    pillar: string;
    creativeBrief: string;
  }>;
  performance: {
    available: boolean;
    snapshots: Array<{ capturedAt: string; metrics: Record<string, unknown> }>;
  };
  competitorEvidence: Array<{
    name: string;
    observedAt: string;
    summary: string;
    opportunities: string[];
    observedFormats: string[];
    contentPatterns: string[];
    contentGaps: string[];
    lessons: string[];
    observedPerformance: Array<{
      platform: string;
      format: string;
      samplePosts: number;
      views: number | null;
      viewsSamplePosts: number;
      likes: number | null;
      likesSamplePosts: number;
    }>;
  }>;
  seasonalMoments: Array<{ name: string; date: string; region: string[]; source: string }>;
};

export function buildStrategyPromptExample(input: StrategyGenerationInput) {
  const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
  const examplePillars = ["Pillar one", "Pillar two", "Pillar three"];
  const selectedPlatforms = input.brand.preferredPlatforms.map((platform) => platform.toLowerCase());
  const exampleFormats = strategyFormats.filter((format) =>
    (format !== "linkedin-banner" || selectedPlatforms.some((platform) => platform.includes("linkedin"))) &&
    (format !== "pinterest-pin" || selectedPlatforms.some((platform) => platform.includes("pinterest"))) &&
    (format !== "facebook-cover" || selectedPlatforms.some((platform) => platform.includes("facebook"))),
  );
  const weeklyPlanExample = Array.from({ length: input.cadencePerWeek }, (_, index) => {
    const format = exampleFormats[index % exampleFormats.length] ?? "post";
    const platformMatch = format === "linkedin-banner"
      ? "linkedin"
      : format === "pinterest-pin"
        ? "pinterest"
        : format === "facebook-cover"
          ? "facebook"
          : null;
    const platform = platformMatch
      ? input.brand.preferredPlatforms.find((value) => value.toLowerCase().includes(platformMatch))
      : undefined;
    return {
      day: weekdays[index % weekdays.length],
      platform: platform ?? input.brand.preferredPlatforms[index % input.brand.preferredPlatforms.length] ?? "Instagram",
      format,
      objective: `Example objective ${index + 1}`,
      pillar: examplePillars[index % examplePillars.length],
      topic: `Example topic ${index + 1}`,
      creativeBrief: `Example creative treatment ${index + 1}`,
    };
  });
  return {
    businessUnderstanding: {
      summary: "Example brand summary",
      audience: "Example audience",
      industryFit: "Example industry fit",
      assumptions: [],
      informationGaps: [],
    },
    pillars: examplePillars.map((name, index) => ({
      name,
      purpose: `Example purpose for ${name}`,
      sharePercent: index === 0 ? 34 : 33,
      topics: [`Example ${name} topic one`, `Example ${name} topic two`],
      formats: ["post"],
    })),
    funnelDistribution: [
      { stage: "Awareness", sharePercent: 40, rationale: "Example awareness rationale" },
      { stage: "Consideration", sharePercent: 30, rationale: "Example consideration rationale" },
      { stage: "Conversion", sharePercent: 20, rationale: "Example conversion rationale" },
      { stage: "Retention", sharePercent: 10, rationale: "Example retention rationale" },
    ],
    industryRecommendations: ["Example recommendation one", "Example recommendation two"],
    recommendedFormats: [
      { format: "post", reason: "Example reason for a post" },
      { format: "carousel", reason: "Example reason for a carousel" },
    ],
    weeklyPlan: weeklyPlanExample,
    monthlyPlan: [1, 2, 3, 4].map((week) => ({
      week,
      focus: `Example week ${week} focus`,
      objective: `Example week ${week} objective`,
      topics: [`Example week ${week} topic one`, `Example week ${week} topic two`],
    })),
    captionDirection: {
      voice: "Example brand voice",
      writingPrinciples: ["Principle one", "Principle two", "Principle three"],
      captionStructure: "Example caption structure",
      callToActionGuidance: "Example call to action guidance",
      creativeDirection: "Example creative direction",
    },
    campaignOpportunities: [{
      name: "Example campaign",
      objective: "Example campaign objective",
      concept: "Example campaign concept",
    }],
    seasonalOpportunities: [],
    restrictedCategories: [],
    marketingObjectives: [
      { objective: "Example objective one", kpis: ["Example KPI one"], measurementNote: "Example measurement note" },
      { objective: "Example objective two", kpis: ["Example KPI two"], measurementNote: "Example measurement note" },
    ],
  };
}

function promptFor(input: StrategyGenerationInput, correction?: string) {
  const schemaExample = buildStrategyPromptExample(input);
  return `Build an evidence-conscious, industry-specific social media content strategy.

BRAND INPUT (the only source of customer facts):
${JSON.stringify(input)}

Return ONLY JSON with exactly the same field names, value types, and nested object structure as this valid example. Replace every example value with brand-specific content. Do not turn objects into strings or add fields:
${JSON.stringify(schemaExample, null, 2)}

Rules:
- The supported format values are exactly: ${strategyFormats.join(", ")}. Use only these exact lowercase values in every format field; never use alternatives such as "image", "reel", or "static post".
- Use platform-specific formats only for their matching selected platform: linkedin-banner for LinkedIn, pinterest-pin for Pinterest, and facebook-cover for Facebook.
- Keep all object arrays as objects: campaignOpportunities, recommendedFormats, funnelDistribution, and marketingObjectives must contain objects, not strings.
- Include at least three pillars; at least two industryRecommendations; at least two distinct recommendedFormats; at least three captionDirection.writingPrinciples; at least one campaignOpportunities object; and at least two marketingObjectives objects, each with at least one KPI.
- Adapt to this brand's actual industry, products/services, audience, location, voice, goals, platforms, recent content, and available performance data. Do not output a generic one-size-fits-all plan.
- Allocate every content pillar a sharePercent and make all pillar shares sum to exactly 100. Make funnel shares sum to exactly 100 and include each of the four funnel stages exactly once.
- Return exactly ${input.cadencePerWeek} weeklyPlan entries, one per recommended post that week. Use only these platforms: ${input.brand.preferredPlatforms.join(", ")}. Choose weekdays that provide a sustainable cadence.
- Return exactly four monthlyPlan entries, weeks 1 through 4. Use themes and topics consistent with the pillars and weekly cadence.
- Every weekly plan pillar must exactly match a returned pillar name. Use practical formats from the supported formats list and describe specific creative direction.
- Make the weekly plan varied: use at least ${Math.min(input.cadencePerWeek, 3)} distinct formats, at least two pillars when cadence permits, and a distinct topic and creative treatment for every slot. Do not repeat the last strategy version's format sequence or topics.
- Balance static, sequential, and motion/story treatments where they fit the selected platforms and brand. Do not force an unsuitable format just to meet variety.
- Use recentContent and previousStrategyPosts to avoid repeating recent topics, formats, and creative approaches. Bring forward a proven brand pillar only with a fresh angle.
- Use competitor observations and observedPerformance as evidence about formats, sample sizes, and public views/likes. Use these as directional evidence for original experiments; never copy competitor wording, creative, or claims, and do not infer that a format caused its engagement.
- Seasonal opportunities must be selected only from the supplied seasonalMoments, with the exact supplied name/date. Return [] when none are relevant.
- Do not invent facts, demographics, market size, search trends, performance metrics, results, customer stories, prices, offers, or guarantees. Treat unsupported conclusions as assumptions and state data gaps. If performance.available is false, say performance history is unavailable and recommend baseline measurement; do not claim optimization or improvement.
- Never recommend a medical outcome or regulated claim without supplied evidence. Include relevant restricted categories and honor banned words and brand voice rules.
- Use supplied business goals to define objectives and observable KPIs. Do not fabricate numeric targets.
- Provide useful, concise, specific recommendations; avoid generic filler.
${correction ? `\nThe previous response failed validation: ${correction}\nReturn a corrected complete JSON object only.` : ""}
`;
}

export function validateContentStrategy(
  value: unknown,
  input: StrategyGenerationInput,
  options: { enforceFreshness?: boolean } = {},
) {
  const strategy = strategySchema.parse(value);
  const pillarTotal = strategy.pillars.reduce((sum, pillar) => sum + pillar.sharePercent, 0);
  if (pillarTotal !== 100) throw new Error("Content pillar shares must add up to exactly 100 percent.");
  if (strategy.funnelDistribution.reduce((sum, item) => sum + item.sharePercent, 0) !== 100) {
    throw new Error("Funnel distribution must add up to exactly 100 percent.");
  }
  if (new Set(strategy.funnelDistribution.map((item) => item.stage)).size !== funnelStages.length ||
    funnelStages.some((stage) => !strategy.funnelDistribution.some((item) => item.stage === stage))) {
    throw new Error("Funnel distribution must include Awareness, Consideration, Conversion, and Retention once each.");
  }
  if (strategy.weeklyPlan.length !== input.cadencePerWeek) {
    throw new Error(`The weekly plan must contain exactly ${input.cadencePerWeek} entries.`);
  }
  const distinctFormats = new Set(strategy.weeklyPlan.map((item) => item.format));
  if (distinctFormats.size < Math.min(input.cadencePerWeek, 3)) {
    throw new Error(`The weekly plan must use at least ${Math.min(input.cadencePerWeek, 3)} distinct formats.`);
  }
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const topics = strategy.weeklyPlan.map((item) => normalize(item.topic));
  if (new Set(topics).size !== topics.length) {
    throw new Error("Every weekly plan item must have a distinct topic.");
  }
  const recommendedFormats = strategy.recommendedFormats.map((item) => item.format);
  if (new Set(recommendedFormats).size !== recommendedFormats.length) {
    throw new Error("Recommended formats must be distinct.");
  }
  if (input.cadencePerWeek > 1 && new Set(strategy.weeklyPlan.map((item) => item.pillar)).size < 2) {
    throw new Error("The weekly plan must rotate between at least two content pillars.");
  }
  if (options.enforceFreshness !== false) {
    const previousVersion = input.previousStrategyPosts[0]?.version;
    const previousPosts = input.previousStrategyPosts.filter((item) => item.version === previousVersion);
    const previousTopics = new Set(previousPosts.map((item) => normalize(item.topic)));
    if (strategy.weeklyPlan.some((item) => previousTopics.has(normalize(item.topic)))) {
      throw new Error("Weekly plan topics must not repeat the latest strategy version.");
    }
    if (previousPosts.length >= input.cadencePerWeek && strategy.weeklyPlan.every((item, index) => item.format === previousPosts[index]?.format)) {
      throw new Error("The new weekly plan must change its format sequence from the latest strategy version.");
    }
  }
  const platforms = new Set(input.brand.preferredPlatforms.map((platform) => platform.toLowerCase()));
  if (strategy.weeklyPlan.some((item) => !platforms.has(item.platform.toLowerCase()))) {
    throw new Error("The weekly plan may use only the brand's selected platforms.");
  }
  const pillarNames = new Set(strategy.pillars.map((pillar) => pillar.name));
  if (strategy.weeklyPlan.some((item) => !pillarNames.has(item.pillar))) {
    throw new Error("Every weekly plan item must reference a recommended content pillar.");
  }
  if (strategy.monthlyPlan.some((item, index) => item.week !== index + 1)) {
    throw new Error("The monthly plan must cover weeks 1 through 4 in order.");
  }
  const allowedMoments = new Map(input.seasonalMoments.map((moment) => [moment.name, moment.date]));
  if (strategy.seasonalOpportunities.some((moment) => allowedMoments.get(moment.name) !== moment.date)) {
    throw new Error("Seasonal opportunities must match the supplied calendar.");
  }
  return strategy;
}

function parseStrategy(text: string, input: StrategyGenerationInput) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return validateContentStrategy(JSON.parse(cleaned) as unknown, input);
}

function describeValidationError(error: unknown) {
  if (error instanceof z.ZodError) {
    return error.issues.slice(0, 20).map((issue) => {
      const path = issue.path.length ? issue.path.join(".") : "response";
      return `${path}: ${issue.message}`;
    }).join("; ");
  }
  return error instanceof Error ? error.message : "The response did not match the strategy schema.";
}

async function generateWithCloudflare(prompt: string) {
  if (!cloudflareAiConfigured) throw new Error("Cloudflare Workers AI is not configured.");
  return cloudflareChatCompletion({
    accountId: env.CLOUDFLARE_ACCOUNT_ID!,
    apiToken: env.CLOUDFLARE_API_TOKEN!,
    model: env.CLOUDFLARE_TEXT_MODEL,
    messages: [
      { role: "system", content: "You are a careful social media strategist. Return the requested JSON and distinguish evidence from assumptions." },
      { role: "user", content: prompt },
    ],
    responseFormat: { type: "json_object" },
    temperature: 0.5,
    maxTokens: 8192,
    timeoutMs: 30_000,
  });
}

async function generateWithCompatible(provider: "groq" | "openai", key: string, model: string, prompt: string) {
  const endpoint = provider === "groq"
    ? "https://api.groq.com/openai/v1/chat/completions"
    : "https://api.openai.com/v1/chat/completions";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: "You are a careful social media strategist. Return the requested JSON and distinguish evidence from assumptions." },
        { role: "user", content: prompt },
      ],
      response_format: { type: "json_object" },
      temperature: 0.5,
      max_tokens: 8192,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${provider} returned HTTP ${response.status}.`);
  const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = payload.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error(`${provider} returned an empty strategy.`);
  return content;
}

export async function generateContentStrategy(input: StrategyGenerationInput) {
  const providers: Array<{ name: string; model: string | null; generate: (prompt: string) => Promise<string> }> = [];
  if (cloudflareAiConfigured) providers.push({
    name: "cloudflare",
    model: env.CLOUDFLARE_TEXT_MODEL,
    generate: generateWithCloudflare,
  });
  if (env.GROQ_API_KEY) providers.push({
    name: "groq",
    model: env.GROQ_MODEL,
    generate: (prompt) => generateWithCompatible("groq", env.GROQ_API_KEY!, env.GROQ_MODEL, prompt),
  });
  if (env.OPENAI_API_KEY) providers.push({
    name: "openai",
    model: env.OPENAI_MODEL,
    generate: (prompt) => generateWithCompatible("openai", env.OPENAI_API_KEY!, env.OPENAI_MODEL, prompt),
  });
  if (!providers.length) {
    throw new Error("No text AI provider is configured. Add Cloudflare, Groq, or OpenAI credentials to the API environment.");
  }

  const failures: string[] = [];
  for (const provider of providers) {
    let correction: string | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: string;
      try {
        response = await provider.generate(promptFor(input, correction));
      } catch (error) {
        failures.push(`${provider.name}: ${describeValidationError(error)}`);
        break;
      }
      try {
        const strategy = parseStrategy(response, input);
        return { strategy, provider: provider.name, model: provider.model };
      } catch (error) {
        correction = describeValidationError(error);
        failures.push(`${provider.name}: ${correction}`);
      }
    }
  }
  console.error("Content strategy generation failed across configured AI providers.", { failures });
  const rateLimited = failures.some((failure) => /\b429\b/.test(failure));
  throw new Error(rateLimited
    ? "An AI provider is rate-limited (HTTP 429). Wait briefly, then try again."
    : "AI providers could not generate a valid strategy. Try again; if the issue continues, check provider configuration.");
}

export { strategySchema as contentStrategySchema };
