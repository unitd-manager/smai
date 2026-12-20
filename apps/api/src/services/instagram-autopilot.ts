import jwt from "jsonwebtoken";
import { Prisma } from "@prisma/client";
import { centralPrisma, prisma } from "../db.js";
import { approvalEmailConfigured, cloudflareAiConfigured, env } from "../env.js";
import { canWriteWorkspace, isCreatorWorkspaceExempt } from "./workspace-access.js";
import { isInstagramMediaHostingConfigured } from "./instagram.js";
import { createInstagramAutopilotSchedule, getNextWeeklyAutopilotRunAt } from "./instagram-autopilot-schedule.js";
import { sendAutopilotApprovalEmail } from "./approval-email.js";
import { summarizeCompetitorPostPerformance } from "./competitor-post-performance.js";

export const autopilotFormatOptions = ["post", "carousel", "poster", "brochure", "flyer", "video-product-demo", "video-avatar", "linkedin-banner", "facebook-cover"] as const;
type AutopilotFormat = typeof autopilotFormatOptions[number];
export type AutopilotSettings = {
  days: number;
  counts: Record<AutopilotFormat, number>;
  campaignGoal: string;
  creationMode: "ai" | "template";
  templateIds: Partial<Record<AutopilotFormat, string>>;
  videoSettings: AutopilotVideoSettings;
  useCompetitorFormatMix?: boolean;
};
export type AutopilotVideoSettings = {
  videoType: "product-motion" | "realistic-avatar" | "animated-avatar";
  durationSeconds: number;
  narrationEnabled: boolean;
  voiceName: string;
  musicId: string | null;
  musicStyle: "balanced" | "warm" | "bright" | "calm" | "cinematic";
};
export type AutopilotScheduleSettings = AutopilotSettings & {
  automationCounts: Record<AutopilotFormat, number>;
  weekday: number;
  time: string;
  automationCreationMode: "ai" | "template";
  automationTemplateIds: Partial<Record<AutopilotFormat, string>>;
  automationVideoSettings: AutopilotVideoSettings;
  useCompetitorFormatMix: boolean;
};
export const defaultAutopilotVideoSettings: AutopilotVideoSettings = {
  videoType: "product-motion",
  durationSeconds: 15,
  narrationEnabled: true,
  voiceName: "",
  musicId: null,
  musicStyle: "balanced",
};
export const defaultInstagramAutopilotSettings: AutopilotSettings = {
  days: 7,
  // The unattended weekly run should work without external video services or assets.
  // It creates a varied mix of static Instagram formats from the saved brand profile.
  counts: { post: 2, carousel: 2, poster: 1, brochure: 1, flyer: 1, "video-product-demo": 0, "video-avatar": 0, "linkedin-banner": 0, "facebook-cover": 0 },
  campaignGoal: "",
  creationMode: "ai",
  templateIds: {},
  videoSettings: defaultAutopilotVideoSettings,
  useCompetitorFormatMix: false,
};
export const defaultInstagramAutopilotScheduleSettings: AutopilotScheduleSettings = {
  ...defaultInstagramAutopilotSettings,
  automationCounts: { ...defaultInstagramAutopilotSettings.counts },
  weekday: 2,
  time: "09:00",
  automationCreationMode: "ai",
  automationTemplateIds: {},
  automationVideoSettings: defaultAutopilotVideoSettings,
  useCompetitorFormatMix: true,
};
const retryIntervalMs = 15 * 60 * 1000;
const renderPollIntervalMs = 30 * 1000;
const staleLockMs = 30 * 60 * 1000;
let workerRunning = false;

type BrandContext = {
  id: string;
  workspaceId: string;
  name: string;
  timezone: string;
  profile: {
    industry: string | null;
    description: string | null;
    products: string | null;
    offers: string | null;
    tone: string | null;
    goals: Prisma.JsonValue | null;
    audience: string | null;
    languages: Prisma.JsonValue | null;
  } | null;
};

function strings(value: Prisma.JsonValue | null | undefined) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function stringMap(value: Prisma.JsonValue | null | undefined): Record<string, string> {
  if (!value || Array.isArray(value) || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => /^\d+$/.test(entry[0]) && typeof entry[1] === "string"));
}

function readSettings(value: Prisma.JsonValue | null | undefined): AutopilotSettings {
  if (!value || Array.isArray(value) || typeof value !== "object" || !("__settings" in value)) return defaultInstagramAutopilotSettings;
  const raw = value.__settings;
  if (!raw || Array.isArray(raw) || typeof raw !== "object") return defaultInstagramAutopilotSettings;
  const rawCounts = raw.counts && !Array.isArray(raw.counts) && typeof raw.counts === "object" ? raw.counts : null;
  const counts = rawCounts
    ? Object.fromEntries(autopilotFormatOptions.map((format) => [format, 0])) as Record<AutopilotFormat, number>
    : { ...defaultInstagramAutopilotSettings.counts };
  for (const format of autopilotFormatOptions) {
    const count = rawCounts?.[format];
    if (typeof count === "number" && Number.isInteger(count) && count >= 0) counts[format] = count;
  }
  return {
    days: typeof raw.days === "number" && Number.isInteger(raw.days) ? raw.days : defaultInstagramAutopilotSettings.days,
    counts,
    campaignGoal: typeof raw.campaignGoal === "string" ? raw.campaignGoal.slice(0, 500) : "",
    creationMode: raw.creationMode === "template" ? "template" : "ai",
    templateIds: readTemplateIds(raw.templateIds),
    videoSettings: readAutopilotVideoSettings(raw.videoSettings),
    useCompetitorFormatMix: raw.useCompetitorFormatMix === true,
  };
}

function readAutopilotVideoSettings(value: unknown): AutopilotVideoSettings {
  const raw = record(value);
  return {
    videoType: raw.videoType === "realistic-avatar" || raw.videoType === "animated-avatar" ? raw.videoType : "product-motion",
    durationSeconds: typeof raw.durationSeconds === "number" && Number.isInteger(raw.durationSeconds) && raw.durationSeconds >= 3 && raw.durationSeconds <= 60
      ? raw.durationSeconds
      : defaultAutopilotVideoSettings.durationSeconds,
    narrationEnabled: typeof raw.narrationEnabled === "boolean" ? raw.narrationEnabled : defaultAutopilotVideoSettings.narrationEnabled,
    voiceName: typeof raw.voiceName === "string" ? raw.voiceName.trim().slice(0, 120) : defaultAutopilotVideoSettings.voiceName,
    musicId: typeof raw.musicId === "string" && raw.musicId.trim() ? raw.musicId.trim().slice(0, 80) : null,
    musicStyle: raw.musicStyle === "warm" || raw.musicStyle === "bright" || raw.musicStyle === "calm" || raw.musicStyle === "cinematic"
      ? raw.musicStyle
      : "balanced",
  };
}

