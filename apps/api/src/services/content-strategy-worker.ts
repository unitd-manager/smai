import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { getUpcomingSeasonalMoments } from "../data/seasonal-calendar.js";
import { generateContentStrategy, type StrategyGenerationInput } from "./content-strategy.js";
import { summarizeCompetitorPostPerformance } from "./competitor-post-performance.js";

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function loadStrategyInput(workspaceId: string, brandId: string, cadencePerWeek?: number) {
  const brand = await prisma.brand.findFirst({
    where: { id: brandId, workspaceId },
    select: {
      id: true,
      name: true,
      timezone: true,
      profile: {
        select: {
          industry: true,
          subIndustry: true,
          businessModel: true,
          description: true,
          products: true,
          audience: true,
          offers: true,
          tone: true,
          brandVoiceRules: true,
          bannedWords: true,
          city: true,
          country: true,
          languages: true,
          goals: true,
          preferredPlatforms: true,
        },
      },
      kit: { select: { colors: true, fonts: true } },
      brandStrategy: { select: { cadencePerWeek: true } },
    },
  });
  if (!brand || !brand.profile) return null;

  const profile = brand.profile;
  const input: StrategyGenerationInput = {
    brand: {
      name: brand.name,
      timezone: brand.timezone,
      industry: profile.industry,
      subIndustry: profile.subIndustry,
      businessModel: profile.businessModel,
      description: profile.description,
      products: profile.products,
      audience: profile.audience,
      offers: profile.offers,
      tone: profile.tone,
      brandVoiceRules: strings(profile.brandVoiceRules),
      bannedWords: strings(profile.bannedWords),
      city: profile.city,
      country: profile.country,
      languages: strings(profile.languages),
      goals: strings(profile.goals),
      preferredPlatforms: strings(profile.preferredPlatforms),
      colors: strings(brand.kit?.colors),
      fonts: strings(brand.kit?.fonts),
    },
    cadencePerWeek: cadencePerWeek ?? brand.brandStrategy?.cadencePerWeek ?? 3,
    recentContent: [],
    previousStrategyPosts: [],
    performance: { available: false, snapshots: [] },
    competitorEvidence: [],
    seasonalMoments: getUpcomingSeasonalMoments(new Date(), profile.country).map((moment) => ({
      name: moment.name,
      date: moment.date,
      region: moment.region,
      source: moment.source,
    })),
  };
  const complete = Boolean(
    input.brand.name.trim() &&
    input.brand.industry?.trim() &&
    input.brand.products?.trim() &&
    input.brand.audience?.trim() &&
    input.brand.tone?.trim() &&
    input.brand.goals.length &&
    input.brand.preferredPlatforms.length &&
    input.brand.colors.some((color) => /^#[\da-f]{6}$/i.test(color)) &&
    input.brand.fonts.length,
  );
  if (!complete) {
    return {
      input,
      complete: false,
      fingerprint: fingerprint({ brand: input.brand, cadencePerWeek: input.cadencePerWeek }),
    };
  }

  const [content, snapshots, competitors, previousVersions] = await Promise.all([
    prisma.generatedContent.findMany({
      where: { workspaceId, brandId },
      orderBy: { createdAt: "desc" },
      take: 12,
      select: { contentJson: true, createdAt: true },
    }),
    prisma.analyticsSnapshot.findMany({
      where: { workspaceId, post: { brandId } },
      orderBy: { capturedAt: "desc" },
      take: 30,
      select: { capturedAt: true, metrics: true },
    }),
    prisma.competitor.findMany({
      where: { workspaceId, brandId },
      orderBy: { updatedAt: "desc" },
      take: 8,
      select: {
        name: true,
        snapshots: {
          orderBy: { observedAt: "desc" },
          take: 1,
          select: { observedAt: true, analysisJson: true, observations: true },
        },
      },
    }),
    prisma.brandStrategyVersion.findMany({
      where: { workspaceId, brandId },
      orderBy: { version: "desc" },
      take: 3,
      select: { version: true, strategyJson: true },
    }),
  ]);
  input.recentContent = content.map((item) => {
    const data = record(item.contentJson);
    return {
      title: typeof data.title === "string" ? data.title : null,
      format: typeof data.format === "string" ? data.format : null,
      createdAt: item.createdAt.toISOString(),
    };
  });
  input.previousStrategyPosts = previousVersions.flatMap((version) => {
    const strategy = record(version.strategyJson);
    return Array.isArray(strategy.weeklyPlan)
      ? strategy.weeklyPlan.flatMap((value) => {
        const item = record(value);
        const { topic, format, pillar, creativeBrief } = item;
        return typeof topic === "string" && typeof format === "string" &&
          typeof pillar === "string" && typeof creativeBrief === "string"
          ? [{
            version: version.version,
            topic,
            format,
            pillar,
            creativeBrief,
          }]
          : [];
      })
      : [];
  }).slice(0, 30);
  input.performance = {
    available: snapshots.length > 0,
    snapshots: snapshots.map((item) => ({
      capturedAt: item.capturedAt.toISOString(),
      metrics: record(item.metrics),
    })),
  };
  input.competitorEvidence = competitors.flatMap((competitor) => {
    const latest = competitor.snapshots[0];
    if (!latest) return [];
    const analysis = record(latest.analysisJson);
    if (typeof analysis.summary !== "string" || !analysis.summary.trim()) return [];
    const opportunities = Array.isArray(analysis.opportunities)
      ? analysis.opportunities.flatMap((item) => {
        const opportunity = record(item);
        return typeof opportunity.title === "string" ? [opportunity.title] : [];
      }).slice(0, 5)
      : [];
    const content = record(analysis.content);
    const lessons = Array.isArray(content.reverseEngineering)
      ? content.reverseEngineering.flatMap((value) => {
        const item = record(value);
        return typeof item.lesson === "string" && item.lesson.trim()
          ? [`${typeof item.postReference === "string" ? `${item.postReference}: ` : ""}${item.lesson}`]
          : [];
      }).slice(0, 4)
      : [];
    return [{
      name: competitor.name,
      observedAt: latest.observedAt.toISOString(),
      summary: analysis.summary,
      opportunities,
      observedFormats: strings(content.formats).slice(0, 5),
      contentPatterns: strings(content.patterns).slice(0, 5),
      contentGaps: strings(content.repetitionAndGaps).slice(0, 4),
      lessons,
      observedPerformance: summarizeCompetitorPostPerformance(latest.observations),
    }];
  });
  return {
    input,
    complete: true,
    fingerprint: fingerprint({
      brand: input.brand,
      cadencePerWeek: input.cadencePerWeek,
      recentContent: input.recentContent,
      performance: input.performance,
      competitorEvidence: input.competitorEvidence.map(({ name, summary, opportunities, observedFormats, contentPatterns, contentGaps, lessons, observedPerformance }) => ({
        name, summary, opportunities, observedFormats, contentPatterns, contentGaps, lessons, observedPerformance,
      })),
      seasonalMoments: input.seasonalMoments,
    }),
  };
}

export async function enqueueContentStrategyGeneration(
  workspaceId: string,
  brandId: string,
  mode: "profile" | "manual" | "performance" = "profile",
  cadencePerWeek?: number,
  reviewEvidenceKey?: string,
) {
  const prepared = await loadStrategyInput(workspaceId, brandId, cadencePerWeek);
  if (!prepared?.complete) return null;
  const dedupeKey = mode === "profile"
    ? `profile-${prepared.fingerprint}`
    : mode === "performance"
      ? `performance-${fingerprint({ strategy: reviewEvidenceKey, profile: prepared.fingerprint })}`
      : `manual-${randomUUID()}`;
  if (mode === "profile") {
    const existing = await prisma.brandStrategyVersion.findFirst({
      where: { workspaceId, brandId, inputFingerprint: prepared.fingerprint },
      select: { id: true },
    });
    if (existing) return null;
  }
  const activeJob = await prisma.brandStrategyJob.findFirst({
    where: { workspaceId, brandId, status: { in: ["QUEUED", "RUNNING"] } },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true, stage: true, createdAt: true, dedupeKey: true },
  });
  if (activeJob && (mode !== "profile" || activeJob.dedupeKey === dedupeKey)) {
    return { id: activeJob.id, status: activeJob.status, stage: activeJob.stage, createdAt: activeJob.createdAt };
  }
  if (mode === "manual" && cadencePerWeek !== undefined) {
    await prisma.brandStrategy.upsert({
      where: { brandId },
      create: { workspaceId, brandId, cadencePerWeek },
      update: { cadencePerWeek },
    });
  }
  try {
    return await prisma.brandStrategyJob.create({
      data: { workspaceId, brandId, dedupeKey },
      select: { id: true, status: true, stage: true, createdAt: true },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return prisma.brandStrategyJob.findFirst({
        where: { workspaceId, brandId, dedupeKey },
        select: { id: true, status: true, stage: true, createdAt: true },
      });
    }
    throw error;
  }
}

export async function enqueueDueContentStrategyReviews() {
  let cursor: { id: string } | undefined;
  while (true) {
    const strategies = await prisma.brandStrategy.findMany({
      where: { status: "APPROVED" },
      orderBy: { id: "asc" },
      take: 100,
      ...(cursor ? { cursor, skip: 1 } : {}),
      select: {
        id: true,
        workspaceId: true,
        brandId: true,
        currentVersion: true,
        versions: {
          where: { status: "APPROVED" },
          orderBy: { version: "desc" },
          take: 1,
          select: { id: true, version: true, createdAt: true },
        },
      },
    });
    if (!strategies.length) break;
    for (const strategy of strategies) {
      const activeVersion = strategy.versions[0];
      if (!activeVersion || activeVersion.version !== strategy.currentVersion) continue;
      const snapshots = await prisma.analyticsSnapshot.findMany({
        where: {
          workspaceId: strategy.workspaceId,
          capturedAt: { gt: activeVersion.createdAt },
          post: { brandId: strategy.brandId, status: "PUBLISHED" },
        },
        orderBy: { capturedAt: "asc" },
        take: 3,
        select: { id: true },
      });
      if (snapshots.length < 3) continue;
      await enqueueContentStrategyGeneration(
        strategy.workspaceId,
        strategy.brandId,
        "performance",
        undefined,
        `${activeVersion.id}-${snapshots.map((snapshot) => snapshot.id).join("-")}`,
      ).catch((error: unknown) => {
        console.error("Could not queue evidence-based content strategy review.", { brandId: strategy.brandId, error });
      });
    }
    if (strategies.length < 100) break;
    cursor = { id: strategies[strategies.length - 1]!.id };
  }
}

async function processJob(job: { id: string; workspaceId: string; brandId: string; dedupeKey: string }) {
  const claimed = await prisma.brandStrategyJob.updateMany({
    where: { id: job.id, status: "QUEUED", runAt: { lte: new Date() } },
    data: { status: "RUNNING", stage: "Analyzing brand and planning content", startedAt: new Date(), attempts: { increment: 1 } },
  });
  if (!claimed.count) return;
  try {
    const prepared = await loadStrategyInput(job.workspaceId, job.brandId);
    if (!prepared?.complete) throw new Error("Complete the Brand Kit and profile before generating a strategy.");
    if (job.dedupeKey.startsWith("profile-")) {
      const currentVersion = await prisma.brandStrategyVersion.findFirst({
        where: { workspaceId: job.workspaceId, brandId: job.brandId, inputFingerprint: prepared.fingerprint },
        select: { id: true },
      });
      if (currentVersion) {
        await prisma.brandStrategyJob.update({
          where: { id: job.id },
          data: { status: "COMPLETED", stage: "Current evidence is already reflected in the strategy", completedAt: new Date(), error: null },
        });
        return;
      }
    }
    const generated = await generateContentStrategy(prepared.input);
    const validation = {
      passed: true,
      checks: [
        "Pillar distribution totals 100 percent",
        "Funnel distribution totals 100 percent",
        "Weekly plan matches the selected cadence and platforms",
        "Weekly plan uses varied formats, pillars, and topics",
        "Recent strategy topics and format sequences are not repeated",
        "Seasonal opportunities match the supplied calendar",
      ],
      warnings: [
        ...(prepared.input.performance.available ? [] : ["No saved analytics snapshots were available; performance recommendations use no engagement claims."]),
        ...(prepared.input.competitorEvidence.length ? [] : ["No analyzed competitor evidence was available."]),
        ...(prepared.input.seasonalMoments.length ? [] : ["No matching seasonal moments were found in the local calendar."]),
      ],
    };
    const storedInput = JSON.parse(JSON.stringify(prepared.input)) as Prisma.InputJsonValue;
    const storedStrategy = JSON.parse(JSON.stringify(generated.strategy)) as Prisma.InputJsonValue;
    await prisma.$transaction(async (tx) => {
      const current = await tx.brandStrategy.upsert({
        where: { brandId: job.brandId },
        create: {
          workspaceId: job.workspaceId,
          brandId: job.brandId,
          cadencePerWeek: prepared.input.cadencePerWeek,
          currentVersion: 0,
        },
        update: {},
        select: { id: true, currentVersion: true, status: true },
      });
      const nextVersion = current.currentVersion + 1;
      await tx.brandStrategyVersion.updateMany({
        where: { strategyId: current.id, status: "DRAFT" },
        data: { status: "SUPERSEDED" },
      });
      const version = await tx.brandStrategyVersion.create({
        data: {
          workspaceId: job.workspaceId,
          brandId: job.brandId,
          strategyId: current.id,
          version: nextVersion,
          inputFingerprint: prepared.fingerprint,
          inputSnapshot: storedInput,
          strategyJson: storedStrategy,
          validationJson: validation,
          provider: generated.provider,
          model: generated.model,
          status: "DRAFT",
        },
        select: { id: true },
      });
      await tx.brandStrategy.update({
        where: { id: current.id },
        data: {
          currentVersion: nextVersion,
          cadencePerWeek: prepared.input.cadencePerWeek,
          status: current.status === "PAUSED" || current.status === "APPROVED" ? current.status : "DRAFT",
        },
      });
      await tx.strategyValidationRun.create({
        data: {
          workspaceId: job.workspaceId,
          brandId: job.brandId,
          strategyVersionId: version.id,
          stage: "GENERATION",
          status: "PASSED",
          reportJson: validation,
        },
      });
      await tx.brandStrategyJob.update({
        where: { id: job.id },
        data: { status: "COMPLETED", stage: "Strategy ready for review", completedAt: new Date(), error: null },
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Strategy generation failed.";
    await prisma.brandStrategyJob.update({
      where: { id: job.id },
      data: { status: "FAILED", stage: "Generation failed", error: message.slice(0, 4000), completedAt: new Date() },
    });
    console.error("Brand content strategy generation failed.", { jobId: job.id, brandId: job.brandId, error });
  }
}

export async function runContentStrategyJobs() {
  const staleBefore = new Date(Date.now() - 15 * 60_000);
  await prisma.brandStrategyJob.updateMany({
    where: { status: "RUNNING", startedAt: { lt: staleBefore } },
    data: { status: "QUEUED", stage: "Retrying interrupted generation", runAt: new Date(), startedAt: null },
  });
  const job = await prisma.brandStrategyJob.findFirst({
    where: { status: "QUEUED", runAt: { lte: new Date() } },
    orderBy: [{ runAt: "asc" }, { createdAt: "asc" }],
    select: { id: true, workspaceId: true, brandId: true, dedupeKey: true },
  });
  if (job) await processJob(job);
}
