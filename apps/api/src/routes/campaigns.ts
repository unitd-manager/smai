import { Router } from "express";
import { Prisma } from "@prisma/client";
import { getLegacyDesignDocument } from "@united-technologies/shared/design-document";
import { z } from "zod";
import { prisma } from "../db.js";
import type { PrismaClient as TenantPrismaClient } from "../generated/tenant/index.js";
import { requireAuth, requireCompleteBrandProfile, requireWritableWorkspace, requireWorkspace } from "../middleware/auth.js";
import { campaignObjectives, campaignStrategySchema, generateCampaignStrategy } from "../services/campaign-strategy.js";
import { summarizeCompetitorPostPerformance } from "../services/competitor-post-performance.js";

const router = Router();
const campaignInputSchema = z.object({
  name: z.string().trim().max(120).default(""),
  description: z.string().trim().max(1000).default(""),
  campaignType: z.string().trim().max(80).default(""),
  timezone: z.string().trim().min(1).max(100).default("UTC"),
  objective: z.enum(campaignObjectives),
  goal: z.string().trim().min(8).max(1000),
  audience: z.string().trim().max(1000).default(""),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  durationDays: z.number().int().min(7).max(30),
  platforms: z.array(z.string().trim().min(2).max(40)).min(1).max(12).refine((items) => new Set(items).size === items.length, "Select each platform only once."),
  formats: z.array(z.string().trim().min(2).max(40)).min(1).max(14).refine((items) => new Set(items).size === items.length, "Select each content format only once."),
  primaryKpi: z.object({
    metric: z.string().trim().min(2).max(80),
    target: z.string().trim().min(1).max(120),
  }).strict(),
  budget: z.string().trim().max(80).default(""),
  dailyBudget: z.string().trim().max(80).default(""),
  spendingTarget: z.string().trim().max(80).default(""),
  audienceDemographics: z.string().trim().max(500).default(""),
  targetLocation: z.string().trim().max(500).default(""),
  audienceInterests: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  customerSegment: z.string().trim().max(200).default(""),
  targetLanguage: z.string().trim().max(100).default(""),
}).strict();
const campaignItemSchema = z.object({
  contentId: z.string().trim().min(1),
  scheduledAt: z.string().datetime(),
  format: z.string().trim().min(1).max(40),
  platforms: z.array(z.string().trim().min(2).max(40)).min(1).max(12),
}).strict();
const updateCampaignSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(1000).optional(),
  campaignType: z.string().trim().max(80).optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  lifecycle: z.enum(["DRAFT", "PLANNING", "ACTIVE", "PRODUCTION", "REVIEW", "APPROVED", "SCHEDULED", "LIVE", "COMPLETED", "PAUSED", "ARCHIVED"]).optional(),
  items: z.array(campaignItemSchema).max(60).optional(),
  strategy: campaignStrategySchema.optional(),
  taskUpdates: z.array(z.object({
    index: z.number().int().min(0).max(11),
    status: z.enum(["NOT_STARTED", "IN_PROGRESS", "DONE", "BLOCKED"]),
    assignee: z.string().trim().max(120).optional(),
  }).strict()).max(12).optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