function readTemplateIds(value: unknown): Partial<Record<AutopilotFormat, string>> {
  if (!value || Array.isArray(value) || typeof value !== "object") return {};
  return Object.fromEntries(autopilotFormatOptions.flatMap((format) => {
    const id = (value as Record<string, unknown>)[format];
    return typeof id === "string" && id.trim() ? [[format, id.trim()]] : [];
  })) as Partial<Record<AutopilotFormat, string>>;
}

export function readAutopilotScheduleSettings(value: Prisma.JsonValue | null | undefined): AutopilotScheduleSettings {
  const defaults = defaultInstagramAutopilotScheduleSettings;
  if (!value || Array.isArray(value) || typeof value !== "object") return defaults;
  const rawCounts = value.counts && !Array.isArray(value.counts) && typeof value.counts === "object" ? value.counts : null;
  const counts = rawCounts
    ? Object.fromEntries(autopilotFormatOptions.map((format) => [format, 0])) as Record<AutopilotFormat, number>
    : { ...defaults.counts };
  for (const format of autopilotFormatOptions) {
    const count = rawCounts?.[format];
    if (typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 30) counts[format] = count;
  }
  const storedAutomationCounts = value.automationCounts && !Array.isArray(value.automationCounts) && typeof value.automationCounts === "object"
    ? value.automationCounts
    : value.counts;
  const automationCounts = storedAutomationCounts && !Array.isArray(storedAutomationCounts) && typeof storedAutomationCounts === "object"
    ? Object.fromEntries(autopilotFormatOptions.map((format) => [format, 0])) as Record<AutopilotFormat, number>
    : { ...counts };
  for (const format of autopilotFormatOptions) {
    const count = storedAutomationCounts && !Array.isArray(storedAutomationCounts) && typeof storedAutomationCounts === "object"
      ? storedAutomationCounts[format]
      : undefined;
    if (typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 30) automationCounts[format] = count;
  }
  const creationMode = value.creationMode === "template" ? "template" : "ai";
  return {
    days: typeof value.days === "number" && Number.isInteger(value.days) && value.days >= 1 && value.days <= 30 ? value.days : defaults.days,
    counts,
    automationCounts,
    campaignGoal: typeof value.campaignGoal === "string" ? value.campaignGoal.slice(0, 500) : defaults.campaignGoal,
    creationMode,
    templateIds: readTemplateIds(value.templateIds),
    videoSettings: readAutopilotVideoSettings(value.videoSettings),
    automationCreationMode: value.automationCreationMode === "template"
      ? "template"
      : value.automationCreationMode === undefined && creationMode === "template" ? "template" : "ai",
    automationTemplateIds: readTemplateIds(value.automationTemplateIds === undefined ? value.templateIds : value.automationTemplateIds),
    automationVideoSettings: readAutopilotVideoSettings(value.automationVideoSettings === undefined ? value.videoSettings : value.automationVideoSettings),
    weekday: typeof value.weekday === "number" && Number.isInteger(value.weekday) && value.weekday >= 0 && value.weekday <= 6 ? value.weekday : defaults.weekday,
    time: typeof value.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.time) ? value.time : defaults.time,
    useCompetitorFormatMix: typeof value.useCompetitorFormatMix === "boolean" ? value.useCompetitorFormatMix : defaults.useCompetitorFormatMix,
  };
}

export function getAutopilotWeeklyRunSettings(settings: AutopilotScheduleSettings): AutopilotSettings {
  return {
    days: settings.days,
    counts: settings.automationCounts,
    campaignGoal: settings.campaignGoal,
    creationMode: settings.automationCreationMode,
    templateIds: settings.automationTemplateIds,
    videoSettings: settings.automationVideoSettings,
    useCompetitorFormatMix: settings.useCompetitorFormatMix,
  };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringsFrom(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 1) : [];
}

function combinedCompetitorObservations(observations: unknown[]) {
  return {
    posts: observations.flatMap((observation) => {
      const posts = record(observation).posts;
      return Array.isArray(posts) ? posts : [];
    }),
  };
}

export function buildAutopilotCompetitorGuidance(analyses: Array<{ analysis: unknown; observedAt: Date; observations?: unknown }>) {
  const analysisRecords = analyses.map(({ analysis }) => record(analysis));
  const content = analysisRecords.map((analysis) => record(analysis.content));
  const actionPlans = analysisRecords.map((analysis) => record(analysis.actionPlan));
  const audiences = analysisRecords.map((analysis) => record(analysis.audience));
  const creative = analysisRecords.map((analysis) => record(analysis.creative));
  const takeaways = [
    ...content.flatMap((item) => stringsFrom(item.formats)),
    ...content.flatMap((item) => stringsFrom(item.patterns)),
    ...content.flatMap((item) => stringsFrom(item.repetitionAndGaps)),
    ...actionPlans.flatMap((item) => stringsFrom(item.formatsToPrioritize)),
    ...actionPlans.flatMap((item) => stringsFrom(item.topicsToOwn)),
    ...actionPlans.flatMap((item) => stringsFrom(item.audienceNeeds)),
    ...audiences.flatMap((item) => stringsFrom(item.unmetNeeds)),
    ...creative.flatMap((item) => stringsFrom(item.differentiationIdeas)),
  ].map((item) => item.trim().slice(0, 220));
  const uniqueTakeaways = [...new Set(takeaways)].slice(0, 8);
  const performance = summarizeCompetitorPostPerformance(
    combinedCompetitorObservations(analyses.map(({ observations }) => observations))
  )
    .slice(0, 8)
    .map((item) => [
      `${item.platform} ${item.format}:`,
      item.views === null ? "" : `average ${item.views.toLocaleString()} views across ${item.viewsSamplePosts} measured post${item.viewsSamplePosts === 1 ? "" : "s"}`,
      item.likes === null ? "" : `average ${item.likes.toLocaleString()} likes across ${item.likesSamplePosts} measured post${item.likesSamplePosts === 1 ? "" : "s"}`,
    ].filter(Boolean).join(" "));
  if (!uniqueTakeaways.length && !performance.length) return "";
  const dates = analyses.map(({ observedAt }) => observedAt).filter((date) => Number.isFinite(date.getTime()));
  const newest = dates.sort((left, right) => right.getTime() - left.getTime())[0];
  return [
    newest ? `Latest saved public competitor analysis: ${newest.toISOString().slice(0, 10)}.` : "",
    performance.length ? `Measured public post performance by format (directional evidence, not proof of cause): ${performance.join(" | ")}.` : "",
    uniqueTakeaways.length ? `Use these high-level strategic signals as inspiration, not source material: ${uniqueTakeaways.join(" | ")}.` : "",
    "Create original concepts grounded in this brand's verified products, audience, tone, and offers. Do not copy competitor wording, named campaigns, logos, distinctive visuals, or specific post concepts; do not imply competitor claims are facts about this brand.",
  ].filter(Boolean).join(" ");
}

