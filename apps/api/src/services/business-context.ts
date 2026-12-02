import { prisma } from "../db.js";
import { getIndustryKnowledge } from "./industry-knowledge.js";

export type BusinessContext = {
  brand: {
    name: string;
    industry: string | null;
    subIndustry: string | null;
    businessModel: string | null;
    description: string | null;
    products: string | null;
    audience: string | null;
    offers: string | null;
    tone: string | null;
    brandVoiceRules: unknown;
    bannedWords: unknown;
    languages: unknown;
    goals: unknown;
    preferredPlatforms: unknown;
    city: string | null;
    country: string | null;
    colors: string[];
  };
  brief: string;
  recentPosts: Array<{ title: string | null; caption: string; status: string; createdAt: string }>;
  recentDesigns: Array<{ title: string; status: string; createdAt: string }>;
  analytics: {
    available: boolean;
    summary: string;
    postCount: number;
  };
  knowledge: {
    source: string;
    version: number;
    lastReviewed: string;
    guidance: string[];
    limitation: string;
  };
  strategy?: {
    version: number;
    pillars: Array<{ name: string; purpose: string; sharePercent: number }>;
    funnelDistribution: Array<{ stage: string; sharePercent: number }>;
    weeklyPlan: Array<{ day: string; platform: string; format: string; objective: string; pillar: string; topic: string; creativeBrief: string }>;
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

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export async function getBusinessContext(workspaceId: string, brandId: string, brief = ""): Promise<BusinessContext> {
  const [brand, posts, designs, snapshots, approvedStrategy] = await Promise.all([
    prisma.brand.findFirst({
      where: { id: brandId, workspaceId },
      select: {
        name: true,
        profile: {
          select: {
            industry: true, subIndustry: true, businessModel: true, description: true, products: true, audience: true, offers: true, tone: true,
            brandVoiceRules: true, bannedWords: true,
            languages: true, goals: true, preferredPlatforms: true, city: true, country: true,
          },
        },
        kit: { select: { colors: true } },
      },
    }),
    prisma.post.findMany({
      where: { workspaceId, brandId },
      orderBy: { updatedAt: "desc" },
      take: 12,
      select: { title: true, caption: true, status: true, createdAt: true },
    }),
    prisma.design.findMany({
      where: { workspaceId, brandId },
      orderBy: { updatedAt: "desc" },
      take: 8,
      select: { title: true, status: true, createdAt: true },
    }),
    prisma.analyticsSnapshot.findMany({
      where: { workspaceId, post: { brandId } },
      orderBy: { capturedAt: "desc" },
      take: 30,
      select: { metrics: true },
    }),
    prisma.brandStrategy.findFirst({
      where: { workspaceId, brandId, status: { not: "PAUSED" } },
      select: {
        currentVersion: true,
        versions: {
          where: { status: "APPROVED" },
          orderBy: { version: "desc" },
          take: 1,
          select: { version: true, strategyJson: true },
        },
      },
    }),
  ]);
  if (!brand) throw new Error("The requested brand does not belong to this workspace.");

  const metrics = snapshots.flatMap((snapshot) => {
    const value = snapshot.metrics;
    if (!value || Array.isArray(value) || typeof value !== "object") return [];
    return [value as Record<string, unknown>];
  });
  const metricTotals = new Map<string, number>();
  for (const metric of metrics) {
    for (const [key, value] of Object.entries(metric)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        metricTotals.set(key, (metricTotals.get(key) ?? 0) + value);
      }
    }
  }
  const analyticsSummary = metricTotals.size
    ? [...metricTotals.entries()].map(([key, value]) => `${key}: ${value}`).join(", ")
    : "No usable performance metrics have been recorded.";
  const recentPosts = posts.map((post) => ({
    ...post,
    createdAt: post.createdAt.toISOString(),
  }));
  const recentDesigns = designs.map((design) => ({
    ...design,
    createdAt: design.createdAt.toISOString(),
  }));
  const profile = brand.profile;
  const brandColors = strings(brand.kit?.colors);
  const industryKnowledge = getIndustryKnowledge(profile?.industry ?? null, profile?.description ?? null);
  const strategyJson = approvedStrategy?.versions[0]?.strategyJson;
  const strategyRecord = strategyJson && !Array.isArray(strategyJson) && typeof strategyJson === "object"
    ? strategyJson as Record<string, unknown>
    : null;
  const strategyPillars = strategyRecord && Array.isArray(strategyRecord.pillars)
    ? strategyRecord.pillars.flatMap((item) => {
      if (!item || Array.isArray(item) || typeof item !== "object") return [];
      const pillar = item as Record<string, unknown>;
      return typeof pillar.name === "string" && typeof pillar.purpose === "string" && typeof pillar.sharePercent === "number"
        ? [{ name: pillar.name, purpose: pillar.purpose, sharePercent: pillar.sharePercent }]
        : [];
    })
    : [];
  const rawCaptionDirection = strategyRecord?.captionDirection;
  const captionDirection = rawCaptionDirection && !Array.isArray(rawCaptionDirection) && typeof rawCaptionDirection === "object"
    ? rawCaptionDirection as Record<string, unknown>
    : null;
  const strategyFunnel = strategyRecord && Array.isArray(strategyRecord.funnelDistribution)
    ? strategyRecord.funnelDistribution.flatMap((item) => {
      if (!item || Array.isArray(item) || typeof item !== "object") return [];
      const stage = item as Record<string, unknown>;
      return typeof stage.stage === "string" && typeof stage.sharePercent === "number"
        ? [{ stage: stage.stage, sharePercent: stage.sharePercent }]
        : [];
    })
    : [];
  const strategyWeeklyPlan = strategyRecord && Array.isArray(strategyRecord.weeklyPlan)
    ? strategyRecord.weeklyPlan.flatMap((item) => {
      if (!item || Array.isArray(item) || typeof item !== "object") return [];
      const slot = item as Record<string, unknown>;
      const fields = ["day", "platform", "format", "objective", "pillar", "topic", "creativeBrief"] as const;
      return fields.every((field) => typeof slot[field] === "string")
        ? [{
          day: slot.day as string,
          platform: slot.platform as string,
          format: slot.format as string,
          objective: slot.objective as string,
          pillar: slot.pillar as string,
          topic: slot.topic as string,
          creativeBrief: slot.creativeBrief as string,
        }]
        : [];
    }).slice(0, 14)
    : [];
  const strategyRestricted = strings(strategyRecord?.restrictedCategories);
  const strategy = approvedStrategy?.versions[0] && captionDirection &&
      typeof captionDirection.voice === "string" &&
      typeof captionDirection.captionStructure === "string" &&
      typeof captionDirection.callToActionGuidance === "string" &&
      typeof captionDirection.creativeDirection === "string"
    ? {
      version: approvedStrategy.versions[0].version,
      pillars: strategyPillars,
      funnelDistribution: strategyFunnel,
      weeklyPlan: strategyWeeklyPlan,
      captionDirection: {
        voice: captionDirection.voice,
        writingPrinciples: strings(captionDirection.writingPrinciples),
        captionStructure: captionDirection.captionStructure,
        callToActionGuidance: captionDirection.callToActionGuidance,
        creativeDirection: captionDirection.creativeDirection,
      },
      restrictedCategories: strategyRestricted,
    }
    : null;
  return {
    brand: {
      name: brand.name,
      industry: profile?.industry ?? null,
      subIndustry: profile?.subIndustry ?? null,
      businessModel: profile?.businessModel ?? null,
      description: profile?.description ?? null,
      products: profile?.products ?? null,
      audience: profile?.audience ?? null,
      offers: profile?.offers ?? null,
      tone: profile?.tone ?? null,
      brandVoiceRules: profile?.brandVoiceRules ?? [],
      bannedWords: profile?.bannedWords ?? [],
      languages: profile?.languages ?? [],
      goals: profile?.goals ?? [],
      preferredPlatforms: profile?.preferredPlatforms ?? [],
      city: profile?.city ?? null,
      country: profile?.country ?? null,
      colors: brandColors,
    },
    brief,
    recentPosts,
    recentDesigns,
    analytics: {
      available: metricTotals.size > 0,
      summary: analyticsSummary,
      postCount: snapshots.length,
    },
    knowledge: {
      source: industryKnowledge.source,
      version: industryKnowledge.version,
      lastReviewed: industryKnowledge.lastReviewed,
      guidance: [
        ...industryKnowledge.guidance,
        "Do not recommend promotions, discounts, prices, or incentives. Mention one only when the user explicitly asks for it in the current brief; never invent its terms.",
        "Use prior posts and designs as style and repetition context, not as verified performance evidence.",
        "Prefer clear, audience-relevant ideas with a practical call to action.",
        "Treat analytics as unavailable unless real numeric metrics are present.",
      ],
      limitation: profile?.industry
        ? `Context includes a small locally curated ${profile.industry} prompt cache and this workspace's history; it is not current external industry research. ${industryKnowledge.limitation}`
        : `Industry information is not set on the brand profile; advice is based on the brief, local general guidance, and available workspace content. ${industryKnowledge.limitation}`,
    },
    strategy,
  };
}

export function summarizeBusinessContext(context: BusinessContext) {
  return JSON.stringify(context);
}