function isJsonObject(value: Prisma.JsonValue | undefined): value is Prisma.JsonObject {
  return value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function jsonStrings(value: Prisma.JsonValue | null | undefined) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function approvedBrandStrategy(value: Prisma.JsonValue | undefined, version: number | undefined) {
  if (version === undefined || !isJsonObject(value)) return null;
  const pillars = Array.isArray(value.pillars)
    ? value.pillars.flatMap((item) => isRecord(item) &&
      typeof item.name === "string" && typeof item.purpose === "string" && typeof item.sharePercent === "number"
      ? [{ name: item.name, purpose: item.purpose, sharePercent: item.sharePercent }]
      : [])
    : [];
  const funnelDistribution = Array.isArray(value.funnelDistribution)
    ? value.funnelDistribution.flatMap((item) => isRecord(item) &&
      typeof item.stage === "string" && typeof item.sharePercent === "number"
      ? [{ stage: item.stage, sharePercent: item.sharePercent }]
      : [])
    : [];
  const direction = isRecord(value.captionDirection) ? value.captionDirection : null;
  if (!pillars.length || !funnelDistribution.length || !direction ||
    typeof direction.voice !== "string" || typeof direction.creativeDirection !== "string") return null;
  return {
    version,
    pillars,
    funnelDistribution,
    captionDirection: {
      voice: direction.voice,
      writingPrinciples: Array.isArray(direction.writingPrinciples)
        ? direction.writingPrinciples.filter((item): item is string => typeof item === "string")
        : [],
      creativeDirection: direction.creativeDirection,
    },
  };
}

function campaignFromPlan(planJson: Prisma.JsonValue) {
  if (!isJsonObject(planJson) || !isJsonObject(planJson.campaign)) return null;
  return planJson.campaign;
}

function taskRecords(strategy: z.infer<typeof campaignStrategySchema>) {
  return strategy.tasks.map((task) => ({
    ...task,
    status: "NOT_STARTED",
    assignee: "",
    deliverable: task.description,
  }));
}

function readiness(campaign: Prisma.JsonObject | Prisma.InputJsonObject, itemCount: number) {
  const strategyValue: unknown = campaign["strategy"];
  const strategy: Record<string, unknown> = isRecord(strategyValue) ? strategyValue : {};
  const audience = typeof campaign.audience === "string" ? campaign.audience.trim() : "";
  const primaryKpiValue: unknown = campaign["primaryKpi"];
  const primaryKpi: Record<string, unknown> = isRecord(primaryKpiValue) ? primaryKpiValue : {};
  const positioningValue: unknown = strategy["positioning"];
  const positioning: Record<string, unknown> = isRecord(positioningValue) ? positioningValue : {};
  const channels = Array.isArray(campaign.platforms) ? campaign.platforms.length : 0;
  const expectedAssets = typeof campaign.durationDays === "number" ? campaign.durationDays : 1;
  const checks = [
    { key: "objective", label: "Primary objective selected", complete: typeof campaign.objective === "string" && campaign.objective.length > 0, critical: true },
    { key: "kpi", label: "Measurable KPI and target defined", complete: typeof primaryKpi.metric === "string" && typeof primaryKpi.target === "string" && primaryKpi.target.trim().length > 0, critical: true },
    { key: "audience", label: "Audience brief defined", complete: audience.length > 0, critical: true },
    { key: "strategy", label: "Strategy and creative direction generated", complete: typeof positioning.coreMessage === "string" && typeof positioning.primaryCta === "string", critical: true },
    { key: "channels", label: "Distribution channels selected", complete: channels > 0, critical: true },
    { key: "assets", label: `All ${expectedAssets} planned campaign assets generated`, complete: itemCount >= expectedAssets, critical: true },
    { key: "approval", label: "Human review completed", complete: campaign.lifecycle === "APPROVED" || campaign.lifecycle === "SCHEDULED" || campaign.lifecycle === "LIVE" || campaign.lifecycle === "COMPLETED", critical: true },
    { key: "tracking", label: "Tracking and attribution configured", complete: campaign.trackingConfigured === true, critical: false },
  ];
  const completed = checks.filter((check) => check.complete).length;
  return {
    score: Math.round(completed / checks.length * 100),
    ready: checks.every((check) => check.key === "approval" || !check.critical || check.complete),
    checks,
    blockers: checks.filter((check) => check.critical && !check.complete).map((check) => check.label),
  };
}

router.use(requireAuth, requireWorkspace, requireCompleteBrandProfile);

router.get("/summary", async (req, res, next) => {
  try {
    const brandId = req.header("x-brand-id");
    const plans = await prisma.contentPlan.findMany({
      where: { workspaceId: req.workspace!.id, ...(brandId ? { brandId } : {}) },
      orderBy: [{ startsAt: "asc" }, { createdAt: "desc" }],
      select: { id: true, name: true, startsAt: true, endsAt: true, planJson: true, status: true, updatedAt: true },
    });
    const campaigns = plans.flatMap((plan) => {
      const campaign = campaignFromPlan(plan.planJson);
      if (!campaign) return [];
      const items = isJsonObject(plan.planJson) && Array.isArray(plan.planJson.items) ? plan.planJson.items : [];
      return [{ id: plan.id, name: plan.name, startsAt: plan.startsAt, endsAt: plan.endsAt, status: plan.status, updatedAt: plan.updatedAt, campaign, itemCount: items.length }];
    });
    const lifecycle = (campaign: Prisma.JsonObject) => typeof campaign.lifecycle === "string" ? campaign.lifecycle : "PLANNING";
    const category = (item: (typeof campaigns)[number]) => {
      const statuses = new Set([item.status, lifecycle(item.campaign)].map((status) => status.toUpperCase()));
      if (statuses.has("COMPLETED")) return "completed";
      if (statuses.has("SCHEDULED")) return "scheduled";
      if (statuses.has("IN_REVIEW") || statuses.has("REVIEW") || statuses.has("PAUSED")) return "attention";
      if (statuses.has("ACTIVE") || statuses.has("LIVE") || statuses.has("PRODUCTION")) return "active";
      if (statuses.has("DRAFT") || statuses.has("PLANNING")) return "draft";
      return "other";
    };
    const now = Date.now();
    const summary = {
      total: campaigns.length,
      active: campaigns.filter((item) => category(item) === "active").length,
      draft: campaigns.filter((item) => category(item) === "draft").length,
      scheduled: campaigns.filter((item) => category(item) === "scheduled").length,
      completed: campaigns.filter((item) => category(item) === "completed").length,
      attention: campaigns.filter((item) => category(item) === "attention").length,
      upcoming: campaigns
        .filter((item) => item.startsAt.getTime() >= now)
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
        .slice(0, 5)
        .map((item) => ({ id: item.id, name: item.name, startsAt: item.startsAt, endsAt: item.endsAt, status: item.status, updatedAt: item.updatedAt })),
      recent: campaigns
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
        .slice(0, 8)
        .map((item) => ({ id: item.id, name: item.name, status: item.status, lifecycle: lifecycle(item.campaign), itemCount: item.itemCount, updatedAt: item.updatedAt })),
    };
    res.setHeader("Cache-Control", "no-store");
    res.json({ summary });
  } catch (error) {
    next(error);
  }
});

router.get("/", async (req, res, next) => {
  try {
    const brandId = req.header("x-brand-id");
    const plans = await prisma.contentPlan.findMany({
      where: { workspaceId: req.workspace!.id, ...(brandId ? { brandId } : {}) },
      orderBy: [{ startsAt: "desc" }, { createdAt: "desc" }],
      take: 100,
      select: { id: true, brandId: true, name: true, startsAt: true, endsAt: true, planJson: true, status: true, createdAt: true, updatedAt: true },
    });

    const campaigns = plans.flatMap((plan) => {
      const campaign = campaignFromPlan(plan.planJson);
      if (!campaign) return [];
      const items = isJsonObject(plan.planJson) && Array.isArray(plan.planJson.items) ? plan.planJson.items : [];
      const campaignReadiness = readiness(campaign, items.length);
      return [{ ...plan, planJson: plan.planJson, campaign, readiness: campaignReadiness, itemCount: items.length }];
    });
    const campaignIds = campaigns.map((campaign) => campaign.id);
    const contentIdsByCampaign = new Map(campaigns.map((campaign) => {
      const campaignContentIds = Array.isArray(campaign.campaign.contentIds)
        ? campaign.campaign.contentIds.filter((contentId): contentId is string => typeof contentId === "string")
        : [];
      const planContentIds = isJsonObject(campaign.planJson) && Array.isArray(campaign.planJson.items)
        ? campaign.planJson.items.flatMap((item) => isJsonObject(item) && typeof item.contentId === "string" ? [item.contentId] : [])
        : [];
      return [campaign.id, [...new Set([...campaignContentIds, ...planContentIds])]];
    }));
    const previewContentIds = [...new Set([...contentIdsByCampaign.values()].flatMap((contentIds) => contentIds.slice(0, 3)))];
    const tenantPrisma = prisma as unknown as TenantPrismaClient;
    const [postRows, previewDesigns] = await Promise.all([
      campaignIds.length
        ? tenantPrisma.post.findMany({
            where: { workspaceId: req.workspace!.id, campaignId: { in: campaignIds } },
            select: {
              campaignId: true,
              status: true,
              scheduledAt: true,
              targets: { select: { status: true, publishedAt: true } },
              approvals: { select: { status: true } },
            },
          })
        : Promise.resolve([]),
      previewContentIds.length
        ? prisma.design.findMany({
            where: {
              workspaceId: req.workspace!.id,
              OR: previewContentIds.map((contentId) => ({
                designJson: { path: "$.generatedContentId", equals: contentId },
              })),
            },
            orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
            select: { previewUrl: true, designJson: true },
          })
        : Promise.resolve([]),
    ]);
    const postCounts = new Map(campaignIds.map((id) => [id, { published: 0, scheduled: 0, awaitingApproval: 0 }]));
    for (const post of postRows) {
      if (!post.campaignId) continue;
      const counts = postCounts.get(post.campaignId);
      if (!counts) continue;
      const published = post.status === "PUBLISHED" || post.targets.some((target) => target.status === "PUBLISHED" || target.publishedAt !== null);
      if (published) counts.published += 1;
      else if (post.approvals.some((approval) => approval.status === "PENDING")) counts.awaitingApproval += 1;
      else if (post.status === "SCHEDULED" && post.scheduledAt) counts.scheduled += 1;
    }
    const previewByContentId = new Map<string, string>();
    for (const design of previewDesigns) {
      if (!design.previewUrl || !isJsonObject(design.designJson) || typeof design.designJson.generatedContentId !== "string") continue;
      if (!previewByContentId.has(design.designJson.generatedContentId)) {
        previewByContentId.set(design.designJson.generatedContentId, design.previewUrl);
      }
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({
      campaigns: campaigns.map((campaign) => ({
        ...campaign,
        coverPreviewUrl: contentIdsByCampaign.get(campaign.id)?.map((contentId) => previewByContentId.get(contentId)).find((previewUrl) => Boolean(previewUrl)) ?? null,
        postCounts: postCounts.get(campaign.id) ?? { published: 0, scheduled: 0, awaitingApproval: 0 },
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/", requireWritableWorkspace, async (req, res, next) => {
  try {
    const input = campaignInputSchema.parse(req.body);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt <= startsAt) {
      res.status(400).json({ error: "The campaign end date must be after its start date." });
      return;
    }

    const brandId = req.header("x-brand-id");
    const brand = await prisma.brand.findFirst({
      where: { workspaceId: req.workspace!.id, ...(brandId ? { id: brandId } : {}) },
      select: {
        id: true,
        name: true,
        profile: { select: { industry: true, subIndustry: true, businessModel: true, description: true, products: true, audience: true, offers: true, tone: true, brandVoiceRules: true, bannedWords: true } },
        kit: { select: { colors: true } },
        brandStrategy: {
          select: {
            status: true,
            versions: {
              where: { status: "APPROVED" },
              orderBy: { version: "desc" },
              take: 1,
              select: { version: true, strategyJson: true },
            },
          },
        },
      },
    });
    if (!brand) {
      res.status(404).json({ error: "No brand profile exists in this workspace." });
      return;
    }
    const audience = input.audience || brand.profile?.audience?.trim() || "";
    const productDetails = [brand.profile?.products, brand.profile?.description].filter((value): value is string => Boolean(value?.trim())).join("\n");
    const missingInformation = [
      ...(!audience ? ["Describe the intended customers and their main needs."] : []),
      ...(!productDetails ? ["Add the product or service details this campaign should promote."] : []),
    ];
    if (missingInformation.length) {
      res.status(422).json({
        error: `Add the missing campaign context before generating a strategy: ${missingInformation.join(" ")}`,
        missingInformation,
      });
      return;
    }

    const [existingDrafts, availableAssets, analyticsSnapshots, connectedAccounts, existingPlans, marketingBrainInsights, competitors] = await Promise.all([
      prisma.generatedContent.findMany({
        where: { workspaceId: req.workspace!.id, brandId: brand.id },
        orderBy: { createdAt: "desc" },
        take: 12,
        select: { contentJson: true, createdAt: true },
      }),
      prisma.mediaAsset.findMany({
        where: { workspaceId: req.workspace!.id, OR: [{ brandId: brand.id }, { brandId: null }] },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: { fileName: true, mimeType: true },
      }),
      prisma.analyticsSnapshot.findMany({
        where: { workspaceId: req.workspace!.id, post: { brandId: brand.id } },
        orderBy: { capturedAt: "desc" },
        take: 100,
        select: {
          postId: true,
          accountId: true,
          capturedAt: true,
          metrics: true,
          post: { select: { targets: { select: { platform: true, socialAccountId: true } } } },
        },
      }),
      prisma.socialAccount.findMany({
        where: { workspaceId: req.workspace!.id, status: "CONNECTED", provider: { in: ["instagram", "facebook"] } },
        select: { provider: true, displayName: true },
      }),
      prisma.contentPlan.findMany({
        where: { workspaceId: req.workspace!.id, brandId: brand.id },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: { name: true, status: true, planJson: true },
      }),
      prisma.marketingRecommendation.findMany({
        where: { workspaceId: req.workspace!.id, brandId: brand.id, status: { in: ["ACTIVE", "ACCEPTED"] } },
        orderBy: { updatedAt: "desc" },
        take: 8,
        select: { title: true, explanation: true },
      }),
      prisma.competitor.findMany({
        where: { workspaceId: req.workspace!.id, brandId: brand.id },
        orderBy: { updatedAt: "desc" },
        take: 8,
        select: {
          name: true,
          snapshots: {
            orderBy: { observedAt: "desc" },
            take: 8,
            select: { analysisJson: true, observations: true },
          },
        },
      }),
    ]);
    const metricAliases: Record<string, string[]> = {
      views: ["views", "Views"],
      reach: ["reach", "Reach"],
      impressions: ["impressions", "Impressions"],
      likes: ["likes", "Likes"],
      comments: ["comments", "Comments"],
      shares: ["shares", "Shares"],
      saves: ["saves", "saved", "Saved"],
    };
    const performanceByPlatform = new Map<string, {
      samplePosts: number;
      totals: Record<string, number>;
      counts: Record<string, number>;
    }>();
    const seenAnalyticsPosts = new Set<string>();
    for (const snapshot of analyticsSnapshots) {
      if (!snapshot.postId || seenAnalyticsPosts.has(snapshot.postId)) continue;
      seenAnalyticsPosts.add(snapshot.postId);
      const metrics = snapshot.metrics;
      if (!isJsonObject(metrics)) continue;
      const available = Object.fromEntries(Object.entries(metricAliases).flatMap(([metric, aliases]) => {
        const value = aliases
          .map((alias) => metrics[alias])
          .find((candidate): candidate is number => typeof candidate === "number" && Number.isFinite(candidate));
        return value === undefined ? [] : [[metric, value]];
      }));
      const matchedTargets = snapshot.accountId
        ? snapshot.post?.targets.filter((target) => target.socialAccountId === snapshot.accountId) ?? []
        : snapshot.post?.targets ?? [];
      for (const platform of new Set(matchedTargets.map((target) => target.platform))) {
        const current = performanceByPlatform.get(platform) ?? { samplePosts: 0, totals: {}, counts: {} };
        current.samplePosts += 1;
        for (const [metric, value] of Object.entries(available)) {
          current.totals[metric] = (current.totals[metric] ?? 0) + value;
          current.counts[metric] = (current.counts[metric] ?? 0) + 1;
        }
        performanceByPlatform.set(platform, current);
      }
    }
    const ownPerformanceByPlatform = [...performanceByPlatform.entries()].map(([platform, data]) => ({
      platform,
      samplePosts: data.samplePosts,
      averages: Object.fromEntries(Object.entries(data.counts).map(([metric, count]) => [
        metric,
        Math.round(data.totals[metric]! / count),
      ])),
    }));
    const competitorInsights = competitors.flatMap((competitor) => {
      const analysis = competitor.snapshots
        .map((snapshot) => snapshot.analysisJson)
        .find((value) => isJsonObject(value) && typeof value.summary === "string");
      const opportunitiesValue: unknown = isJsonObject(analysis) ? analysis.opportunities : null;
      const opportunities = Array.isArray(opportunitiesValue)
        ? opportunitiesValue.flatMap((value) => isJsonObject(value) && typeof value.title === "string" ? [value.title] : []).slice(0, 5)
        : [];
      const observedPosts = competitor.snapshots.flatMap((snapshot) =>
        isJsonObject(snapshot.observations) && Array.isArray(snapshot.observations.posts)
          ? snapshot.observations.posts
          : []
      );
      const observedPerformance = summarizeCompetitorPostPerformance({ posts: observedPosts });
      if ((!isJsonObject(analysis) || typeof analysis.summary !== "string") && !observedPerformance.length) return [];
      return [{
        competitorName: competitor.name,
        summary: isJsonObject(analysis) && typeof analysis.summary === "string"
          ? analysis.summary
          : "Captured public post metrics are available; no written strategy analysis is saved.",
        opportunities,
        observedPerformance,
      }];
    });

    const histories = existingPlans.flatMap((plan) => {
      const campaign = campaignFromPlan(plan.planJson);
      if (!campaign) return [];
      return [{
        name: plan.name,
        objective: typeof campaign.objective === "string" ? campaign.objective : "Unknown",
        status: plan.status,
      }];
    });
    const strategyRequest = {
      name: input.name || input.goal.slice(0, 120),
      objective: input.objective,
      goal: input.goal,
      audience,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      durationDays: input.durationDays,
      platforms: input.platforms,
      formats: input.formats,
      primaryKpi: input.primaryKpi,
      budget: input.budget,
      brand: {
        name: brand.name,
        industry: brand.profile?.industry ?? null,
        subIndustry: brand.profile?.subIndustry ?? null,
        businessModel: brand.profile?.businessModel ?? null,
        description: brand.profile?.description ?? null,
        products: brand.profile?.products ?? null,
        audience: brand.profile?.audience ?? null,
        offers: brand.profile?.offers ?? null,
        tone: brand.profile?.tone ?? null,
        voiceRules: jsonStrings(brand.profile?.brandVoiceRules),
        bannedWords: jsonStrings(brand.profile?.bannedWords),
        colors: Array.isArray(brand.kit?.colors) ? brand.kit.colors.filter((color): color is string => typeof color === "string") : [],
      },
      contentAudit: {
        existingDrafts: existingDrafts.map((draft) => {
          const json = isJsonObject(draft.contentJson) ? draft.contentJson : {};
          return {
            title: typeof json.title === "string" ? json.title : "Untitled draft",
            format: typeof json.format === "string" ? json.format : "unknown",
            createdAt: draft.createdAt.toISOString(),
          };
        }),
        availableAssets,
        analyticsAvailable: analyticsSnapshots.length > 0,
        performanceByPlatform: ownPerformanceByPlatform,
      },
      marketingBrainInsights,
      competitorInsights,
      history: histories,
      brandStrategy: brand.brandStrategy && brand.brandStrategy.status !== "PAUSED"
        ? approvedBrandStrategy(brand.brandStrategy.versions[0]?.strategyJson, brand.brandStrategy.versions[0]?.version)
        : null,
    } as const;
    let strategy: Awaited<ReturnType<typeof generateCampaignStrategy>>;
    try {
      strategy = await generateCampaignStrategy(strategyRequest);
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : "Campaign strategy generation failed." });
      return;
    }
    if (strategy.strategy.contentSequence.length !== input.durationDays ||
      strategy.strategy.contentSequence.some((item, index) => item.day !== index + 1)) {
      res.status(502).json({
        error: "The AI strategy did not return one correctly numbered content recommendation for every campaign day. Try generating the strategy again.",
      });
      return;
    }
    if (strategy.strategy.channelStrategy.some((channel) => !input.platforms.includes(channel.platform)) ||
      input.platforms.some((platform) => !strategy.strategy.channelStrategy.some((channel) => channel.platform === platform))) {
      res.status(502).json({ error: "The AI strategy returned a channel recommendation that does not match your selected platforms. Try again." });
      return;
    }

    const campaign = {
      version: 1,
      description: input.description,
      campaignType: input.campaignType,
      timezone: input.timezone,
      objective: input.objective,
      primaryKpi: input.primaryKpi,
      audience,
      audienceDemographics: input.audienceDemographics,
      targetLocation: input.targetLocation,
      audienceInterests: input.audienceInterests,
      customerSegment: input.customerSegment,
      targetLanguage: input.targetLanguage,
      platforms: input.platforms,
      formats: input.formats,
      budget: input.budget,
      dailyBudget: input.dailyBudget,
      spendingTarget: input.spendingTarget,
      durationDays: input.durationDays,
      lifecycle: "PLANNING",
      provider: strategy.provider,
      generatedAt: new Date().toISOString(),
      strategy: strategy.strategy,
      tasks: taskRecords(strategy.strategy),
      contentIds: [],
      trackingConfigured: false,
      research: {
        sourcesUsed: [
          "User-provided campaign brief",
          "Saved brand profile",
          "Workspace content and media inventory",
          ...(marketingBrainInsights.length ? ["Active or accepted Marketing Brain recommendations"] : []),
          ...(competitorInsights.length ? ["Saved Competitor Intelligence analyses and opportunities"] : []),
        ],
        externalResearchConnected: false,
        limitations: [
          "No live keyword, search-volume, or trend research service is connected.",
          ...(!competitorInsights.length ? ["No analyzed Competitor Intelligence snapshot was available for this campaign."] : []),
        ],
      },
      connectedAccounts: connectedAccounts.map((account) => ({ platform: account.provider, displayName: account.displayName })),
      analyticsAvailable: analyticsSnapshots.length > 0,
    };
    const plan = await prisma.contentPlan.create({
      data: {
        workspaceId: req.workspace!.id,
        resellerId: req.workspace!.resellerId,
        brandId: brand.id,
        name: strategyRequest.name,
        startsAt,
        endsAt,
        planJson: { goal: input.goal, audience, platforms: input.platforms, items: [], campaign },
        status: "DRAFT",
      },
      select: { id: true, brandId: true, name: true, startsAt: true, endsAt: true, planJson: true, status: true, createdAt: true, updatedAt: true },
    });
    res.status(201).json({
      campaign: { ...plan, planJson: plan.planJson, campaign, itemCount: 0, readiness: readiness(campaign, 0) },
      publisherCapabilities: {
        instagramConnected: connectedAccounts.some((account) => account.provider === "instagram"),
        instagramLivePublishingIntegrated: true,
        facebookConnected: connectedAccounts.some((account) => account.provider === "facebook"),
        facebookLivePublishingIntegrated: true,
        otherSelectedPlatformsAreDraftOnly: input.platforms.filter((platform) => !["instagram", "facebook"].includes(platform.toLowerCase())),
      },
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const id = z.string().trim().min(1).parse(req.params.id);
    const plan = await prisma.contentPlan.findFirst({
      where: { id, workspaceId: req.workspace!.id },
      select: { id: true, brandId: true, name: true, startsAt: true, endsAt: true, planJson: true, status: true, createdAt: true, updatedAt: true },
    });
    if (!plan || !campaignFromPlan(plan.planJson)) {
      res.status(404).json({ error: "Campaign not found in this workspace." });
      return;
    }
    const campaign = campaignFromPlan(plan.planJson)!;
    const items = isJsonObject(plan.planJson) && Array.isArray(plan.planJson.items) ? plan.planJson.items : [];
    const contentIds = Array.isArray(campaign.contentIds)
      ? campaign.contentIds.filter((contentId): contentId is string => typeof contentId === "string")
      : [];
    const contentRows = contentIds.length
      ? await prisma.generatedContent.findMany({
          where: { id: { in: contentIds }, workspaceId: req.workspace!.id, brandId: plan.brandId },
          select: { id: true, contentJson: true },
        })
      : [];
    const designRows = contentIds.length
      ? await prisma.design.findMany({
          where: {
            workspaceId: req.workspace!.id,
            brandId: plan.brandId,
            OR: contentIds.map((contentId) => ({
              designJson: { path: "$.generatedContentId", equals: contentId },
            })),
          },
          orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
          select: {
            id: true,
            title: true,
            designJson: true,
            brand: { select: { kit: { select: { colors: true } } } },
          },
        })
      : [];
    const instagramAccount = await prisma.socialAccount.findFirst({
      where: { workspaceId: req.workspace!.id, provider: "instagram", status: "CONNECTED" },
      select: { id: true },
    });
    const facebookAccount = await prisma.socialAccount.findFirst({
      where: { workspaceId: req.workspace!.id, provider: "facebook", status: "CONNECTED" },
      select: { id: true },
    });
    const contentById = new Map(contentRows.map((row) => [row.id, row]));
    const designsByContentId = new Map<string, typeof designRows>();
    for (const design of designRows) {
      if (!isJsonObject(design.designJson) || typeof design.designJson.generatedContentId !== "string") continue;
      const designs = designsByContentId.get(design.designJson.generatedContentId) ?? [];
      designs.push(design);
      designsByContentId.set(design.designJson.generatedContentId, designs);
    }
    const contentItems = contentIds.flatMap((contentId) => {
      const row = contentById.get(contentId);
      if (!row) return [];
      const contentJson = isJsonObject(row.contentJson) ? row.contentJson : {};
      const designs = (designsByContentId.get(contentId) ?? []).slice(0, 3).map((design) => {
        const designJson = isJsonObject(design.designJson) ? design.designJson : {};
        const colors = Array.isArray(design.brand.kit?.colors)
          ? design.brand.kit.colors.filter((color): color is string => typeof color === "string")
          : [];
        const format = typeof designJson.format === "string" ? designJson.format : "post";
        const document = getLegacyDesignDocument(design.designJson, design.title, colors, format);
        return { id: design.id, designJson: { ...designJson, ...(document ? { document } : {}) } };
      });
      return [{
        id: row.id,
        contentJson: {
          title: typeof contentJson.title === "string" ? contentJson.title : "Campaign draft",
          format: typeof contentJson.format === "string" ? contentJson.format : "post",
          platforms: Array.isArray(contentJson.platforms) ? contentJson.platforms.filter((platform): platform is string => typeof platform === "string") : [],
          caption: typeof contentJson.caption === "string" ? contentJson.caption : "",
        },
        designs,
      }];
    });
    const storedPlan = isJsonObject(plan.planJson) ? plan.planJson : {};
    res.json({
      campaign: {
        ...plan,
        planJson: {
          ...(typeof storedPlan.goal === "string" ? { goal: storedPlan.goal } : {}),
          ...(typeof storedPlan.audience === "string" ? { audience: storedPlan.audience } : {}),
          platforms: jsonStrings(storedPlan.platforms),
        },
        campaign,
        itemCount: items.length,
        readiness: readiness(campaign, items.length),
      },
      items: contentItems,
      publisherCapabilities: {
        instagramConnected: Boolean(instagramAccount),
        instagramLivePublishingIntegrated: true,
        facebookConnected: Boolean(facebookAccount),
        facebookLivePublishingIntegrated: true,
        otherSelectedPlatformsAreDraftOnly: Array.isArray(campaign.platforms)
          ? campaign.platforms.filter((platform): platform is string => typeof platform === "string" && !["instagram", "facebook"].includes(platform.toLowerCase()))
          : [],
      },
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:id/analytics", async (req, res, next) => {
  try {
    const id = z.string().trim().min(1).parse(req.params.id);
    const plan = await prisma.contentPlan.findFirst({
      where: { id, workspaceId: req.workspace!.id },
      select: { id: true, brandId: true, name: true, startsAt: true, endsAt: true, planJson: true },
    });
    if (!plan || !campaignFromPlan(plan.planJson)) {
      res.status(404).json({ error: "Campaign not found in this workspace." });
      return;
    }
    const tenantPrisma = prisma as unknown as TenantPrismaClient;
    const posts = await tenantPrisma.post.findMany({
      where: { workspaceId: req.workspace!.id, brandId: plan.brandId, campaignId: id },
      select: {
        id: true,
        title: true,
        status: true,
        scheduledAt: true,
        targets: { select: { platform: true, status: true, publishedAt: true } },
        analytics: {
          orderBy: { capturedAt: "desc" },
          take: 1,
          select: { capturedAt: true, metrics: true },
        },
      },
    });

    const metricAliases: Record<string, string[]> = {
      reach: ["reach", "Reach"],
      impressions: ["impressions", "Impressions"],
      likes: ["likes", "Likes"],
      comments: ["comments", "Comments"],
      shares: ["shares", "Shares"],
      saves: ["saves", "saved", "Saved"],
      engagementRate: ["engagementRate", "engagement_rate", "Engagement Rate"],
      linkClicks: ["linkClicks", "link_clicks", "Link Clicks"],
      profileVisits: ["profileVisits", "profile_visits", "Profile Visits"],
      followersGained: ["followersGained", "followers_gained", "Followers Gained"],
      leads: ["leads", "Leads"],
      conversions: ["conversions", "Conversions"],
    };
    function numericMetric(metrics: Prisma.JsonValue | null | undefined, canonical: string) {
      if (!isJsonObject(metrics)) return null;
      for (const alias of metricAliases[canonical] ?? []) {
        const value = metrics[alias];
        if (typeof value === "number" && Number.isFinite(value)) return value;
      }
      return null;
    }

    const postRows = posts.map((post) => {
      const snapshot = post.analytics[0];
      const metrics = snapshot ? snapshot.metrics : null;
      const available = Object.fromEntries(Object.entries(metricAliases).flatMap(([canonical]) => {
        const value = numericMetric(metrics, canonical);
        return value === null ? [] : [[canonical, value]];
      }));
      return {
        id: post.id,
        title: post.title,
        status: post.status,
        scheduledAt: post.scheduledAt,
        platforms: [...new Set(post.targets.map((target) => target.platform))],
        capturedAt: snapshot?.capturedAt ?? null,
        metrics: available,
      };
    });
    const overview: Record<string, number> = {};
    for (const canonical of Object.keys(metricAliases)) {
      const values = postRows.flatMap((post) => typeof post.metrics[canonical] === "number" ? [post.metrics[canonical] as number] : []);
      if (values.length) overview[canonical] = values.reduce((sum, value) => sum + value, 0);
    }
    if (!("engagementRate" in overview)) {
      const engagement = ["likes", "comments", "shares", "saves"].reduce((sum, key) => sum + (overview[key] ?? 0), 0);
      if (typeof overview.impressions === "number" && overview.impressions > 0) {
        overview.engagementRate = (engagement / overview.impressions) * 100;
      }
    }
    const supported = [...new Set(postRows.flatMap((post) => Object.keys(post.metrics)))];
    const unavailable = Object.keys(metricAliases).filter((key) => !supported.includes(key));
    const platformMetrics = new Map<string, Record<string, number>>();
    for (const post of postRows) {
      for (const platform of post.platforms) {
        const totals = platformMetrics.get(platform) ?? {};
        for (const [key, value] of Object.entries(post.metrics)) totals[key] = (totals[key] ?? 0) + value;
        platformMetrics.set(platform, totals);
      }
    }
    const postPerformance = [...postRows]
      .sort((a, b) => {
        const aScore = typeof a.metrics.impressions === "number" ? a.metrics.impressions : typeof a.metrics.reach === "number" ? a.metrics.reach : 0;
        const bScore = typeof b.metrics.impressions === "number" ? b.metrics.impressions : typeof b.metrics.reach === "number" ? b.metrics.reach : 0;
        return bScore - aScore;
      })
      .map((post) => ({ ...post, metricsAvailable: Object.keys(post.metrics).length > 0 }));

    const recommendations: string[] = [];
    if (postRows.length === 0) recommendations.push("No campaign posts are attributed yet. Complete approval and publishing to enable measured campaign analysis.");
    else if (supported.length === 0) recommendations.push("Campaign posts exist, but no supported platform metrics have been recorded. No performance claim can be made yet.");
    else {
      const bestPost = postPerformance[0];
      if (bestPost?.metricsAvailable) recommendations.push(`Highest recorded activity was on "${bestPost.title ?? "Untitled post"}". Review its format and hook, then test a similar treatment without copying it directly.`);
      const platformRows = [...platformMetrics.entries()].sort((a, b) => {
        const aScore = typeof a[1].reach === "number" ? a[1].reach : typeof a[1].impressions === "number" ? a[1].impressions : 0;
        const bScore = typeof b[1].reach === "number" ? b[1].reach : typeof b[1].impressions === "number" ? b[1].impressions : 0;
        return bScore - aScore;
      });
      const topPlatform = platformRows[0];
      if (platformRows.length > 1 && topPlatform) recommendations.push(`${topPlatform[0]} has the highest recorded reach or impressions among the compared campaign platforms. Compare sample size before changing cadence.`);
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({
      campaignId: id,
      campaignName: plan.name,
      dataStatus: postRows.some((post) => post.capturedAt) ? "CONNECTED_SNAPSHOTS" : "NO_CONNECTED_SNAPSHOTS",
      overview,
      supportedMetrics: Object.keys(metricAliases).filter((key) => supported.includes(key)),
      unavailableMetrics: unavailable,
      platformComparison: [...platformMetrics.entries()].map(([platform, metrics]) => ({ platform, metrics })),
      posts: postPerformance,
      recommendations,
      limitations: [
        "Only the latest saved AnalyticsSnapshot for each campaign-attributed post is aggregated.",
        "Unavailable metrics are omitted and are not treated as zero.",
        "Recommendations are evidence summaries, not guaranteed outcomes or automatic changes.",
      ],
    });
  } catch (error) {
    next(error);
  }
});

router.delete("/:id", requireWritableWorkspace, async (req, res, next) => {
  try {
    const id = z.string().trim().min(1).parse(req.params.id);
    const campaign = await prisma.contentPlan.findFirst({
      where: { id, workspaceId: req.workspace!.id },
      select: { id: true, planJson: true },
    });
    if (!campaign || !campaignFromPlan(campaign.planJson)) {
      res.status(404).json({ error: "Campaign not found in this workspace." });
      return;
    }
    const deleted = await prisma.contentPlan.deleteMany({
      where: { id: campaign.id, workspaceId: req.workspace!.id },
    });
    if (!deleted.count) {
      res.status(404).json({ error: "Campaign not found in this workspace." });
      return;
    }
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

router.patch("/:id", requireWritableWorkspace, async (req, res, next) => {
  try {
    const id = z.string().trim().min(1).parse(req.params.id);
    const input = updateCampaignSchema.parse(req.body);
    const existing = await prisma.contentPlan.findFirst({
      where: { id, workspaceId: req.workspace!.id },
      select: { id: true, brandId: true, startsAt: true, endsAt: true, name: true, planJson: true },
    });
    const currentCampaign = existing ? campaignFromPlan(existing.planJson) : null;
    if (!existing || !currentCampaign || !isJsonObject(existing.planJson)) {
      res.status(404).json({ error: "Campaign not found in this workspace." });
      return;
    }
    if (input.items) {
      const contentIds = [...new Set(input.items.map((item) => item.contentId))];
      if (contentIds.length !== input.items.length) {
        res.status(400).json({ error: "Each campaign asset must be listed only once." });
        return;
      }
      const content = await prisma.generatedContent.findMany({
        where: { id: { in: contentIds }, workspaceId: req.workspace!.id, brandId: existing.brandId },
        select: { id: true },
      });
      if (content.length !== contentIds.length) {
        res.status(400).json({ error: "One or more campaign content items are unavailable for this brand." });
        return;
      }
      if (input.items.some((item) => {
        const scheduledAt = new Date(item.scheduledAt);
        return scheduledAt < existing.startsAt || scheduledAt > existing.endsAt;
      })) {
        res.status(400).json({ error: "Every campaign content date must fall within the campaign dates." });
        return;
      }
    }
    const assigneeIds = [...new Set((input.taskUpdates ?? []).flatMap((update) => update.assignee ? [update.assignee] : []))];
    if (assigneeIds.length) {
      const members = await prisma.membership.findMany({
        where: { workspaceId: req.workspace!.id, userId: { in: assigneeIds } },
        select: { userId: true },
      });
      if (members.length !== assigneeIds.length) {
        res.status(400).json({ error: "Assign campaign tasks only to members of this workspace." });
        return;
      }
    }
    const currentLifecycle = typeof currentCampaign.lifecycle === "string" ? currentCampaign.lifecycle : "PLANNING";
    const lifecycleTransitions: Record<string, string[]> = {
      DRAFT: ["DRAFT", "PLANNING", "ARCHIVED"],
      PLANNING: ["PLANNING", "PRODUCTION", "PAUSED"],
      ACTIVE: ["ACTIVE", "PAUSED", "COMPLETED", "ARCHIVED"],
      PRODUCTION: ["PRODUCTION", "REVIEW", "PAUSED"],
      REVIEW: ["REVIEW", "PRODUCTION", "APPROVED", "PAUSED"],
      APPROVED: ["APPROVED", "PRODUCTION", "SCHEDULED", "PAUSED"],
      SCHEDULED: ["SCHEDULED", "LIVE", "PAUSED"],
      LIVE: ["LIVE", "COMPLETED", "PAUSED"],
      COMPLETED: ["COMPLETED"],
      PAUSED: ["PAUSED", "PLANNING", "PRODUCTION", "REVIEW", "APPROVED", "SCHEDULED", "LIVE", "COMPLETED"],
      ARCHIVED: ["ARCHIVED"],
    };
    if (input.lifecycle && !lifecycleTransitions[currentLifecycle]?.includes(input.lifecycle)) {
      res.status(409).json({ error: `Campaign cannot move from ${currentLifecycle} to ${input.lifecycle}.` });
      return;
    }
    const nextCampaign = { ...currentCampaign };
    if (input.lifecycle) nextCampaign.lifecycle = input.lifecycle;
    for (const field of ["description", "campaignType", "timezone"] as const) {
      if (input[field] !== undefined) nextCampaign[field] = input[field];
    }
    if (input.strategy) {
      nextCampaign.strategy = input.strategy;
      const previousTasks = Array.isArray(currentCampaign.tasks) ? currentCampaign.tasks : [];
      nextCampaign.tasks = taskRecords(input.strategy).map((task) => {
        const previous = previousTasks.find((item) => isJsonObject(item) && item.title === task.title);
        return isJsonObject(previous)
          ? { ...task, status: previous.status ?? task.status, assignee: previous.assignee ?? task.assignee }
          : task;
      });
    }
    if (input.items) nextCampaign.contentIds = input.items.map((item) => item.contentId);
    if (input.taskUpdates?.length) {
      const tasks = Array.isArray(currentCampaign.tasks) ? [...currentCampaign.tasks] : [];
      for (const update of input.taskUpdates) {
        const currentTask = tasks[update.index];
        if (!isJsonObject(currentTask)) {
          res.status(400).json({ error: `Campaign task ${update.index + 1} does not exist.` });
          return;
        }
        tasks[update.index] = {
          ...currentTask,
          status: update.status,
          ...(update.assignee !== undefined ? { assignee: update.assignee } : {}),
        };
      }
      nextCampaign.tasks = tasks;
    }
    const lifecycle = input.lifecycle ?? currentLifecycle;
    nextCampaign.lifecycle = lifecycle;
    const campaignReadiness = readiness(nextCampaign, input.items?.length ?? (Array.isArray(existing.planJson.items) ? existing.planJson.items.length : 0));
    if (lifecycle === "APPROVED" && !campaignReadiness.ready) {
      res.status(409).json({
        error: "This campaign cannot be approved while critical readiness checks are incomplete.",
        blockers: campaignReadiness.blockers,
      });
      return;
    }
    if (lifecycle === "APPROVED") {
      const storedItems = input.items ?? z.array(campaignItemSchema).max(60).safeParse(existing.planJson.items).data;
      if (!storedItems || storedItems.length < (typeof currentCampaign.durationDays === "number" ? currentCampaign.durationDays : 1)) {
        res.status(409).json({ error: "Generate and save every planned campaign asset before approval." });
        return;
      }
      const contentIds = [...new Set(storedItems.map((item) => item.contentId))];
      const availableContent = await prisma.generatedContent.findMany({
        where: { id: { in: contentIds }, workspaceId: req.workspace!.id, brandId: existing.brandId },
        select: { id: true },
      });
      if (availableContent.length !== storedItems.length) {
        res.status(409).json({ error: "Some campaign assets are missing or unavailable. Restore the drafts before approval." });
        return;
      }
    }
    const planJson: Prisma.InputJsonObject = {
      ...existing.planJson,
      ...(input.items ? { items: input.items } : {}),
      campaign: nextCampaign,
    };
    const plan = await prisma.contentPlan.update({
      where: { id: existing.id },
      data: {
        ...(input.name ? { name: input.name } : {}),
        ...(input.startsAt ? { startsAt: new Date(input.startsAt) } : {}),
        ...(input.endsAt ? { endsAt: new Date(input.endsAt) } : {}),
        ...(input.lifecycle ? {
          status: input.lifecycle === "ARCHIVED" ? "ARCHIVED"
            : input.lifecycle === "PAUSED" ? "PAUSED"
            : input.lifecycle === "DRAFT" ? "DRAFT"
            : input.lifecycle === "ACTIVE" || input.lifecycle === "LIVE" ? "ACTIVE"
            : input.lifecycle === "COMPLETED" ? "COMPLETED"
            : input.lifecycle === "SCHEDULED" ? "SCHEDULED"
            : input.lifecycle === "APPROVED" ? "ACTIVE"
            : "DRAFT",
        } : {}),
        planJson,
      },
      select: { id: true, brandId: true, name: true, startsAt: true, endsAt: true, planJson: true, status: true, createdAt: true, updatedAt: true },
    });
    res.json({
      campaign: { ...plan, planJson: plan.planJson, campaign: nextCampaign, itemCount: input.items?.length ?? (Array.isArray(planJson.items) ? planJson.items.length : 0), readiness: campaignReadiness },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/:id/duplicate", requireWritableWorkspace, async (req, res, next) => {
  try {
    const id = z.string().trim().min(1).parse(req.params.id);
    const source = await prisma.contentPlan.findFirst({
      where: { id, workspaceId: req.workspace!.id },
      select: { brandId: true, resellerId: true, name: true, startsAt: true, endsAt: true, planJson: true },
    });
    if (!source || !campaignFromPlan(source.planJson) || !isJsonObject(source.planJson)) {
      res.status(404).json({ error: "Campaign not found in this workspace." });
      return;
    }
    const duration = source.endsAt.getTime() - source.startsAt.getTime();
    const startsAt = new Date(Math.max(source.endsAt.getTime(), Date.now()) + 86400000);
    const endsAt = new Date(startsAt.getTime() + duration);
    const sourceCampaign = campaignFromPlan(source.planJson)!;
    const tasks = Array.isArray(sourceCampaign.tasks)
      ? sourceCampaign.tasks.map((task) => isJsonObject(task) ? { ...task, status: "NOT_STARTED", assignee: "" } : task)
      : [];
    const campaign: Prisma.InputJsonObject = {
      ...sourceCampaign,
      lifecycle: "PLANNING",
      generatedAt: new Date().toISOString(),
      contentIds: [],
      tasks,
    };
    const planJson: Prisma.InputJsonObject = {
      ...source.planJson,
      items: [],
      campaign,
    };
    const duplicate = await prisma.contentPlan.create({
      data: {
        workspaceId: req.workspace!.id,
        resellerId: source.resellerId,
        brandId: source.brandId,
        name: `${source.name} (copy)`.slice(0, 120),
        startsAt,
        endsAt,
        planJson,
        status: "DRAFT",
      },
      select: { id: true, brandId: true, name: true, startsAt: true, endsAt: true, planJson: true, status: true, createdAt: true, updatedAt: true },
    });
    res.status(201).json({ campaign: { ...duplicate, planJson: duplicate.planJson, campaign, itemCount: 0, readiness: readiness(campaign, 0) } });
  } catch (error) {
    next(error);
  }
});

export { router as campaignsRouter };