export function buildAutopilotCompetitorFormatMix(
  settings: AutopilotSettings,
  observations: unknown[],
): AutopilotFormat[] | null {
  if (!settings.useCompetitorFormatMix || settings.creationMode === "template" ||
    settings.counts["video-product-demo"] > 0 || settings.counts["video-avatar"] > 0) return null;

  const grouped = new Map<"post" | "carousel", { viewsTotal: number; viewsCount: number; likesTotal: number; likesCount: number }>();
  for (const item of summarizeCompetitorPostPerformance(combinedCompetitorObservations(observations))) {
    if (!item.platform.toLowerCase().includes("instagram")) continue;
    const observedFormat = item.format.toLowerCase();
    const format: "post" | "carousel" | null = /carousel/.test(observedFormat)
      ? "carousel"
      : /image|photo|static|single post/.test(observedFormat)
        ? "post"
        : null;
    if (!format) continue;

    const current = grouped.get(format) ?? { viewsTotal: 0, viewsCount: 0, likesTotal: 0, likesCount: 0 };
    if (item.views !== null) {
      current.viewsTotal += item.views * item.viewsSamplePosts;
      current.viewsCount += item.viewsSamplePosts;
    }
    if (item.likes !== null) {
      current.likesTotal += item.likes * item.likesSamplePosts;
      current.likesCount += item.likesSamplePosts;
    }
    grouped.set(format, current);
  }

  const rankByViews = [...grouped.values()].some((item) => item.viewsCount >= 3);
  const candidates = [...grouped.entries()]
    .map(([format, item]) => ({
      format,
      samples: rankByViews ? item.viewsCount : item.likesCount,
      score: rankByViews
        ? item.viewsCount ? item.viewsTotal / item.viewsCount : null
        : item.likesCount ? item.likesTotal / item.likesCount : null,
    }))
    .filter((item): item is { format: "post" | "carousel"; samples: number; score: number } =>
      item.samples >= 3 && item.score !== null
    )
    .sort((left, right) => right.score! - left.score!)
    .slice(0, 2);
  if (!candidates.length) return null;

  const total = getAutopilotPostCount(settings);
  const scoreTotal = candidates.reduce((sum, item) => sum + (item.score || 1), 0);
  const assigned = candidates.map(() => 0);
  const formats: AutopilotFormat[] = [];
  for (let index = 0; index < total; index += 1) {
    const best = candidates.reduce((bestIndex, candidate, candidateIndex) => {
      const target = ((index + 1) * (candidate.score || 1)) / scoreTotal;
      const deficit = target - assigned[candidateIndex]!;
      const bestTarget = ((index + 1) * (candidates[bestIndex]!.score || 1)) / scoreTotal;
      const bestDeficit = bestTarget - assigned[bestIndex]!;
      return deficit > bestDeficit ? candidateIndex : bestIndex;
    }, 0);
    assigned[best]! += 1;
    formats.push(candidates[best]!.format);
  }
  return formats;
}

export function buildAutopilotMarketingBrainGuidance(recommendations: Array<{ title: string; explanation: string }>) {
  const guidance = recommendations
    .map(({ title, explanation }) => `${title.trim()}: ${explanation.trim()}`.slice(0, 360))
    .filter((item) => item.length > 2)
    .slice(0, 6);
  if (!guidance.length) return "";
  return `Current Marketing Brain priorities: ${guidance.join(" | ")}. Use them as evidence-based suggestions, not guaranteed outcomes.`;
}

export function buildAutopilotStrategyGuidance(strategy: unknown, index: number) {
  const strategyRecord = record(strategy);
  const weeklyPlan = Array.isArray(strategyRecord.weeklyPlan) ? strategyRecord.weeklyPlan : [];
  if (!weeklyPlan.length) return "";
  const slot = record(weeklyPlan[index % weeklyPlan.length]);
  const parts = [
    typeof slot.day === "string" ? slot.day : "",
    typeof slot.platform === "string" ? slot.platform : "",
    typeof slot.format === "string" ? slot.format : "",
    typeof slot.objective === "string" ? `Objective: ${slot.objective}` : "",
    typeof slot.pillar === "string" ? `Pillar: ${slot.pillar}` : "",
    typeof slot.topic === "string" ? `Topic: ${slot.topic}` : "",
    typeof slot.creativeBrief === "string" ? `Creative direction: ${slot.creativeBrief}` : "",
  ].filter(Boolean);
  return parts.length ? `Follow this approved brand strategy slot where it fits the requested format: ${parts.join(" · ")}.` : "";
}

async function getAutopilotCompetitorSnapshots(workspaceId: string, brandId: string) {
  return prisma.competitorSnapshot.findMany({
    where: { workspaceId, brandId },
    orderBy: { observedAt: "desc" },
    take: 30,
    select: { analysisJson: true, observedAt: true, observations: true },
  });
}

async function getAutopilotMarketingBrainGuidance(workspaceId: string, brandId: string) {
  const recommendations = await prisma.marketingRecommendation.findMany({
    where: { workspaceId, brandId, status: { in: ["ACTIVE", "ACCEPTED"] } },
    orderBy: { updatedAt: "desc" },
    take: 8,
    select: { title: true, explanation: true },
  });
  return buildAutopilotMarketingBrainGuidance(recommendations);
}

async function getAutopilotApprovedStrategy(workspaceId: string, brandId: string) {
  const strategy = await prisma.brandStrategy.findFirst({
    where: { workspaceId, brandId, status: "APPROVED" },
    select: {
      versions: {
        where: { status: "APPROVED" },
        orderBy: { version: "desc" },
        take: 1,
        select: { strategyJson: true },
      },
    },
  });
  return strategy?.versions[0]?.strategyJson ?? null;
}

function selectedFormats(settings: AutopilotSettings) {
  const remaining = { ...settings.counts };
  const formats: AutopilotFormat[] = [];
  while (formats.length < getAutopilotPostCount(settings)) {
    for (const format of autopilotFormatOptions) {
      if (remaining[format] > 0) {
        formats.push(format);
        remaining[format] -= 1;
      }
    }
  }
  return formats;
}

function savedRunFormats(value: Prisma.JsonValue | null, settings: AutopilotSettings): AutopilotFormat[] | null {
  const saved = record(value).__selectedFormats;
  if (Array.isArray(saved) && saved.length === getAutopilotPostCount(settings) &&
    saved.every((format): format is AutopilotFormat =>
      typeof format === "string" && autopilotFormatOptions.includes(format as AutopilotFormat)
    )) {
    return saved;
  }
  return null;
}

function selectedRunFormats(value: Prisma.JsonValue | null, settings: AutopilotSettings) {
  return savedRunFormats(value, settings) ?? selectedFormats(settings);
}

export function getAutopilotRunProgress(run: {
  status: string;
  contentIds: Prisma.JsonValue | null;
  videoJobIds: Prisma.JsonValue | null;
}) {
  const settings = readSettings(run.contentIds);
  const formats = selectedRunFormats(run.contentIds, settings);
  const contentIds = stringMap(run.contentIds);
  const videoJobIds = stringMap(run.videoJobIds);
  const nextUnfinished = formats.findIndex((_, index) => !contentIds[String(index)]);
  const items = formats.map((format, index) => {
    const key = String(index);
    let status: "QUEUED" | "GENERATING" | "READY" | "RENDERING" | "NEEDS_ATTENTION";
    if (contentIds[key]) {
      status = run.status === "WAITING_FOR_RENDER" && videoJobIds[key] ? "RENDERING" : "READY";
    } else if (run.status === "GENERATING" && index === nextUnfinished) {
      status = "GENERATING";
    } else if (run.status === "FAILED" && index === nextUnfinished) {
      status = "NEEDS_ATTENTION";
    } else {
      status = "QUEUED";
    }
    return { number: index + 1, format, status };
  });
  return {
    total: items.length,
    completed: items.filter((item) => item.status === "READY").length,
    items,
  };
}

function contentIdsWithSettings(contentIds: Record<string, string>, settings: AutopilotSettings, formats?: AutopilotFormat[]): Prisma.InputJsonObject {
  return {
    ...contentIds,
    __settings: settings as unknown as Prisma.InputJsonObject,
    ...(formats ? { __selectedFormats: formats } : {}),
  };
}

function approvalPostIds(value: Prisma.JsonValue | null | undefined) {
  if (!value || Array.isArray(value) || typeof value !== "object") return [];
  const ids = value.__approvalPostIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

export function getAutopilotPostCount(settings: AutopilotSettings) {
  return Object.values(settings.counts).reduce((sum, count) => sum + count, 0);
}

async function internalRequest<T>(brand: BrandContext, userId: string, route: string, body: unknown): Promise<T> {
  const token = jwt.sign({}, env.JWT_ACCESS_SECRET, { subject: userId, expiresIn: "5m" });
  const response = await fetch(`http://127.0.0.1:${env.API_PORT}${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: `pf_access=${token}`,
      "x-workspace-id": brand.workspaceId,
      "x-brand-id": brand.id,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch (error) {
    throw new Error(`Instagram Autopilot received an invalid response from ${route}.`, { cause: error });
  }
  if (!response.ok) {
    const message = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
      ? payload.error
      : `Request failed with status ${response.status}.`;
    const errorId = payload && typeof payload === "object" && "errorId" in payload && typeof payload.errorId === "string"
      ? payload.errorId
      : null;
    if (errorId) {
      throw new Error(`Instagram Autopilot request to ${route} failed with HTTP ${response.status} (error reference ${errorId}). Check the API logs for this reference.`);
    }
    if (message === "An unexpected error occurred.") {
      throw new Error(`Instagram Autopilot request to ${route} failed with HTTP ${response.status}; the API returned no diagnostic reference.`);
    }
    throw new Error(message);
  }
  return payload as T;
}

async function getAutomationUser(workspaceId: string) {
  const owner = await prisma.membership.findFirst({
    where: { workspaceId, role: "OWNER" },
    orderBy: { createdAt: "asc" },
    select: { userId: true },
  });
  if (!owner) throw new Error("This workspace needs an owner account before Instagram Autopilot can run.");
  return owner.userId;
}

async function verifyPrerequisites(brand: BrandContext, settings = defaultInstagramAutopilotSettings) {
  if (!approvalEmailConfigured) {
    throw new Error("Configure SMTP_HOST, SMTP_USER, and SMTP_PASSWORD, or set RESEND_API_KEY and EMAIL_FROM before enabling email approval.");
  }
  if (!isInstagramMediaHostingConfigured()) {
    throw new Error("Configure a public HTTPS API URL and social media encryption key for Instagram media hosting.");
  }
  const account = await prisma.socialAccount.findFirst({
    where: {
      workspaceId: brand.workspaceId,
      provider: "instagram",
      status: "CONNECTED",
      OR: [{ brandId: brand.id }, { brandId: null }],
    },
    select: { id: true },
  });
  if (!account) throw new Error("Connect an Instagram Professional account to this workspace before generating a publishing batch.");
  if (settings.counts["video-product-demo"] + settings.counts["video-avatar"] > 0) {
    if (!env.MAGIC_HOUR_API_KEY) throw new Error("Add MAGIC_HOUR_API_KEY to apps/api/.env before selecting Magic Hour video formats.");
    const images = await prisma.mediaAsset.count({
      where: {
        workspaceId: brand.workspaceId,
        inGallery: true,
        mimeType: { startsWith: "image/" },
        sizeBytes: { lte: BigInt(50 * 1024 * 1024) },
        AND: [
          { OR: [{ fileData: { not: null } }, { storageKey: { startsWith: "s3://" } }, { storageKey: { startsWith: "local://" } }] },
          { OR: [{ brandId: brand.id }, { brandId: null }] },
        ],
      },
    });
    if (!images) throw new Error("Add at least one image to Gallery before selecting Magic Hour video formats.");
  }
}

async function generateStaticContent(
  brand: BrandContext,
  userId: string,
  runId: string,
  index: number,
  format: string,
  batchSize: number,
  campaignGoal: string,
  competitorGuidance: string,
  marketingBrainGuidance: string,
  strategyGuidance: string,
  templateId?: string,
) {
  const priorContent = await prisma.generatedContent.findMany({
    where: {
      workspaceId: brand.workspaceId,
      brandId: brand.id,
      automationKey: { startsWith: `instagram-autopilot:${runId}:content:` },
    },
    orderBy: { createdAt: "asc" },
    take: 12,
    select: { contentJson: true },
  });
  const priorAngles = priorContent.flatMap(({ contentJson }) => {
    if (!contentJson || typeof contentJson !== "object" || Array.isArray(contentJson)) return [];
    const title = typeof contentJson.title === "string" ? contentJson.title : "";
    const idea = typeof contentJson.idea === "string" ? contentJson.idea : "";
    return title || idea ? [`${title}${title && idea ? ": " : ""}${idea}`.slice(0, 180)] : [];
  });
  const idea = [
    `Create one original Instagram ${format} for ${brand.name}. Industry: ${brand.profile?.industry || "not provided"}. Business description: ${brand.profile?.description || "not provided"}.`,
    `Use a distinct angle numbered ${index + 1} of ${batchSize}; avoid repeating the other posts in this batch.`,
    priorAngles.length ? `These posts already exist in this batch; choose a clearly different topic and opening: ${priorAngles.join(" | ")}.` : "",
    brand.profile?.audience ? `Target audience: ${brand.profile.audience}.` : "",
    brand.profile?.products ? `Products or services: ${brand.profile.products}.` : "",
    brand.profile?.offers ? `Current offers: ${brand.profile.offers}.` : "",
    brand.profile?.tone ? `Brand voice: ${brand.profile.tone}.` : "",
    campaignGoal ? `Campaign focus: ${campaignGoal}. Tie the post to this focus only when it fits the business and audience; do not invent offers or claims.` : "",
    competitorGuidance ? `Competitor intelligence: ${competitorGuidance}` : "",
    marketingBrainGuidance ? `Marketing Brain guidance: ${marketingBrainGuidance}` : "",
    strategyGuidance,
    strings(brand.profile?.goals).length ? `Business goals: ${strings(brand.profile?.goals).join(", ")}.` : "",
    "Create content for this business as a service provider, not as one of its customers. Keep every post tied to its listed industry, audience, and services; do not invent discounts, prices, client results, or offers.",
    format === "poster"
      ? "Make a concise service-spotlight poster with one verified benefit, an original visual direction, and a clear inquiry call to action; do not invent an offer."
      : format === "brochure" || format === "flyer"
      ? "Make the brochure or flyer explain this business's actual services to prospective clients with useful, specific sections and a clear inquiry call to action."
      : "For a promotion format without a listed current offer, create a service spotlight with no invented price, discount, deadline, or guarantee.",
  ].filter(Boolean).join(" ");
  const result = await internalRequest<{ items?: Array<{ id?: unknown }> }>(brand, userId, "/api/content/generate", {
    idea,
    formats: [format],
    platforms: ["Instagram"],
    ...(templateId ? { templateId } : {}),
    language: strings(brand.profile?.languages)[0] ?? "English",
    useBrandProfile: true,
    carouselSlideCount: 6,
    automationKey: `instagram-autopilot:${runId}:content:${index}`,
  });
  const id = result.items?.[0]?.id;
  if (typeof id !== "string") throw new Error(`Content generation did not return the saved ${format} draft.`);
  return id;
}

async function generateMagicHourVideo(
  brand: BrandContext,
  userId: string,
  runId: string,
  index: number,
  format: "video-product-demo" | "video-avatar",
  campaignGoal: string,
  competitorGuidance: string,
  marketingBrainGuidance: string,
  strategyGuidance: string,
  videoSettings: AutopilotVideoSettings,
) {
  const sources = await prisma.mediaAsset.findMany({
    where: {
      workspaceId: brand.workspaceId,
      mimeType: { startsWith: "image/" },
      sizeBytes: { lte: BigInt(50 * 1024 * 1024) },
      AND: [
        { OR: [{ fileData: { not: null } }, { storageKey: { startsWith: "s3://" } }, { storageKey: { startsWith: "local://" } }] },
        { OR: [{ brandId: brand.id }, { brandId: null }] },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true },
  });
  if (!sources.length) throw new Error(`Add at least one image to Gallery before generating a Magic Hour ${format === "video-avatar" ? "avatar" : "product demonstration"} video.`);
  const avatar = videoSettings.videoType !== "product-motion";
  const spoken = avatar || videoSettings.narrationEnabled;
  const voiceName = videoSettings.voiceName;
  if (spoken && !voiceName) throw new Error("Choose a Magic Hour voice in the Autopilot video settings before generating videos.");
  const title = avatar ? `${brand.name} Presenter` : `${brand.name} Product Demonstration`;
  const description = [
    brand.profile?.description,
    brand.profile?.industry && `Industry: ${brand.profile.industry}`,
    brand.profile?.audience && `Audience: ${brand.profile.audience}`,
    brand.profile?.products && `Products and services: ${brand.profile.products}`,
    brand.profile?.tone && `Brand voice: ${brand.profile.tone}`,
    campaignGoal && `Campaign focus: ${campaignGoal}`,
    competitorGuidance && `Use competitor research for original strategy only: ${competitorGuidance}`,
    marketingBrainGuidance && `Use these Marketing Brain priorities as guidance, not promised outcomes: ${marketingBrainGuidance}`,
    strategyGuidance,
  ].filter(Boolean).join(". ").slice(0, 1700);
  const spokenScript = [
    `Discover ${brand.name}.`,
    brand.profile?.products || brand.profile?.industry ? `Explore ${brand.profile.products || brand.profile.industry}.` : "",
    brand.profile?.audience ? `Made for ${brand.profile.audience}.` : "",
    brand.profile?.offers ? `${brand.profile.offers}.` : "",
    `Contact ${brand.name} to learn more.`,
  ].filter(Boolean).join(" ");
  const script = spokenScript.split(/\s+/).slice(0, Math.max(8, Math.floor(videoSettings.durationSeconds * 2.8))).join(" ");
  const generated = await internalRequest<{ job?: { id?: unknown }; contentId?: unknown }>(brand, userId, "/api/videos/magic-hour/generate", {
    generationType: avatar ? "talking-photo" : "product-image",
    title: title.slice(0, 120),
    productName: brand.profile?.products ?? brand.name,
    description,
    style: "commercial",
    aspectRatio: "9:16",
    durationSeconds: videoSettings.durationSeconds,
    sourceAssetId: sources[index % sources.length]!.id,
    ...(spoken && avatar ? { script, voiceName } : {}),
    ...(spoken && !avatar ? { narrationMode: "voiceover", voiceoverScript: script, voiceName } : {}),
    avatarStyle: videoSettings.videoType === "animated-avatar" ? "animated" : "realistic",
    musicId: videoSettings.musicId,
    musicStyle: videoSettings.musicStyle,
    language: strings(brand.profile?.languages)[0] ?? "English",
    automationKey: `instagram-autopilot:${runId}:content:${index}`,
  });
  if (typeof generated.contentId !== "string" || typeof generated.job?.id !== "string") throw new Error("Magic Hour did not return a saved video job.");
  return { contentId: generated.contentId, jobId: generated.job.id };
}

async function prepareAssets(run: {
  id: string;
  contentIds: Prisma.JsonValue | null;
  videoJobIds: Prisma.JsonValue | null;
  brand: BrandContext;
}, userId: string) {
  const settings = readSettings(run.contentIds);
  const [competitorSnapshots, marketingBrainGuidance, approvedStrategy] = await Promise.all([
    getAutopilotCompetitorSnapshots(run.brand.workspaceId, run.brand.id),
    getAutopilotMarketingBrainGuidance(run.brand.workspaceId, run.brand.id),
    getAutopilotApprovedStrategy(run.brand.workspaceId, run.brand.id),
  ]);
  const contentIds = stringMap(run.contentIds);
  const savedFormats = savedRunFormats(run.contentIds, settings);
  const hasGeneratedContent = Object.keys(contentIds).length > 0;
  const observations = competitorSnapshots.map((snapshot) => snapshot.observations);
  const formats = savedFormats ??
    (hasGeneratedContent ? null : buildAutopilotCompetitorFormatMix(settings, observations)) ??
    selectedFormats(settings);
  if (formats.length === 0) throw new Error("Choose at least one post format for this Autopilot run.");
  const competitorGuidance = buildAutopilotCompetitorGuidance(
    competitorSnapshots.flatMap((snapshot) => snapshot.analysisJson
      ? [{ analysis: snapshot.analysisJson, observedAt: snapshot.observedAt, observations: snapshot.observations }]
      : []).slice(0, 8),
  );
  const videoJobIds = stringMap(run.videoJobIds);
  if (!savedFormats) {
    await prisma.instagramAutopilotRun.update({
      where: { id: run.id },
      data: { contentIds: contentIdsWithSettings(contentIds, settings, formats) },
    });
  }
  for (const [index, format] of formats.entries()) {
    const key = String(index);
    if (!contentIds[key]) {
      await prisma.instagramAutopilotRun.update({ where: { id: run.id }, data: { lockedAt: new Date() } });
      const strategyGuidance = buildAutopilotStrategyGuidance(approvedStrategy, index);
      if (format === "video-product-demo" || format === "video-avatar") {
        const generated = await generateMagicHourVideo(run.brand, userId, run.id, index, format, settings.campaignGoal, competitorGuidance, marketingBrainGuidance, strategyGuidance, settings.videoSettings);
        contentIds[key] = generated.contentId;
        videoJobIds[key] = generated.jobId;
      } else {
        const templateId = settings.creationMode === "template" ? settings.templateIds[format] : undefined;
        contentIds[key] = await generateStaticContent(
          run.brand,
          userId,
          run.id,
          index,
          format,
          formats.length,
          settings.campaignGoal,
          competitorGuidance,
          marketingBrainGuidance,
          strategyGuidance,
          templateId,
        );
      }
      await prisma.instagramAutopilotRun.update({
        where: { id: run.id },
        data: { contentIds: contentIdsWithSettings(contentIds, settings, formats), videoJobIds: videoJobIds as Prisma.InputJsonObject, status: "GENERATING", lockedAt: new Date() },
      });
    }
  }
  await prisma.instagramAutopilotRun.update({
    where: { id: run.id },
    data: {
      contentIds: contentIdsWithSettings(contentIds, settings, formats),
      videoJobIds: videoJobIds as Prisma.InputJsonObject,
      status: "WAITING_FOR_RENDER",
      nextAttemptAt: new Date(Date.now() + renderPollIntervalMs),
      lockedAt: null,
      error: null,
    },
  });
}

async function finalizeRun(run: {
  id: string;
  weekStart: Date;
  workspaceId: string;
  brandId: string;
  contentPlanId: string | null;
  contentIds: Prisma.JsonValue | null;
  videoJobIds: Prisma.JsonValue | null;
  brand: BrandContext;
}, userId: string) {
  const settings = readSettings(run.contentIds);
  const formats = selectedRunFormats(run.contentIds, settings);
  const contentIds = stringMap(run.contentIds);
  const videoJobIds = stringMap(run.videoJobIds);
  const missingContent = Array.from({ length: formats.length }, (_, index) => String(index)).some((key) => !contentIds[key]);
  const videoKeys = formats.flatMap((format, index) => format === "video-product-demo" || format === "video-avatar" ? [String(index)] : []);
  if (missingContent) throw new Error("The generated batch is incomplete; the missing items will be retried automatically.");

  const videoIds = videoKeys.map((key) => videoJobIds[key]!);
  const jobs = await prisma.videoRenderJob.findMany({
    where: { id: { in: videoIds }, workspaceId: run.workspaceId, brandId: run.brandId },
    select: { id: true, contentId: true, status: true, error: true },
  });
  const matchingJobs = new Map(jobs.map((job) => [job.id, job]));
  const missingJobKeys = videoKeys.filter((key) => !matchingJobs.has(videoJobIds[key]!) || matchingJobs.get(videoJobIds[key]!)!.contentId !== contentIds[key]);
  if (missingJobKeys.length) throw new Error(`A Magic Hour render for item ${Number(missingJobKeys[0]) + 1} is unavailable.`);
  if (jobs.some((job) => job.status === "FAILED" || job.status === "CANCELLED")) {
    throw new Error(jobs.find((job) => job.status === "FAILED" || job.status === "CANCELLED")?.error ?? "A Reel could not be rendered.");
  }
  if (jobs.length !== videoKeys.length || jobs.some((job) => job.status !== "SUCCEEDED")) {
    await prisma.instagramAutopilotRun.update({
      where: { id: run.id },
      data: { status: "WAITING_FOR_RENDER", lockedAt: null, nextAttemptAt: new Date(Date.now() + renderPollIntervalMs), error: null },
    });
    return;
  }

  const slots = createInstagramAutopilotSchedule(new Date(), run.brand.timezone, formats.length, settings.days);
  const items = formats.map((format, index) => {
    const contentId = contentIds[String(index)];
    if (!contentId) throw new Error(`The generated batch is missing content item ${index + 1}.`);
    const videoJobId = videoJobIds[String(index)];
    if ((format === "video-product-demo" || format === "video-avatar") && !videoJobId) throw new Error(`The generated batch is missing Magic Hour render ${index + 1}.`);
    const platform = format === "linkedin-banner" ? "LinkedIn" : format === "facebook-cover" ? "Facebook" : "Instagram";
    return {
      contentId,
      format: format.startsWith("video-") ? "video" : format,
      ...(videoJobId ? { videoJobId } : {}),
      scheduledAt: slots[index]!.toISOString(),
      platforms: [platform],
    };
  });
  const startsAt = slots[0]!;
  const endsAt = slots[slots.length - 1]!;
  const planName = `Instagram Autopilot ${run.weekStart.toISOString().slice(0, 10)} ${run.id}`;
  let planId = run.contentPlanId;
  if (!planId) {
    const existing = await prisma.contentPlan.findFirst({
      where: { workspaceId: run.workspaceId, brandId: run.brandId, name: planName },
      select: { id: true, status: true },
    });
    if (existing) planId = existing.id;
    else {
      const profile = await prisma.companyProfile.findFirst({
        where: { workspaceId: run.workspaceId, brandId: run.brandId },
        select: { audience: true, goals: true },
      });
      const created = await internalRequest<{ plan?: { id?: unknown } }>(run.brand, userId, "/api/content-plans", {
        name: planName,
        goal: strings(profile?.goals)[0] ?? "Consistent Instagram growth and engagement",
        audience: profile?.audience ?? "",
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        platforms: ["Instagram"],
        items,
      });
      if (typeof created.plan?.id !== "string") throw new Error("The weekly Instagram content plan was not saved.");
      planId = created.plan.id;
    }
    await prisma.instagramAutopilotRun.update({
      where: { id: run.id },
      data: { contentPlanId: planId },
    });
  }

  const plan = await prisma.contentPlan.findFirst({
    where: { id: planId, workspaceId: run.workspaceId },
    select: { status: true, planJson: true },
  });
  if (!plan) throw new Error("The saved weekly content plan is no longer available.");
  let postIds = approvalPostIds(run.contentIds);
  if (plan.status !== "IN_REVIEW" && plan.status !== "SCHEDULED") {
    const planJson = plan.planJson;
    if (planJson && typeof planJson === "object" && !Array.isArray(planJson) && Array.isArray(planJson.items)) {
      const items = planJson.items.map((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item) || item.format !== "video" || typeof item.contentId !== "string") return item;
        const key = videoKeys.find((candidate) => contentIds[candidate] === item.contentId);
        const videoJobId = key ? videoJobIds[key] : undefined;
        return videoJobId ? { ...item, videoJobId } : item;
      });
      await prisma.contentPlan.update({
        where: { id: planId },
        data: { planJson: { ...planJson, items } as Prisma.InputJsonObject },
      });
    }
    const execution = await internalRequest<{ postIds?: string[] }>(run.brand, userId, `/api/content-plans/${encodeURIComponent(planId)}/execute`, { mode: "approval" });
    postIds = execution.postIds ?? [];
    await prisma.instagramAutopilotRun.update({
      where: { id: run.id },
      data: { contentIds: { ...(run.contentIds && typeof run.contentIds === "object" && !Array.isArray(run.contentIds) ? run.contentIds : {}), __approvalPostIds: postIds } as Prisma.InputJsonObject },
    });
  }
  const emailSent = postIds.length ? await sendAutopilotApprovalEmail(run.workspaceId, postIds) : true;
  if (!emailSent && postIds.length) console.error("Instagram Autopilot batch completed but the immediate approval email could not be delivered; it will retry.", { runId: run.id, planId });
  await prisma.instagramAutopilotRun.update({
    where: { id: run.id },
    data: { status: "IN_REVIEW", lockedAt: null, nextAttemptAt: emailSent ? null : new Date(Date.now() + retryIntervalMs), completedAt: new Date(), error: null },
  });
}

async function retryAutopilotApprovalEmails(now: Date) {
  const runs = await prisma.instagramAutopilotRun.findMany({
    where: { status: "IN_REVIEW", nextAttemptAt: { lte: now } },
    orderBy: { nextAttemptAt: "asc" },
    take: 10,
    select: { id: true, workspaceId: true, contentIds: true },
  });
  for (const run of runs) {
    const postIds = approvalPostIds(run.contentIds);
    const sent = postIds.length ? await sendAutopilotApprovalEmail(run.workspaceId, postIds) : true;
    await prisma.instagramAutopilotRun.update({
      where: { id: run.id },
      data: { nextAttemptAt: sent ? null : new Date(now.getTime() + retryIntervalMs) },
    });
  }
}

async function failRun(runId: string, brandId: string, attempts: number, error: unknown) {
  const message = error instanceof Error ? error.message : "Instagram Autopilot could not complete this batch.";
  const retryAt = attempts < 3 ? new Date(Date.now() + retryIntervalMs) : null;
  await prisma.instagramAutopilotRun.update({
    where: { id: runId },
    data: {
      status: "FAILED",
      error: message,
      lockedAt: null,
      nextAttemptAt: retryAt,
    },
  });
  console.error("Instagram Autopilot batch failed.", { runId, brandId, attempt: attempts, message });
}

async function queueDueProfiles(now: Date) {
  const profiles = await prisma.companyProfile.findMany({
    where: {
      instagramAutopilotEnabled: true,
      OR: [{ instagramAutopilotNextRunAt: null }, { instagramAutopilotNextRunAt: { lte: now } }],
    },
    take: 10,
    select: {
      id: true,
      brandId: true,
      workspaceId: true,
      instagramAutopilotNextRunAt: true,
      instagramAutopilotSettings: true,
      industry: true,
      products: true,
      audience: true,
      tone: true,
      goals: true,
      brand: { select: { name: true, timezone: true, kit: { select: { colors: true, fonts: true } } } },
    },
  });
  for (const profile of profiles) {
    const hasColors = Array.isArray(profile.brand.kit?.colors) && profile.brand.kit.colors.some((color) => typeof color === "string" && /^#[\da-f]{6}$/i.test(color));
    const hasFonts = Array.isArray(profile.brand.kit?.fonts) && profile.brand.kit.fonts.some((font) => typeof font === "string" && font.trim());
    const goals = strings(profile.goals);
    const [account, workspace, owner, centralOwner] = await Promise.all([
      prisma.socialAccount.findFirst({ where: { workspaceId: profile.workspaceId, brandId: profile.brandId, provider: "instagram", status: "CONNECTED" }, select: { id: true } }),
      prisma.workspace.findUnique({ where: { id: profile.workspaceId }, select: { trialEndsAt: true, subscription: { select: { status: true } }, billingWorkspace: { select: { trialEndsAt: true, subscription: { select: { status: true } } } } } }),
      prisma.membership.findFirst({ where: { workspaceId: profile.workspaceId, role: "OWNER" }, select: { id: true } }),
      centralPrisma.membership.findFirst({
        where: { workspaceId: profile.workspaceId, role: "OWNER" },
        select: {
          user: { select: { email: true } },
          workspace: { select: { billingWorkspaceId: true } },
        },
      }),
    ]);
    const subscriptionStatus = workspace?.billingWorkspace?.subscription?.status ?? workspace?.subscription?.status;
    const trialEndsAt = workspace?.billingWorkspace?.trialEndsAt ?? workspace?.trialEndsAt;
    const trialExempt = centralOwner ? isCreatorWorkspaceExempt({
      userEmail: centralOwner.user.email,
      superAdminEmail: env.SUPER_ADMIN_EMAIL,
      role: "OWNER",
      billingWorkspaceId: centralOwner.workspace.billingWorkspaceId,
      workspaceId: profile.workspaceId,
      creatorWorkspaceId: env.CREATOR_WORKSPACE_ID,
    }) : false;
    const canWrite = canWriteWorkspace(subscriptionStatus ?? null, trialEndsAt ?? new Date(0), trialExempt, now);
    // Wait until all required inputs and delivery channels are ready. Keeping the due date
    // unchanged lets the worker pick this brand up as soon as setup is complete.
    if (!profile.brand.name.trim() || !profile.industry?.trim() || !profile.products?.trim() || !profile.audience?.trim() ||
      !profile.tone?.trim() || !goals.length || !hasColors || !hasFonts || !account || !owner || !canWrite ||
      !approvalEmailConfigured || !isInstagramMediaHostingConfigured() ||
      !cloudflareAiConfigured && !env.GROQ_API_KEY && !env.OPENAI_API_KEY) continue;
    const weekStart = profile.instagramAutopilotNextRunAt ?? now;
    const scheduleSettings = readAutopilotScheduleSettings(profile.instagramAutopilotSettings);
    const runSettings = getAutopilotWeeklyRunSettings(scheduleSettings);
    const run = await prisma.instagramAutopilotRun.upsert({
      where: { brandId_weekStart: { brandId: profile.brandId, weekStart } },
      create: {
        workspaceId: profile.workspaceId,
        brandId: profile.brandId,
        weekStart,
        contentIds: contentIdsWithSettings({}, runSettings),
      },
      update: {},
      select: { id: true },
    });
    const advanced = await prisma.companyProfile.updateMany({
      where: {
        id: profile.id,
        instagramAutopilotEnabled: true,
        ...(profile.instagramAutopilotNextRunAt
          ? { instagramAutopilotNextRunAt: profile.instagramAutopilotNextRunAt }
          : { instagramAutopilotNextRunAt: null }),
      },
      data: { instagramAutopilotNextRunAt: getNextWeeklyAutopilotRunAt(now, profile.brand.timezone, scheduleSettings.weekday, scheduleSettings.time) },
    });
    if (advanced.count === 0) continue;
    console.info("Instagram Autopilot queued a weekly batch.", { brandId: profile.brandId, runId: run.id });
  }
}

async function recoverStaleLocks(now: Date) {
  await prisma.instagramAutopilotRun.updateMany({
    where: { status: "GENERATING", lockedAt: { lt: new Date(now.getTime() - staleLockMs) } },
    data: { status: "QUEUED", lockedAt: null, nextAttemptAt: null },
  });
}

async function processDueRuns(now: Date) {
  const runs = await prisma.instagramAutopilotRun.findMany({
    where: {
      OR: [
        { status: "QUEUED", OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { status: "WAITING_FOR_RENDER", nextAttemptAt: { lte: now } },
        { status: "FAILED", nextAttemptAt: { lte: now } },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: 5,
    include: {
      brand: {
        select: {
          id: true,
          workspaceId: true,
          name: true,
          timezone: true,
          profile: { select: { industry: true, description: true, products: true, offers: true, tone: true, goals: true, audience: true, languages: true } },
        },
      },
    },
  });
  for (const run of runs) {
    const lock = await prisma.instagramAutopilotRun.updateMany({
      where: {
        id: run.id,
        lockedAt: null,
        OR: [
          { status: "QUEUED", OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
          { status: "WAITING_FOR_RENDER", nextAttemptAt: { lte: now } },
          { status: "FAILED", nextAttemptAt: { lte: now }, attempts: { lt: 3 } },
        ],
      },
      data: {
        status: "GENERATING",
        lockedAt: now,
        ...(run.status !== "WAITING_FOR_RENDER" ? { attempts: { increment: 1 } } : {}),
        nextAttemptAt: null,
      },
    });
    if (lock.count === 0) continue;
    const attempts = run.status === "WAITING_FOR_RENDER" ? run.attempts : run.attempts + 1;
    try {
      await verifyPrerequisites(run.brand, readSettings(run.contentIds));
      const userId = await getAutomationUser(run.workspaceId);
      if (run.status !== "WAITING_FOR_RENDER") {
        await prepareAssets(run, userId);
      } else {
        await finalizeRun(run, userId);
      }
      const latest = await prisma.instagramAutopilotRun.findUnique({
        where: { id: run.id },
        select: { status: true },
      });
      if (latest?.status === "WAITING_FOR_RENDER") continue;
      if (latest?.status === "GENERATING") {
        const refreshed = await prisma.instagramAutopilotRun.findUniqueOrThrow({
          where: { id: run.id },
          select: { id: true, weekStart: true, workspaceId: true, brandId: true, contentPlanId: true, contentIds: true, videoJobIds: true },
        });
        await finalizeRun({ ...refreshed, brand: run.brand }, userId);
      }
    } catch (error) {
      await failRun(run.id, run.brandId, attempts, error);
    }
  }
}

export async function runInstagramAutopilot(now = new Date()) {
  if (workerRunning) return;
  workerRunning = true;
  try {
    await retryAutopilotApprovalEmails(now);
    await recoverStaleLocks(now);
    await queueDueProfiles(now);
    await processDueRuns(now);
  } finally {
    workerRunning = false;
  }
}
