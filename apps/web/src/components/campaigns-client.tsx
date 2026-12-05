"use client";

import Link from "next/link";
import { CalendarDays, MoreHorizontal, Plus, Search } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { platformSpecs } from "@united-technologies/shared/platform-specs";
import type { DesignDocument } from "@united-technologies/shared/design-document";
import { apiRequest } from "@/lib/api";
import { DesignDocumentPreview } from "@/components/design-document-preview";
import { CompactSelect } from "@/components/compact-select";

const platforms = Object.keys(platformSpecs);
const campaignObjectives = [
  "Brand Awareness",
  "Audience Growth",
  "Lead Generation",
  "Sales & Conversions",
  "Product/Service Launch",
  "Website Traffic",
  "Engagement & Community Building",
  "Event Promotion",
  "Customer Retention",
  "Re-engagement",
  "Upselling & Cross-selling",
  "Referral Generation",
  "Seasonal/Promotional Campaign",
] as const;
const campaignFormats = [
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
] as const;
type CampaignFormat = (typeof campaignFormats)[number];
const formatLabels: Record<CampaignFormat, string> = {
  post: "Social post",
  carousel: "Carousel",
  story: "Story",
  poster: "Poster",
  brochure: "Brochure",
  flyer: "Flyer",
  thumbnail: "Thumbnail",
  video: "Video script",
  "linkedin-banner": "LinkedIn banner",
  "pinterest-pin": "Pinterest pin",
  "facebook-cover": "Facebook cover",
  "business-card": "Business card",
  "festival-greeting": "Festival greeting",
};

type CampaignConcept = {
  name: string;
  idea: string;
  rationale: string;
  audienceFit: number;
  originality: number;
  feasibility: number;
  potentialImpact: number;
  risks: string[];
};
type CampaignTask = {
  title: string;
  description: string;
  priority: "high" | "medium" | "low";
  dueDay: number;
  dependsOn: string[];
  status: "NOT_STARTED" | "IN_PROGRESS" | "DONE" | "BLOCKED";
  assignee: string;
  deliverable: string;
};
type TeamMember = { id: string; name: string; email: string };
type CampaignStrategy = {
  concepts: CampaignConcept[];
  recommendedConcept: string;
  audience: {
    idealCustomerProfile: string;
    demographics: string;
    interestsAndBehaviors: string[];
    motivations: string[];
    painPoints: string[];
    objections: string[];
    buyingTriggers: string[];
    contentPreferences: string[];
    awarenessLevel: string;
    journeyStage: string;
    segments: Array<{ name: string; description: string; intent: "high" | "medium" | "low"; message: string }>;
    decisionFactors: string[];
  };
  positioning: {
    coreMessage: string;
    uniqueSellingProposition: string;
    valueProposition: string;
    differentiation: string;
    narrative: string;
    theme: string;
    visualDirection: string;
    tone: string;
    offer: { recommendation: string; confirmationRequired: boolean; safeguard: string };
    hooks: string[];
    primaryCta: string;
    secondaryCta: string;
    contentPillars: Array<{ name: string; purpose: string }>;
  };
  channelStrategy: Array<{ platform: string; role: string; format: string; frequency: string; distribution: string; paidApproach: "organic" | "optional-paid-test"; reason: string }>;
  funnel: Array<{ stage: "Awareness" | "Consideration" | "Conversion" | "Retention"; purpose: string; contentApproach: string; callToAction: string }>;
  timeline: Array<{ phase: string; startDay: number; endDay: number; objective: string }>;
  contentSequence: Array<{ day: number; phase: string; funnelStage: string; pillar: string; topic: string; hook: string; callToAction: string }>;
  tasks: Array<{ title: string; description: string; priority: "high" | "medium" | "low"; dueDay: number; dependsOn: string[] }>;
  paidMedia: { recommended: boolean; rationale: string; lowBudgetTest: string; balanced: string; scaleOption: string; measurement: string[] };
  experiments: Array<{ variable: string; hypothesis: string; metric: string; duration: string; decisionRule: string }>;
  trackingRecommendations: string[];
  assumptions: string[];
};
type GeneratedItem = {
  id: string;
  contentJson: { title: string; format: string; platforms: string[]; caption: string };
  designs: Array<{ id: string; designJson: { document?: DesignDocument } }>;
};
type CampaignResponse = {
  provider: string;
  usage?: { used: number; limit: number | null };
  designWarnings?: string[];
  items: GeneratedItem[];
};
type CampaignReadiness = {
  score: number;
  ready: boolean;
  checks: Array<{ key: string; label: string; complete: boolean; critical: boolean }>;
  blockers: string[];
};
type PersistedCampaign = {
  id: string;
  brandId: string;
  name: string;
  startsAt: string;
  endsAt: string;
  status: string;
  updatedAt: string;
  planJson?: Record<string, unknown>;
  itemCount: number;
  readiness: CampaignReadiness;
  campaign: {
    objective: string;
    primaryKpi: { metric: string; target: string };
    budget: string;
    dailyBudget?: string;
    spendingTarget?: string;
    durationDays: number;
    formats: CampaignFormat[];
    lifecycle: string;
    provider: string;
    campaignType?: string;
    timezone?: string;
    audienceDemographics?: string;
    targetLocation?: string;
    audienceInterests?: string[];
    customerSegment?: string;
    targetLanguage?: string;
    strategy: CampaignStrategy;
    tasks: CampaignTask[];
    analyticsAvailable: boolean;
    research: { limitations: string[]; externalResearchConnected: boolean };
  };
};
type ContentPlanResponse = {
  campaign: PersistedCampaign;
};
type CampaignDetailResponse = ContentPlanResponse & { items: GeneratedItem[]; publisherCapabilities: PublisherCapabilities };
type CampaignAnalytics = {
  campaignId: string;
  campaignName: string;
  dataStatus: "CONNECTED_SNAPSHOTS" | "NO_CONNECTED_SNAPSHOTS";
  overview: Record<string, number>;
  supportedMetrics: string[];
  unavailableMetrics: string[];
  platformComparison: Array<{ platform: string; metrics: Record<string, number> }>;
  posts: Array<{ id: string; title: string | null; status: string; scheduledAt: string | null; platforms: string[]; capturedAt: string | null; metrics: Record<string, number>; metricsAvailable: boolean }>;
  recommendations: string[];
  limitations: string[];
};
type PublisherCapabilities = {
  instagramConnected: boolean;
  instagramLivePublishingIntegrated: boolean;
  facebookConnected: boolean;
  facebookLivePublishingIntegrated: boolean;
  otherSelectedPlatformsAreDraftOnly: string[];
};
type CampaignRunInput = {
  name: string;
  objective: (typeof campaignObjectives)[number];
  goal: string;
  audience: string;
  ageGroup: string;
  gender: string;
  targetLocation: string;
  audienceInterests: string[];
  customerSegment: string;
  targetLanguage: string;
  primaryKpi: string;
  primaryTarget: string;
  budget: string;
  dailyBudget: string;
  spendingTarget: string;
  campaignType: string;
  timezone: string;
  formats: CampaignFormat[];
  platforms: string[];
  startDate: string;
  durationDays: number;
};
type CampaignGenerationContext = CampaignRunInput & {
  campaignId: string;
  strategy: CampaignStrategy;
  publisherCapabilities: PublisherCapabilities;
};

const defaultKpi: Record<string, string> = {
  "Brand Awareness": "Reach",
  "Audience Growth": "New followers",
  "Lead Generation": "Qualified leads",
  "Sales & Conversions": "Conversions",
  "Product/Service Launch": "Qualified launch actions",
  "Website Traffic": "Website sessions",
  "Engagement & Community Building": "Meaningful engagements",
  "Event Promotion": "Registrations",
  "Customer Retention": "Repeat purchases",
  "Re-engagement": "Reactivated customers",
  "Upselling & Cross-selling": "Upsell conversions",
  "Referral Generation": "Qualified referrals",
  "Seasonal and Local Moments": "Reach",
};

function localDateOffset(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

type CampaignMoment = { title: string; date: Date; angle: string; outcome: string };

function localDateValue(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function parseAudienceDemographics(value: string) {
  const ageGroup = value.match(/(?:^|[;\n])\s*Age group:\s*([^;\n]*)/i)?.[1]?.trim() ?? "";
  const gender = value.match(/(?:^|[;\n])\s*Gender:\s*([^;\n]*)/i)?.[1]?.trim() ?? "";
  return {
    ageGroup: ageGroup || (!gender ? value.trim() : ""),
    gender,
  };
}

function formatAudienceDemographics(ageGroup: string, gender: string) {
  return [
    ageGroup.trim() ? `Age group: ${ageGroup.trim()}` : "",
    gender.trim() ? `Gender: ${gender.trim()}` : "",
  ].filter(Boolean).join("; ");
}

function buildCampaignAudience(input: Pick<CampaignRunInput, "audience" | "ageGroup" | "gender" | "targetLocation" | "audienceInterests" | "customerSegment" | "targetLanguage">) {
  const targeting = [
    input.ageGroup.trim() ? `Age group: ${input.ageGroup.trim()}` : "",
    input.gender.trim() ? `Gender: ${input.gender.trim()}` : "",
    input.targetLocation.trim() ? `Location: ${input.targetLocation.trim()}` : "",
    input.audienceInterests.length ? `Interests: ${input.audienceInterests.join(", ")}` : "",
    input.customerSegment.trim() ? `Audience segment: ${input.customerSegment.trim()}` : "",
    input.targetLanguage.trim() ? `Language: ${input.targetLanguage.trim()}` : "",
  ].filter(Boolean);
  return [input.audience.trim(), ...(targeting.length ? ["Targeting details:", ...targeting] : [])].filter(Boolean).join("\n");
}

function parseCampaignAudience(value: string) {
  const lines = value.split("\n");
  const markerIndex = lines.indexOf("Targeting details:");
  if (markerIndex < 0) return { audience: value, ageGroup: "", gender: "", location: "", interests: [], customerSegment: "", language: "" };
  const targeting = lines.slice(markerIndex + 1);
  const valueFor = (label: string) => targeting.find((line) => line.startsWith(`${label}:`))?.slice(label.length + 1).trim() ?? "";
  return {
    audience: lines.slice(0, markerIndex).join("\n").trim(),
    ageGroup: valueFor("Age group"),
    gender: valueFor("Gender"),
    location: valueFor("Location"),
    interests: valueFor("Interests").split(",").map((item) => item.trim()).filter(Boolean),
    customerSegment: valueFor("Audience segment"),
    language: valueFor("Language"),
  };
}

function occasionCampaignStartDate(occasionDate: string, offset: number, durationDays: number) {
  const start = new Date(`${occasionDate}T12:00:00`);
  start.setDate(start.getDate() + offset - Math.min(7, durationDays - 1));
  return localDateValue(start < new Date() ? new Date(Date.now() + 86_400_000) : start);
}

function upcomingCampaignMoments(country: string, industry: string): CampaignMoment[] {
  const now = new Date();
  const year = now.getFullYear();
  const india = /india/i.test(country);
  const dates = [
    { month: 0, day: 1, title: "New Year", angle: "Share a fresh start tied to real services", outcome: "Brand recall and saves" },
    { month: 1, day: 14, title: "Valentine’s Day", angle: "Show a thoughtful way customers can enjoy or share your service", outcome: "Shares and discovery" },
    { month: 2, day: 8, title: "International Women’s Day", angle: "Recognize people and stories connected to your community", outcome: "Meaningful engagement" },
    { month: 5, day: 5, title: "World Environment Day", angle: "Explain a verified sustainability practice, if your business has one", outcome: "Trust and saves" },
    { month: 5, day: 21, title: "International Yoga Day", angle: "Create a calm, useful moment that fits your audience", outcome: "Reach and engagement" },
    { month: 8, day: 27, title: "World Tourism Day", angle: "Show how your local experience fits into a day out", outcome: "Local discovery" },
    { month: 9, day: 16, title: "World Food Day", angle: "Tell the story behind an ingredient, dish, or food tradition", outcome: "Saves and profile visits" },
    { month: 11, day: 25, title: "Christmas", angle: "Share a warm seasonal brand story without inventing a promotion", outcome: "Brand recall and shares" },
  ];
  if (india) dates.push(
    { month: 0, day: 26, title: "India · Republic Day", angle: "Celebrate local culture through a verified team or menu story", outcome: "Community engagement" },
    { month: 7, day: 15, title: "India · Independence Day", angle: "Connect a local tradition or regional ingredient to your brand", outcome: "Reach and shares" },
    { month: 9, day: 2, title: "India · Gandhi Jayanti", angle: "Share a thoughtful message grounded in actual business practices", outcome: "Brand trust" },
    { month: 10, day: 14, title: "India · Children’s Day", angle: "Show a family-friendly experience only if it reflects your service", outcome: "Saves and local discovery" },
  );
  const moments = dates.flatMap((item) => [year, year + 1].map((eventYear) => ({ ...item, date: new Date(eventYear, item.month, item.day, 12) })))
    .filter((item) => item.date.getTime() > now.getTime() && item.date.getTime() < now.getTime() + 121 * 86_400_000)
    .map((item) => ({ title: item.title, angle: item.angle, outcome: item.outcome, date: item.date }));
  for (const eventYear of [year, year + 1]) {
    const thanksgiving = new Date(eventYear, 10, 1, 12);
    thanksgiving.setDate(1 + ((4 - thanksgiving.getDay() + 7) % 7) + 21);
    const blackFriday = new Date(thanksgiving);
    blackFriday.setDate(thanksgiving.getDate() + 1);
    if (blackFriday > now && blackFriday.getTime() < now.getTime() + 121 * 86_400_000) {
      moments.push({ title: "Black Friday", date: blackFriday, angle: "Share a clear, accurate offer with its terms and end date", outcome: "Offer discovery and conversions" });
    }
  }
  if (india) {
    const regionalDates = [
      { year: 2026, month: 0, day: 14, title: "Pongal / Makar Sankranti" },
      { year: 2027, month: 0, day: 15, title: "Pongal / Makar Sankranti" },
      { year: 2026, month: 10, day: 8, title: "Diwali" },
      { year: 2027, month: 9, day: 29, title: "Diwali" },
    ];
    for (const event of regionalDates) {
      const eventDate = new Date(event.year, event.month, event.day, 12);
      if (eventDate > now && eventDate.getTime() < now.getTime() + 121 * 86_400_000) {
        moments.push({ title: event.title, date: eventDate, angle: "Use local cultural context and only make claims or offers approved by your brand", outcome: "Relevant community engagement" });
      }
    }
  }
  const season = india
    ? now.getMonth() >= 2 && now.getMonth() <= 5 ? "Summer" : now.getMonth() >= 5 && now.getMonth() <= 8 ? "Monsoon" : "Winter"
    : now.getMonth() >= 2 && now.getMonth() <= 4 ? "Spring" : now.getMonth() >= 5 && now.getMonth() <= 7 ? "Summer" : now.getMonth() >= 8 && now.getMonth() <= 10 ? "Autumn" : "Winter";
  moments.push({ title: `${season} · ${industry || "brand"} stories`, date: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7, 12), angle: `Create useful ${season.toLowerCase()} content around real services, ingredients, and customer needs`, outcome: "Sustained seasonal relevance" });
  return moments.sort((a, b) => a.date.getTime() - b.date.getTime()).slice(0, 4);
}

function createDateRange(startDate: string, durationDays: number) {
  const start = new Date(`${startDate}T09:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + durationDays - 1);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function dateInputValue(value: string) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function campaignErrorSummary(message: string) {
  if (/groq.{0,80}(?:429|rate limit|quota)|(?:429|rate limit|quota).{0,80}groq/i.test(message)) {
    return "Groq is rate-limited or its quota may be exhausted. Check Groq usage and rate limits, wait for the limit to reset, or configure another available AI provider. Any campaign assets already generated are saved.";
  }
  if (/cloudflare workers ai.{0,80}(?:429|rate limit|quota)|(?:429|rate limit|quota).{0,80}cloudflare workers ai/i.test(message)) {
    return "Cloudflare Workers AI is rate-limited or its quota may be exhausted. Check Workers AI usage, wait for the limit to reset, or configure another available AI provider. Any campaign assets already generated are saved.";
  }
  if (/HTTP 413|request entity too large|payload too large/i.test(message)) {
    return "The AI provider rejected the request as too large. Campaign generation now skips redundant workspace history; try again. If this continues, the configured provider may have a lower request limit.";
  }
  if (/Cloudflare Workers AI could not be reached/i.test(message)) {
    return "Cloudflare Workers AI could not be reached, and the fallback did not return a complete strategy. Check provider connectivity or try again.";
  }
  if (/\b(429|503)\b|high demand|rate limit|temporarily unavailable/i.test(message)) {
    return "The configured AI providers are busy or temporarily unavailable. Try again shortly.";
  }
  if (/platformCaptions|platform captions|invalid content twice/i.test(message)) {
    return "The AI returned channel captions in an unsupported format. Assets already saved are preserved; continue generation to retry the remaining drafts.";
  }
  if (/invalid_type|invalid input|expected (array|number|string)|schema/i.test(message)) {
    return "The generated response could not be used. Try again; if it keeps happening, review the technical details.";
  }
  return message.length > 240 ? `${message.slice(0, 240).trimEnd()}…` : message;
}

function downloadCampaign(campaign: PersistedCampaign) {
  const blob = new Blob([JSON.stringify(campaign, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${campaign.name.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-|-$/g, "") || "campaign"}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function CampaignsClient() {
  const automaticRunStarted = useRef(false);
  const automaticRunRef = useRef<(input: CampaignRunInput) => void>(() => undefined);
  const campaignOpenInFlight = useRef(false);
  const [name, setName] = useState("");
  const [objective, setObjective] = useState<(typeof campaignObjectives)[number]>("Brand Awareness");
  const [goal, setGoal] = useState("");
  const [audience, setAudience] = useState("");
  const [ageGroup, setAgeGroup] = useState("");
  const [gender, setGender] = useState("");
  const [targetLocation, setTargetLocation] = useState("");
  const [audienceInterests, setAudienceInterests] = useState("");
  const [customerSegment, setCustomerSegment] = useState("");
  const [targetLanguage, setTargetLanguage] = useState("");
  const [primaryKpi, setPrimaryKpi] = useState("Reach");
  const [primaryTarget, setPrimaryTarget] = useState("Compare with the previous 14-day period");
  const [budget, setBudget] = useState("");
  const [dailyBudget, setDailyBudget] = useState("");
  const [spendingTarget, setSpendingTarget] = useState("");
  const [campaignType, setCampaignType] = useState("");
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [formats, setFormats] = useState<CampaignFormat[]>(["post", "carousel", "story", "poster", "brochure", "flyer"]);
  const [selectedPlatforms, setSelectedPlatforms] = useState(["Instagram", "LinkedIn"]);
  const [startDate, setStartDate] = useState(() => localDateOffset(1));
  const [occasionDate, setOccasionDate] = useState("");
  const [occasionOffset, setOccasionOffset] = useState(-2);
  const [durationDays, setDurationDays] = useState(14);
  const [campaignId, setCampaignId] = useState("");
  const [campaignLifecycle, setCampaignLifecycle] = useState("");
  const [approvalQueuedCampaignId, setApprovalQueuedCampaignId] = useState("");
  const [publisherCapabilities, setPublisherCapabilities] = useState<PublisherCapabilities | null>(null);
  const [strategy, setStrategy] = useState<CampaignStrategy | null>(null);
  const [tasks, setTasks] = useState<CampaignTask[]>([]);
  const [readiness, setReadiness] = useState<CampaignReadiness | null>(null);
  const [generated, setGenerated] = useState<CampaignResponse | null>(null);
  const [campaignHistory, setCampaignHistory] = useState<PersistedCampaign[]>([]);
  const [campaignHistoryLoaded, setCampaignHistoryLoaded] = useState(false);
  const [campaignAnalytics, setCampaignAnalytics] = useState<CampaignAnalytics | null>(null);
  const [campaignAnalyticsError, setCampaignAnalyticsError] = useState("");
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatus, setHistoryStatus] = useState("all");
  const [historySort, setHistorySort] = useState("updated");
  const [openCampaignMenuId, setOpenCampaignMenuId] = useState<string | null>(null);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [savedPlan, setSavedPlan] = useState<{ id: string; name: string } | null>(null);
  const [generationProgress, setGenerationProgress] = useState(0);
  const [showAllDays, setShowAllDays] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deletingCampaignId, setDeletingCampaignId] = useState("");
  const [openingCampaignId, setOpeningCampaignId] = useState("");
  const [savingStrategy, setSavingStrategy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [teamError, setTeamError] = useState("");
  const [aiConfigured, setAiConfigured] = useState(false);
  const [configurationLoaded, setConfigurationLoaded] = useState(false);
  const [configurationError, setConfigurationError] = useState("");
  const [brandMarket, setBrandMarket] = useState({ country: "", industry: "" });

  useEffect(() => {
    if (!openCampaignMenuId) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const menu = event.target.closest("[data-campaign-menu-id]");
      if (menu?.getAttribute("data-campaign-menu-id") !== openCampaignMenuId) setOpenCampaignMenuId(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenCampaignMenuId(null);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openCampaignMenuId]);

  useEffect(() => {
    apiRequest<{ configured: boolean }>("/api/content/configuration")
      .then(({ configured }) => {
        setAiConfigured(configured);
        setConfigurationError("");
      })
      .catch((requestError: unknown) => {
        setAiConfigured(false);
        setConfigurationError(requestError instanceof Error ? requestError.message : "Could not check AI provider configuration.");
      })
      .finally(() => setConfigurationLoaded(true));
    apiRequest<{ brand: { name: string; profile?: { country?: string | null; industry?: string | null; audience?: string | null; goals?: unknown; preferredPlatforms?: unknown } | null } }>("/api/brand-profile")
      .then(({ brand }) => {
        const profile = brand.profile;
        const market = { country: profile?.country ?? "", industry: profile?.industry ?? "" };
        setBrandMarket(market);
        const params = new URLSearchParams(window.location.search);
        const requestedName = params.get("name")?.trim() || "";
        const requestedGoal = params.get("goal")?.trim() || "";
        if (!requestedName && !requestedGoal) return;
        const savedGoals = Array.isArray(profile?.goals)
          ? profile.goals.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
          : [];
        const supportedPlatforms = new Map(platforms.map((platform) => [platform.toLocaleLowerCase(), platform]));
        const preferredPublishingPlatforms = Array.isArray(profile?.preferredPlatforms)
          ? profile.preferredPlatforms
            .filter((value): value is string => typeof value === "string")
            .map((value) => supportedPlatforms.get(value.toLocaleLowerCase()))
            .filter((value): value is string => value === "Instagram" || value === "Facebook")
          : [];
        const audience = profile?.audience?.trim() ?? "";
        const industry = profile?.industry?.trim() || "your industry";
        const goal = requestedGoal || savedGoals[0] ||
          `Build awareness of ${brand.name}'s confirmed ${industry} services with useful, human content for ${audience || "the audience saved in Brand Profile"}. Use only verified brand details and the latest Marketing Brain and competitor guidance.`;
        const automaticInput: CampaignRunInput = {
          name: requestedName || `${brand.name} campaign`,
          objective: "Brand Awareness",
          goal,
          audience,
          ageGroup: "",
          gender: "",
          targetLocation: "",
          audienceInterests: [],
          customerSegment: "",
          targetLanguage: "",
          primaryKpi: "Reach",
          primaryTarget: "Compare reach with the previous 14-day period",
          budget: "",
          dailyBudget: "",
          spendingTarget: "",
          campaignType: "",
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          formats: ["post", "carousel"],
          platforms: [...new Set(preferredPublishingPlatforms)].length
            ? [...new Set(preferredPublishingPlatforms)]
            : ["Instagram"],
          startDate: localDateOffset(1),
          durationDays: 14,
        };
        if (!automaticRunStarted.current) {
          automaticRunStarted.current = true;
          automaticRunRef.current(automaticInput);
        }
      })
      .catch((requestError: unknown) => {
        setBrandMarket({ country: "", industry: "" });
        setError(requestError instanceof Error
          ? `Could not load Brand Profile: ${requestError.message}`
          : "Could not load Brand Profile.");
      });
    apiRequest<{ campaigns: PersistedCampaign[] }>("/api/campaigns")
      .then(({ campaigns }) => {
        setCampaignHistory(campaigns);
        setHistoryError("");
      })
      .catch((requestError: unknown) => setHistoryError(requestError instanceof Error ? requestError.message : "Could not load campaign history."))
      .finally(() => setCampaignHistoryLoaded(true));
    apiRequest<{ members: Array<{ user: TeamMember }> }>("/api/team")
      .then(({ members }) => {
        setTeamMembers(members.map(({ user }) => user));
        setTeamError("");
      })
      .catch((requestError: unknown) => setTeamError(requestError instanceof Error ? requestError.message : "Could not load workspace team members."));
  }, []);

  function toggle<T extends string>(value: T, values: T[], setValues: (next: T[]) => void) {
    setValues(values.includes(value) ? values.filter((item) => item !== value) : [...values, value]);
  }

  function applyCampaignMoment(moment: CampaignMoment) {
    setName(`${moment.title} · ${brandMarket.industry || "Brand"}`);
    setObjective("Brand Awareness");
    setPrimaryKpi("Reach");
    setPrimaryTarget("Compare with the previous 14-day period");
    setGoal(`${moment.angle}. Intended outcome: ${moment.outcome}. Use verified business details only. Do not invent offers, discounts, prices, or claims.`);
    const eventDate = localDateValue(moment.date);
    setOccasionDate(eventDate);
    setStartDate(occasionCampaignStartDate(eventDate, occasionOffset, durationDays));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function refreshHistory() {
    try {
      const { campaigns } = await apiRequest<{ campaigns: PersistedCampaign[] }>("/api/campaigns");
      setCampaignHistory(campaigns);
      setCampaignHistoryLoaded(true);
      setHistoryError("");
    } catch (requestError) {
      setHistoryError(requestError instanceof Error ? requestError.message : "Could not refresh campaign history.");
      return;
    }
  }

  async function createCampaign(event?: FormEvent<HTMLFormElement>, automaticInput?: CampaignRunInput) {
    event?.preventDefault();
    setError("");
    setNotice("");
    const input: CampaignRunInput = automaticInput ?? {
      name,
      objective,
      goal,
      audience,
      ageGroup,
      gender,
      targetLocation,
      audienceInterests: audienceInterests.split(",").map((item) => item.trim()).filter(Boolean),
      customerSegment,
      targetLanguage,
      primaryKpi,
      primaryTarget,
      budget,
      dailyBudget,
      spendingTarget,
      campaignType,
      timezone,
      formats,
      platforms: selectedPlatforms,
      startDate,
      durationDays,
    };
    if (!input.startDate || input.startDate < localDateOffset(1)) {
      setError("Choose a start date beginning tomorrow or later.");
      return;
    }
    if (!input.goal.trim() || !input.primaryTarget.trim() || input.formats.length === 0 || input.platforms.length === 0) {
      setError("Add a campaign brief, measurable KPI target, at least one format, and at least one platform.");
      return;
    }
    if (input.audienceInterests.length > 30 || input.audienceInterests.some((interest) => interest.length > 100)) {
      setError("Enter up to 30 audience interests, with no more than 100 characters each.");
      return;
    }
    const campaignAudience = buildCampaignAudience(input);
    if (campaignAudience.length > 1000) {
      setError("Keep the audience and targeting details under 1,000 characters combined.");
      return;
    }
    setName(input.name);
    setObjective(input.objective);
    setGoal(input.goal);
    setAudience(input.audience);
    setAgeGroup(input.ageGroup);
    setGender(input.gender);
    setTargetLocation(input.targetLocation);
    setAudienceInterests(input.audienceInterests.join(", "));
    setCustomerSegment(input.customerSegment);
    setTargetLanguage(input.targetLanguage);
    setPrimaryKpi(input.primaryKpi);
    setPrimaryTarget(input.primaryTarget);
    setBudget(input.budget);
    setDailyBudget(input.dailyBudget);
    setSpendingTarget(input.spendingTarget);
    setCampaignType(input.campaignType);
    setTimezone(input.timezone);
    setFormats(input.formats);
    setSelectedPlatforms(input.platforms);
    setStartDate(input.startDate);
    setDurationDays(input.durationDays);
    setCampaignId("");
    setCampaignLifecycle("");
    setApprovalQueuedCampaignId("");
    setPublisherCapabilities(null);
    setCampaignAnalytics(null);
    setCampaignAnalyticsError("");
    setCreating(true);
    setGenerated(null);
    setSavedPlan(null);
    setStrategy(null);
    setTasks([]);
    setReadiness(null);
    setGenerationProgress(0);
    setShowAllDays(false);
    try {
      const { start, end } = createDateRange(input.startDate, input.durationDays);
      const result = await apiRequest<{ campaign: PersistedCampaign; publisherCapabilities: PublisherCapabilities }>("/api/campaigns", {
        method: "POST",
        body: JSON.stringify({
          name: input.name.trim(),
          description: input.goal.trim(),
          campaignType: input.campaignType.trim(),
          timezone: input.timezone || "UTC",
          objective: input.objective,
          goal: input.goal.trim(),
          audience: campaignAudience,
          startsAt: start.toISOString(),
          endsAt: end.toISOString(),
          durationDays: input.durationDays,
          platforms: input.platforms,
          formats: input.formats,
          primaryKpi: { metric: input.primaryKpi, target: input.primaryTarget.trim() },
          budget: input.budget.trim(),
          dailyBudget: input.dailyBudget.trim(),
          spendingTarget: input.spendingTarget.trim(),
          audienceDemographics: formatAudienceDemographics(input.ageGroup, input.gender),
          targetLocation: input.targetLocation.trim(),
          audienceInterests: input.audienceInterests,
          customerSegment: input.customerSegment.trim(),
          targetLanguage: input.targetLanguage.trim(),
        }),
      }, { timeoutMs: 5 * 60_000 });
      setCampaignId(result.campaign.id);
      setPublisherCapabilities(result.publisherCapabilities);
      setCampaignLifecycle(result.campaign.campaign.lifecycle);
      setStrategy(result.campaign.campaign.strategy);
      setTasks(result.campaign.campaign.tasks);
      setReadiness(result.campaign.readiness);
      setSavedPlan({ id: result.campaign.id, name: result.campaign.name });
      await refreshHistory();
      setNotice("Strategy saved. Generating the full campaign and preparing scheduled drafts for approval.");
      await generateCampaignAssets({
        ...input,
        audience: campaignAudience,
        campaignId: result.campaign.id,
        strategy: result.campaign.campaign.strategy,
        publisherCapabilities: result.publisherCapabilities,
      });
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not run the campaign.");
    } finally {
      setCreating(false);
    }
  }

  automaticRunRef.current = (input) => { void createCampaign(undefined, input); };

  async function saveStrategy() {
    if (!campaignId || !strategy) return;
    setSavingStrategy(true);
    setError("");
    setNotice("");
    try {
      const updated = await apiRequest<ContentPlanResponse>(`/api/campaigns/${campaignId}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: name.trim() || goal.trim().slice(0, 120),
          strategy,
        }),
      });
      setStrategy(updated.campaign.campaign.strategy);
      setTasks(updated.campaign.campaign.tasks);
      setCampaignLifecycle(updated.campaign.campaign.lifecycle);
      setReadiness(updated.campaign.readiness);
      setSavedPlan({ id: updated.campaign.id, name: updated.campaign.name });
      setNotice("Campaign strategy and your edits are saved.");
      await refreshHistory();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save your strategy edits.");
    } finally {
      setSavingStrategy(false);
    }
  }

  function campaignItems(items: GeneratedItem[], campaignStartDate: string) {
    const start = new Date(`${campaignStartDate}T09:00:00`);
    return items.map((item, index) => {
      const scheduledAt = new Date(start);
      scheduledAt.setDate(start.getDate() + index);
      return {
        contentId: item.id,
        scheduledAt: scheduledAt.toISOString(),
        format: item.contentJson.format,
        platforms: item.contentJson.platforms,
      };
    });
  }

  async function persistItems(context: CampaignGenerationContext, items: GeneratedItem[], lifecycle: "PRODUCTION" | "REVIEW") {
    const updated = await apiRequest<ContentPlanResponse>(`/api/campaigns/${context.campaignId}`, {
      method: "PATCH",
      body: JSON.stringify({ items: campaignItems(items, context.startDate), lifecycle }),
    });
    setCampaignLifecycle(updated.campaign.campaign.lifecycle);
    setReadiness(updated.campaign.readiness);
    setSavedPlan({ id: updated.campaign.id, name: updated.campaign.name });
    return updated;
  }

  async function sendCampaignToApprovals(context: CampaignGenerationContext) {
    if (approvalQueuedCampaignId === context.campaignId) return;
    try {
      const currentCampaign = await apiRequest<CampaignDetailResponse>(`/api/campaigns/${encodeURIComponent(context.campaignId)}`);
      const capabilities = currentCampaign.publisherCapabilities;
      setPublisherCapabilities(capabilities);
      const unsupportedPlatforms = context.platforms.filter((platform) => !["Instagram", "Facebook"].includes(platform));
      if (unsupportedPlatforms.length) {
        setNotice(`Campaign drafts are saved with proposed dates, but ${unsupportedPlatforms.join(", ")} are not connected to the approval publishing workflow. Select Instagram or Facebook to queue posts for approval.`);
        return;
      }
      const missingConnections = [
        ...(context.platforms.includes("Instagram") && !capabilities.instagramConnected ? ["Instagram"] : []),
        ...(context.platforms.includes("Facebook") && !capabilities.facebookConnected ? ["Facebook"] : []),
      ];
      if (missingConnections.length) {
        setNotice(`Campaign drafts are saved with proposed dates, but ${missingConnections.join(" and ")} ${missingConnections.length === 1 ? "is" : "are"} not connected. Connect the account to send posts to approvals.`);
        return;
      }
      const result = await apiRequest<{ created: number }>(`/api/content-plans/${encodeURIComponent(context.campaignId)}/execute`, {
        method: "POST",
        body: JSON.stringify({ mode: "approval" }),
      });
      setApprovalQueuedCampaignId(context.campaignId);
      setNotice(`${result.created} campaign posts are scheduled as drafts and waiting in Post Approvals. They will not publish until approved.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Campaign drafts were saved, but could not be sent to Post Approvals.");
    }
  }

  async function generateCampaignAssets(context: CampaignGenerationContext, resume = false, existingItems: GeneratedItem[] = []) {
    setError("");
    setNotice("");
    const items = resume ? [...existingItems] : [];
    setGenerationProgress(items.length);
    try {
      await persistItems(context, items, "PRODUCTION");
      for (let dayIndex = items.length; dayIndex < context.durationDays; dayIndex += 1) {
        const format = context.formats[dayIndex % context.formats.length]!;
        const sequence = context.strategy.contentSequence[dayIndex];
        if (!sequence) throw new Error(`The strategy is missing its day ${dayIndex + 1} content recommendation.`);
        const concept = context.strategy.concepts.find((item) => item.name === context.strategy.recommendedConcept);
        const healthcareBrand = /health|medical|clinic|hospital|pharma/i.test(brandMarket.industry);
        const dailyBrief = [
          `Campaign objective: ${context.objective}.`,
          `Campaign goal: ${context.goal.trim()}.`,
          `Campaign audience: ${context.strategy.audience.idealCustomerProfile}.`,
          `Recommended concept: ${concept?.name ?? context.strategy.recommendedConcept} - ${concept?.idea ?? ""}.`,
          `Core message: ${context.strategy.positioning.coreMessage}.`,
          `Theme and art direction: ${context.strategy.positioning.theme}; ${context.strategy.positioning.visualDirection}.`,
          "For visual composition, use a real-world scene related to the business: food, service in action, guests, people, ingredients, location, or a credible demonstration rather than an abstract or decorative-only background.",
          `Day ${sequence.day} of ${context.durationDays}; campaign phase: ${sequence.phase}; funnel stage: ${sequence.funnelStage}.`,
          `Content pillar: ${sequence.pillar}. Topic: ${sequence.topic}.`,
          `Use this opening angle: ${sequence.hook}. CTA: ${sequence.callToAction}.`,
          "Write complete, useful copy without an arbitrary word-count cap; respect the selected platform's native maximum and the selected Brand Kit template's layout.",
          "Do not invent or suggest discounts, offers, prices, scarcity, guarantees, or unverified claims. Focus on the supplied brand experience and services.",
          "Make this asset distinct from the other campaign days, specific to the audience, and factually limited to the supplied brand brief. Do not invent testimonials, statistics, discounts, scarcity, guarantees, or product claims.",
          healthcareBrand ? "Use warm, human, empathetic, plain-language healthcare communication. Do not provide diagnosis or treatment advice or invent efficacy, clinical outcomes, patient stories, or testimonials." : "",
        ].join("\n");
        const dailyResponse = await apiRequest<CampaignResponse>("/api/content/generate", {
          method: "POST",
          body: JSON.stringify({
            idea: dailyBrief,
            formats: [format],
            platforms: context.platforms,
            tone: context.strategy.positioning.tone,
            language: "English",
            useBrandProfile: true,
            useBrandTemplate: true,
            useWorkspaceContext: true,
          }),
        });
        items.push(...dailyResponse.items);
        setGenerated((current) => ({
          ...dailyResponse,
          designWarnings: [...(current?.designWarnings ?? []), ...(dailyResponse.designWarnings ?? [])],
          items: [...items],
        }));
        setGenerationProgress(items.length);
        await persistItems(context, items, "PRODUCTION");
      }
      await persistItems(context, items, "REVIEW");
      setNotice(`${items.length} campaign drafts are saved. Preparing their proposed schedule and approval queue.`);
      if (items.length === context.durationDays) await sendCampaignToApprovals(context);
      await refreshHistory();
    } catch (requestError) {
      setError(requestError instanceof Error
        ? items.length
          ? `${items.length} of ${context.durationDays} assets are saved. Continue generation or review the saved partial campaign: ${requestError.message}`
          : requestError.message
        : "Could not generate campaign assets.");
      await refreshHistory();
    }
  }

  async function generateAssets(resume = false) {
    const context = currentGenerationContext();
    if (!context) {
      setError("Load a campaign strategy and publishing status before generating campaign assets.");
      return;
    }
    setCreating(true);
    try {
      await generateCampaignAssets(context, resume, generated?.items ?? []);
    } finally {
      setCreating(false);
    }
  }

  function currentGenerationContext(): CampaignGenerationContext | null {
    if (!campaignId || !strategy || !publisherCapabilities) return null;
    return {
      campaignId,
      strategy,
      publisherCapabilities,
      name,
      objective,
      goal,
      audience: buildCampaignAudience({
        audience,
        ageGroup,
        gender,
        targetLocation,
        audienceInterests: audienceInterests.split(",").map((item) => item.trim()).filter(Boolean),
        customerSegment,
        targetLanguage,
      }),
      ageGroup,
      gender,
      targetLocation,
      audienceInterests: audienceInterests.split(",").map((item) => item.trim()).filter(Boolean),
      customerSegment,
      targetLanguage,
      primaryKpi,
      primaryTarget,
      budget,
      dailyBudget,
      spendingTarget,
      campaignType,
      timezone,
      formats,
      platforms: selectedPlatforms,
      startDate,
      durationDays,
    };
  }

  async function sendCurrentCampaignToApprovals() {
    const context = currentGenerationContext();
    if (!context) {
      setError("Load the campaign and publishing status before sending drafts for approval.");
      return;
    }
    setError("");
    await sendCampaignToApprovals(context);
    await refreshHistory();
  }

  async function savePartialCampaign() {
    const context = currentGenerationContext();
    if (!context || !generated?.items.length) {
      setError("Load a campaign with generated assets before saving a partial campaign.");
      return;
    }
    setError("");
    try {
      await persistItems(context, generated.items, "PRODUCTION");
      setNotice("Generated campaign assets and their proposed dates are saved.");
      await refreshHistory();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save the partial campaign.");
    }
  }

  async function changeLifecycle(lifecycle: string) {
    if (!campaignId) return;
    setError("");
    setNotice("");
    try {
      const updated = await apiRequest<ContentPlanResponse>(`/api/campaigns/${campaignId}`, {
        method: "PATCH",
        body: JSON.stringify({ lifecycle }),
      });
      setCampaignLifecycle(updated.campaign.campaign.lifecycle);
      setReadiness(updated.campaign.readiness);
      setNotice(lifecycle === "PAUSED"
        ? "Campaign paused. Existing drafts and strategy are preserved."
        : "Campaign resumed for review. Approval is required again before the publishing workflow.");
      await refreshHistory();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not update campaign status.");
    }
  }

  async function updateTask(index: number, status: CampaignTask["status"], assignee?: string) {
    if (!campaignId) return;
    setError("");
    try {
      const updated = await apiRequest<ContentPlanResponse>(`/api/campaigns/${campaignId}`, {
        method: "PATCH",
        body: JSON.stringify({ taskUpdates: [{ index, status, ...(assignee !== undefined ? { assignee } : {}) }] }),
      });
      setTasks(updated.campaign.campaign.tasks);
      setReadiness(updated.campaign.readiness);
      await refreshHistory();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not update the campaign task.");
    }
  }

  async function duplicateCampaign(campaign: PersistedCampaign) {
    setError("");
    setNotice("");
    try {
      const { campaign: duplicate } = await apiRequest<{ campaign: PersistedCampaign }>(`/api/campaigns/${campaign.id}/duplicate`, { method: "POST" });
      setNotice(`Created ${duplicate.name}. Its strategy was copied; new assets and dates still need review.`);
      await refreshHistory();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not duplicate this campaign.");
    }
  }

  async function deleteCampaign(campaign: PersistedCampaign) {
    if (!window.confirm(`Delete "${campaign.name}" from Campaign history? The campaign plan will be removed; generated posts and assets will remain in Content.`)) return;
    setHistoryError("");
    setNotice("");
    setDeletingCampaignId(campaign.id);
    try {
      await apiRequest<void>(`/api/campaigns/${encodeURIComponent(campaign.id)}`, { method: "DELETE" });
      setCampaignHistory((history) => history.filter((item) => item.id !== campaign.id));
      if (campaignId === campaign.id) {
        setCampaignId("");
        setCampaignLifecycle("");
        setApprovalQueuedCampaignId("");
        setSavedPlan(null);
        setStrategy(null);
        setTasks([]);
        setReadiness(null);
        setGenerated(null);
        setPublisherCapabilities(null);
        setCampaignAnalytics(null);
        setCampaignAnalyticsError("");
      }
      setNotice(`Removed "${campaign.name}". Generated posts and assets remain in Content.`);
    } catch (requestError) {
      setHistoryError(requestError instanceof Error ? requestError.message : "Could not delete this campaign.");
    } finally {
      setDeletingCampaignId("");
    }
  }

  async function openCampaign(campaign: PersistedCampaign) {
    if (campaignOpenInFlight.current) return;
    campaignOpenInFlight.current = true;
    setOpeningCampaignId(campaign.id);
    setError("");
    setNotice("");
    setCampaignAnalytics(null);
    setCampaignAnalyticsError("");
    try {
      const result = await apiRequest<CampaignDetailResponse>(`/api/campaigns/${campaign.id}`);
      const storedCampaign = result.campaign.campaign;
      const planJson = result.campaign.planJson ?? {};
      const storedObjective = campaignObjectives.find((item) => item === storedCampaign.objective);
      setCampaignId(result.campaign.id);
      setApprovalQueuedCampaignId(["IN_REVIEW", "SCHEDULED"].includes(result.campaign.status) || storedCampaign.lifecycle === "APPROVED" ? result.campaign.id : "");
      setPublisherCapabilities(result.publisherCapabilities);
      setCampaignLifecycle(storedCampaign.lifecycle);
      setStrategy(storedCampaign.strategy);
      setTasks(storedCampaign.tasks);
      setReadiness(result.campaign.readiness);
      setName(result.campaign.name);
      setGoal(typeof planJson.goal === "string" ? planJson.goal : "");
      const audienceDetails = parseCampaignAudience(typeof planJson.audience === "string" ? planJson.audience : "");
      setAudience(audienceDetails.audience);
      const demographics = parseAudienceDemographics(storedCampaign.audienceDemographics ?? "");
      setAgeGroup(demographics.ageGroup || audienceDetails.ageGroup);
      setGender(demographics.gender || audienceDetails.gender);
      setTargetLocation(storedCampaign.targetLocation || audienceDetails.location);
      setAudienceInterests((storedCampaign.audienceInterests?.length ? storedCampaign.audienceInterests : audienceDetails.interests).join(", "));
      setCustomerSegment(storedCampaign.customerSegment || audienceDetails.customerSegment);
      setTargetLanguage(storedCampaign.targetLanguage || audienceDetails.language);
      setObjective(storedObjective ?? "Brand Awareness");
      setPrimaryKpi(storedCampaign.primaryKpi.metric);
      setPrimaryTarget(storedCampaign.primaryKpi.target);
      setBudget(storedCampaign.budget);
      setDailyBudget(storedCampaign.dailyBudget ?? "");
      setSpendingTarget(storedCampaign.spendingTarget ?? "");
      setCampaignType(storedCampaign.campaignType ?? "");
      setTimezone(storedCampaign.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
      setFormats(storedCampaign.formats);
      setSelectedPlatforms(Array.isArray(planJson.platforms) ? planJson.platforms.filter((item): item is string => typeof item === "string") : []);
      setStartDate(dateInputValue(result.campaign.startsAt));
      setDurationDays(storedCampaign.durationDays);
      setGenerated(result.items.length ? { provider: storedCampaign.provider, items: result.items } : null);
      setSavedPlan({ id: result.campaign.id, name: result.campaign.name });
      try {
        const analytics = await apiRequest<CampaignAnalytics>(`/api/campaigns/${campaign.id}/analytics`);
        setCampaignAnalytics(analytics);
      } catch (requestError) {
        setCampaignAnalytics(null);
        setCampaignAnalyticsError(requestError instanceof Error ? requestError.message : "Could not load campaign analytics.");
      }
      setNotice(`Loaded ${result.campaign.name}. Continue editing, generate remaining assets, or review its saved drafts.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load this campaign.");
    } finally {
      campaignOpenInFlight.current = false;
      setOpeningCampaignId("");
    }
  }

  const visibleCampaignHistory = campaignHistory
    .filter((campaign) => {
      const matchesSearch = !historySearch.trim() ||
        `${campaign.name} ${campaign.campaign.objective} ${campaign.campaign.primaryKpi.metric}`
          .toLocaleLowerCase()
          .includes(historySearch.trim().toLocaleLowerCase());
      const normalizeStatus = (value: string) => value === "IN_REVIEW" ? "REVIEW" : value;
      const matchesStatus = historyStatus === "all" ||
        normalizeStatus(campaign.campaign.lifecycle) === normalizeStatus(historyStatus) ||
        normalizeStatus(campaign.status) === normalizeStatus(historyStatus);
      return matchesSearch && matchesStatus;
    })
    .sort((a, b) => historySort === "name"
      ? a.name.localeCompare(b.name)
      : historySort === "start"
        ? new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
        : new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  const lifecycleValues = campaignHistory.map((campaign) => [campaign.status, campaign.campaign.lifecycle].map((value) => value.toUpperCase()));
  const loadedCampaignSummary = {
    total: campaignHistory.length,
    active: lifecycleValues.filter((values) => values.some((value) => ["ACTIVE", "LIVE", "SCHEDULED"].includes(value))).length,
    draft: lifecycleValues.filter((values) => values.some((value) => ["DRAFT", "PLANNING"].includes(value))).length,
    scheduled: lifecycleValues.filter((values) => values.includes("SCHEDULED")).length,
    completed: lifecycleValues.filter((values) => values.includes("COMPLETED")).length,
    attention: lifecycleValues.filter((values) => values.some((value) => ["IN_REVIEW", "REVIEW", "PAUSED"].includes(value))).length,
  };
  const workflowAssetCount = generated?.items.length ?? 0;
  const workflowContentComplete = workflowAssetCount >= durationDays;
  const workflowReviewComplete = Boolean(campaignId && (
    approvalQueuedCampaignId === campaignId ||
    ["APPROVED", "SCHEDULED", "LIVE", "COMPLETED"].includes(campaignLifecycle)
  ));
  const workflowStep = !strategy ? 0 : workflowContentComplete ? 2 : 1;
  const confirmedSchedule = (campaignAnalytics?.posts ?? [])
    .flatMap((post) => post.scheduledAt ? [{
      id: post.id,
      title: post.title || "Untitled post",
      date: post.scheduledAt,
      platforms: post.platforms,
      status: post.status,
    }] : [])
    .sort((a, b) => a.date.localeCompare(b.date));
  const proposedSchedule = (generated?.items ?? []).map((item, index) => {
    const date = new Date(`${startDate}T09:00:00`);
    date.setDate(date.getDate() + index);
    return {
      id: item.id,
      title: item.contentJson.title,
      date: date.toISOString(),
      platforms: item.contentJson.platforms,
      status: "Proposed",
    };
  });
  const scheduleEntries = confirmedSchedule.length ? confirmedSchedule : proposedSchedule;

  return (
    <section className="dashboard-content campaign-page">
      <header className="campaign-page-heading">
        <p className="eyebrow">Campaign planning</p>
        <div className="campaign-heading-row">
          <div>
            <h1>Campaigns</h1>
            <p className="dashboard-lead">Plan campaigns, prepare content, and review publishing progress.</p>
          </div>
          <a className="button button-gold campaign-create-link" href="#campaign-create"><Plus size={16} aria-hidden="true" />Create campaign</a>
        </div>
      </header>
      {campaignHistoryLoaded && !historyError && <>
      <section className="campaign-dashboard-summary" aria-label="Campaign summary">
          {[
            ["Total campaigns", loadedCampaignSummary.total],
            ["Active", loadedCampaignSummary.active],
            ["Draft", loadedCampaignSummary.draft],
            ["Scheduled", loadedCampaignSummary.scheduled],
            ["Completed", loadedCampaignSummary.completed],
            ["Needs attention", loadedCampaignSummary.attention],
          ].map(([label, value]) => (
            <article key={String(label)}>
              <span>{label}</span>
              <strong>{value}</strong>
            </article>
          ))}
      </section>
      <p className="campaign-summary-note">Counts reflect the campaigns loaded in this workspace.</p>
      </>}
      <section className="campaign-management-section" aria-label="Campaign management">
        <div className="campaign-management-heading">
          <div>
            <p className="card-kicker">Workspace campaigns</p>
            <h2>Manage campaigns</h2>
          </div>
          <div className="campaign-management-meta">
            <span>{campaignHistory.length} {campaignHistory.length === 1 ? "campaign" : "campaigns"}</span>
            <button type="button" className="campaign-refresh-action" onClick={() => void refreshHistory()}>Refresh</button>
          </div>
        </div>
        <div className="campaign-management-toolbar">
          <label className="campaign-search">
            <Search size={16} aria-hidden="true" />
            <span className="sr-only">Search campaigns</span>
            <input value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} placeholder="Search campaigns" />
          </label>
          <label className="campaign-filter">
            <span>Status</span>
            <CompactSelect aria-label="Filter campaigns by status" value={historyStatus} onChange={(event) => setHistoryStatus(event.target.value)}>
              <option value="all">All statuses</option>
              <option value="DRAFT">Draft</option><option value="PLANNING">Planning</option><option value="ACTIVE">Active</option>
              <option value="PRODUCTION">Generating</option><option value="IN_REVIEW">Needs review</option><option value="SCHEDULED">Scheduled</option>
              <option value="LIVE">Live</option><option value="COMPLETED">Completed</option><option value="PAUSED">Paused</option><option value="ARCHIVED">Archived</option>
            </CompactSelect>
          </label>
          <label className="campaign-filter">
            <span>Sort</span>
            <CompactSelect aria-label="Sort campaigns" value={historySort} onChange={(event) => setHistorySort(event.target.value)}>
              <option value="updated">Recently updated</option><option value="start">Start date</option><option value="name">Name</option>
            </CompactSelect>
          </label>
        </div>
        {historyError && <p className="form-error" role="alert">{historyError}</p>}
        {visibleCampaignHistory.length === 0 ? (
          <p className="campaign-table-empty">{historyError ? "Campaigns could not be loaded." : campaignHistoryLoaded ? "No campaigns match these filters." : "Loading campaigns…"}</p>
        ) : (
          <div className="campaign-table-wrap">
            <table className="campaign-table">
              <thead>
                <tr><th scope="col">Campaign</th><th scope="col">Objective</th><th scope="col">Platforms</th><th scope="col">Dates</th><th scope="col">Status</th><th scope="col">Actions</th></tr>
              </thead>
              <tbody>
                {visibleCampaignHistory.map((campaign) => {
                  const status = (campaign.campaign.lifecycle || campaign.status).replaceAll("_", " ");
                  const selectedPlatforms = campaign.planJson && Array.isArray(campaign.planJson.platforms)
                    ? campaign.planJson.platforms.filter((platform): platform is string => typeof platform === "string")
                    : [];
                  return (
                    <tr key={campaign.id}>
                      <td data-label="Campaign">
                        <strong>{campaign.name}</strong>
                        <small>{campaign.itemCount} drafts · updated {new Date(campaign.updatedAt).toLocaleDateString()}</small>
                      </td>
                      <td data-label="Objective">{campaign.campaign.objective}</td>
                      <td data-label="Platforms">{selectedPlatforms.length ? selectedPlatforms.join(", ") : "Not selected"}</td>
                      <td data-label="Dates">
                        <span className="campaign-date-range"><CalendarDays size={14} aria-hidden="true" />{new Date(campaign.startsAt).toLocaleDateString()} – {new Date(campaign.endsAt).toLocaleDateString()}</span>
                      </td>
                      <td data-label="Status"><span className={`campaign-status-badge campaign-status-${status.toLocaleLowerCase().replaceAll(" ", "-")}`}>{status}</span></td>
                      <td data-label="Actions">
                        <div className="campaign-table-actions">
                          <button type="button" className="campaign-row-action" disabled={Boolean(openingCampaignId)} onClick={() => void openCampaign(campaign)}>
                            {openingCampaignId === campaign.id ? "Opening…" : "View / edit"}
                          </button>
                          <button type="button" className="campaign-row-action campaign-delete-action" disabled={deletingCampaignId === campaign.id || openingCampaignId === campaign.id} onClick={() => void deleteCampaign(campaign)}>
                            {deletingCampaignId === campaign.id ? "Deleting…" : "Delete"}
                          </button>
                          <div className="content-plan-actions-menu" data-campaign-menu-id={campaign.id}>
                            <button
                              type="button"
                              className="content-plan-actions-trigger campaign-history-menu-trigger"
                              aria-label={`More actions for ${campaign.name}`}
                              aria-expanded={openCampaignMenuId === campaign.id}
                              aria-controls={openCampaignMenuId === campaign.id ? `campaign-actions-${campaign.id}` : undefined}
                              onClick={() => setOpenCampaignMenuId((current) => current === campaign.id ? null : campaign.id)}
                            >
                              <MoreHorizontal size={20} aria-hidden="true" />
                            </button>
                            {openCampaignMenuId === campaign.id && <div className="content-plan-actions-popover" id={`campaign-actions-${campaign.id}`} role="group" aria-label={`${campaign.name} actions`}>
                              <button type="button" onClick={() => { setOpenCampaignMenuId(null); downloadCampaign(campaign); }}>Export</button>
                              <button type="button" onClick={() => { setOpenCampaignMenuId(null); void duplicateCampaign(campaign); }}>Duplicate</button>
                              <Link href="/dashboard/content-plans" onClick={() => setOpenCampaignMenuId(null)}>Open plans</Link>
                            </div>}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {configurationLoaded && !aiConfigured && <div className="notice notice-error" role="alert">{configurationError || <>AI generation is unavailable. Add <code>CLOUDFLARE_ACCOUNT_ID</code> and <code>CLOUDFLARE_API_TOKEN</code>, <code>GROQ_API_KEY</code>, or <code>OPENAI_API_KEY</code> to <code>apps/api/.env</code>, then restart the API.</>}</div>}
      <details className="campaign-capability-note">
        <summary>How campaign recommendations and publishing work</summary>
        <p>Opening Campaigns starts a new 14-day draft campaign using your saved brand goals, active Marketing Brain recommendations, and analyzed Competitor Intelligence when available. Each run uses AI generations.</p>
        <p>Campaign creatives use the selected Brand Kit template for each matching format. Captions have no extra app-level word cap, but native platform maximums and template layout still apply.</p>
        <p>Instagram and Facebook Page posts can enter Post Approvals when the accounts are connected. They remain drafts until approved; other selected channels are saved as content drafts. No campaign performance is estimated.</p>
      </details>
      <details className="campaign-moments" aria-label="Upcoming campaign ideas">
        <summary className="campaign-moments-summary">
          <span><strong>Campaign ideas coming up</strong><small>Based on your saved market · {brandMarket.country || "Global dates"}</small></span>
          <span className="campaign-moments-summary-action">Browse ideas</span>
        </summary>
        <div className="campaign-moments-grid">{upcomingCampaignMoments(brandMarket.country, brandMarket.industry).map((moment) => <article className="campaign-moment-card" key={`${moment.title}-${moment.date.toISOString()}`}><time dateTime={moment.date.toISOString()}>{new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(moment.date)}</time><h3>{moment.title}</h3><p>{moment.angle}</p><small>Goal: {moment.outcome}</small><button type="button" className="button button-outline" onClick={() => applyCampaignMoment(moment)}>Use this idea</button></article>)}</div>
      </details>
      {publisherCapabilities && <div className="campaign-capability-note" role="status">
        {[...(selectedPlatforms.includes("Instagram") ? [publisherCapabilities.instagramConnected ? "Instagram is connected" : "Instagram is not connected"] : []), ...(selectedPlatforms.includes("Facebook") ? [publisherCapabilities.facebookConnected ? "Facebook Page is connected" : "Facebook Page is not connected"] : [])].join(" · ") || "No live publishing channel is selected."} Publishing requires the platform permissions and public media-hosting readiness where images are used.
        {publisherCapabilities.otherSelectedPlatformsAreDraftOnly.length > 0 && ` Draft-only channels: ${publisherCapabilities.otherSelectedPlatformsAreDraftOnly.join(", ")}.`}
      </div>}
      <form id="campaign-create" className="create-form campaign-form" onSubmit={(event) => void createCampaign(event)}>
        <div className="campaign-form-heading">
          <div><p className="card-kicker">New campaign</p><h2>Create a campaign</h2><p>Start with the brief, platforms, content formats, and dates. Audience and budget options are optional.</p></div>
        </div>
        <fieldset className="campaign-fields" disabled={creating || savingStrategy || Boolean(campaignId && !savedPlan)}>
          <div className="campaign-primary-grid">
            <label className="create-idea-field">Campaign name
              <input required value={name} onChange={(event) => setName(event.target.value)} maxLength={120} placeholder="e.g. Summer product launch" />
            </label>
          <label className="create-idea-field">Primary campaign objective
            <CompactSelect aria-label="Primary campaign objective" value={objective} onChange={(event) => {
              const nextObjective = event.target.value as (typeof campaignObjectives)[number];
              setObjective(nextObjective);
              setPrimaryKpi(defaultKpi[nextObjective] ?? "Conversions");
            }}>
              {campaignObjectives.map((item) => <option key={item} value={item}>{item}</option>)}
            </CompactSelect>
          </label>
            <label className="create-idea-field campaign-brief-field">Campaign description or brief
              <textarea required minLength={8} maxLength={1000} rows={3} value={goal} onChange={(event) => setGoal(event.target.value)} placeholder="What are you promoting, who is it for, and what should people do next?" />
            </label>
          </div>
          <div className="campaign-date-grid">
            <label className="create-idea-field">Start date
              <input required type="date" min={localDateOffset(1)} value={startDate} onChange={(event) => setStartDate(event.target.value)} />
            </label>
            <label className="create-idea-field">Campaign duration
              <CompactSelect aria-label="Campaign duration" value={durationDays} onChange={(event) => {
                const days = Number(event.target.value);
                setDurationDays(days);
                if (occasionDate) setStartDate(occasionCampaignStartDate(occasionDate, occasionOffset, days));
              }}>
                <option value={7}>1 week</option><option value={14}>2 weeks</option><option value={30}>30 days</option>
              </CompactSelect>
            </label>
          </div>
          <fieldset className="create-fieldset">
            <legend>Content formats</legend>
            <div className="create-option-grid">
              {campaignFormats.map((format) => (
                <label className="create-check" key={format}>
                  <input type="checkbox" checked={formats.includes(format)} onChange={() => toggle(format, formats, setFormats)} />
                  {formatLabels[format]}
                </label>
              ))}
            </div>
            <small className="campaign-format-help">The strategy recommends a daily sequence; selected formats rotate across the campaign. One content draft is generated per day.</small>
          </fieldset>
          <fieldset className="create-fieldset">
            <legend>Distribution channels</legend>
            <div className="create-option-grid create-platform-grid">
              {platforms.map((platform) => (
                <label className="create-check" key={platform}>
                  <input type="checkbox" checked={selectedPlatforms.includes(platform)} onChange={() => toggle(platform, selectedPlatforms, setSelectedPlatforms)} />
                  {platform}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="create-fieldset campaign-advanced-settings">
            <legend>Audience, budget, and delivery</legend>
            <div className="campaign-advanced-grid">
              <label className="create-idea-field">Target audience
                <input value={audience} onChange={(event) => setAudience(event.target.value)} maxLength={1000} placeholder="Describe the people this campaign should reach" />
              </label>
              <label className="create-idea-field">Age group
                <input value={ageGroup} onChange={(event) => setAgeGroup(event.target.value)} maxLength={250} placeholder="e.g. 25–34, or leave open" />
              </label>
              <label className="create-idea-field">Gender
                <input value={gender} onChange={(event) => setGender(event.target.value)} maxLength={100} placeholder="Optional" />
              </label>
              <label className="create-idea-field">Location
                <input value={targetLocation} onChange={(event) => setTargetLocation(event.target.value)} maxLength={500} placeholder="City, region, or country" />
              </label>
              <label className="create-idea-field">Audience interests
                <input value={audienceInterests} onChange={(event) => setAudienceInterests(event.target.value)} maxLength={1500} placeholder="Comma-separated interests" />
              </label>
              <label className="create-idea-field">Audience segment
                <input value={customerSegment} onChange={(event) => setCustomerSegment(event.target.value)} maxLength={200} placeholder="e.g. Returning customers" />
              </label>
              <label className="create-idea-field">Language
                <input value={targetLanguage} onChange={(event) => setTargetLanguage(event.target.value)} maxLength={100} placeholder="e.g. English" />
              </label>
              <label className="create-idea-field">Primary success metric
                <input required value={primaryKpi} onChange={(event) => setPrimaryKpi(event.target.value)} maxLength={80} placeholder="e.g. qualified leads" />
              </label>
              <label className="create-idea-field">Target outcome
                <input required value={primaryTarget} onChange={(event) => setPrimaryTarget(event.target.value)} maxLength={120} placeholder="e.g. 25 qualified leads by campaign end" />
              </label>
              <label className="create-idea-field">Total budget
                <input value={budget} onChange={(event) => setBudget(event.target.value)} maxLength={80} placeholder="e.g. INR 10,000 total, or leave blank" />
              </label>
              <label className="create-idea-field">Daily budget
                <input value={dailyBudget} onChange={(event) => setDailyBudget(event.target.value)} maxLength={80} placeholder="Optional amount and currency" />
              </label>
              <label className="create-idea-field">Spending preference
                <input value={spendingTarget} onChange={(event) => setSpendingTarget(event.target.value)} maxLength={80} placeholder="e.g. Organic only, or test paid reach" />
              </label>
              <label className="create-idea-field">Campaign type
                <input value={campaignType} onChange={(event) => setCampaignType(event.target.value)} maxLength={80} placeholder="Optional campaign category" />
              </label>
              <label className="create-idea-field">Time zone
                <input value={timezone} onChange={(event) => setTimezone(event.target.value)} maxLength={100} placeholder="e.g. America/New_York" />
              </label>
              <label className="create-idea-field">Occasion timing
                <CompactSelect aria-label="Occasion campaign timing" value={occasionOffset} onChange={(event) => {
                  const offset = Number(event.target.value);
                  setOccasionOffset(offset);
                  if (occasionDate) setStartDate(occasionCampaignStartDate(occasionDate, offset, durationDays));
                }}>
                  <option value={-2}>Main post · 2 days before</option><option value={0}>Main post · event date</option><option value={2}>Main post · 2 days after</option>
                </CompactSelect>
                <small>Choose an idea above to set its occasion date.</small>
              </label>
            </div>
          </fieldset>
        </fieldset>
        {error && <div className="campaign-error-panel" role="alert">
          <strong>{strategy ? "Campaign assets could not be generated" : /AI provider|cloudflare|workers ai|groq|openai|high demand|rate limit/i.test(error) ? "Strategy could not be generated" : "Campaign action could not be completed"}</strong>
          <p>{campaignErrorSummary(error)}</p>
          {strategy && campaignId && generated && generated.items.length < durationDays && <button className="button button-outline" type="button" onClick={() => void generateAssets(true)} disabled={creating || savingStrategy}>{creating ? `Generating day ${Math.min(generationProgress + 1, durationDays)} of ${durationDays}…` : `Continue remaining assets (${generated.items.length}/${durationDays})`}</button>}
          {error.length > 240 && <details><summary>Technical details</summary><pre>{error}</pre></details>}
        </div>}
        {notice && <p className="form-success" role="status">{notice}{savedPlan && <> <Link href="/dashboard/content-plans">Open Content Plans</Link></>}</p>}
        <button type="submit" className="button button-gold" disabled={creating || formats.length === 0 || selectedPlatforms.length === 0 || !primaryTarget.trim()}>
          {creating ? strategy ? `Generating campaign assets · ${Math.min(generationProgress + 1, durationDays)} of ${durationDays}` : "Preparing campaign strategy…" : campaignId ? "Start a new campaign" : "Generate strategy and drafts"}
        </button>
      </form>

      {strategy && campaignId && (
        <section className="campaign-results campaign-intelligence-workspace" aria-label="Campaign strategy workspace">
          <div className="created-results-heading">
          <div><p className="card-kicker">Campaign · {campaignLifecycle.toLocaleLowerCase().replaceAll("_", " ")}</p><h2>{savedPlan?.name ?? (name || goal)}</h2><p>{objective} · {primaryKpi}: {primaryTarget} · {durationDays} days</p></div>
            <button className="button button-outline" type="button" onClick={() => {
              const campaign = campaignHistory.find((item) => item.id === campaignId);
              if (campaign) downloadCampaign(campaign);
            }}>Export saved campaign</button>
          </div>
          <ol className="campaign-workflow-steps" aria-label="Campaign workflow progress">
            {[
              { label: "Strategy", detail: "Direction and audience", complete: Boolean(strategy) },
              { label: "Content generation", detail: `${workflowAssetCount} of ${durationDays} drafts`, complete: workflowContentComplete },
              { label: "Review & schedule", detail: workflowReviewComplete ? "Sent to publishing workflow" : "Approval required before publishing", complete: workflowReviewComplete },
            ].map((step, index) => (
              <li className={step.complete ? "is-complete" : index === workflowStep ? "is-current" : ""} aria-current={index === workflowStep ? "step" : undefined} key={step.label}>
                <span className="campaign-workflow-number">{step.complete ? "✓" : index + 1}</span>
                <span><strong>{step.label}</strong><small>{step.detail}</small></span>
              </li>
            ))}
          </ol>

          <details className="campaign-strategy-details">
            <summary>Strategy detail <span>Concepts, audience, channel plan, timeline and tasks</span></summary>
            <section className="campaign-strategy-section">
            <div className="campaign-section-heading"><div><p className="card-kicker">1 · Strategic concepts</p><h2>Choose the direction</h2><p>Scores are AI assessments, not market research or guaranteed outcomes.</p></div></div>
            <div className="campaign-concept-grid">
              {strategy.concepts.map((concept) => (
                <label className={`campaign-concept-card${strategy.recommendedConcept === concept.name ? " is-selected" : ""}`} key={concept.name}>
                  <span><input type="radio" name="campaign-concept" checked={strategy.recommendedConcept === concept.name} onChange={() => setStrategy({ ...strategy, recommendedConcept: concept.name })} />{concept.name}</span>
                  <p>{concept.idea}</p><small>{concept.rationale}</small>
                  <div className="campaign-score-row"><span>Audience {concept.audienceFit}</span><span>Originality {concept.originality}</span><span>Feasibility {concept.feasibility}</span><span>Impact {concept.potentialImpact}</span></div>
                  {concept.risks.length > 0 && <small>Risks to check: {concept.risks.join("; ")}</small>}
                </label>
              ))}
            </div>
          </section>

          <section className="campaign-strategy-section">
            <div className="campaign-section-heading"><div><p className="card-kicker">2 · Audience</p><h2>Audience and journey</h2></div></div>
            <article className="campaign-insight-card">
              <h3>Ideal customer profile</h3><p>{strategy.audience.idealCustomerProfile}</p>
              {strategy.audience.demographics && <p><strong>Demographics (hypothesis):</strong> {strategy.audience.demographics}</p>}
              <p><strong>Awareness:</strong> {strategy.audience.awarenessLevel} · <strong>Journey stage:</strong> {strategy.audience.journeyStage}</p>
              <div className="campaign-insight-grid">
                <div><h4>Motivations and triggers</h4><ul>{[...strategy.audience.motivations, ...strategy.audience.buyingTriggers].slice(0, 6).map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div>
                <div><h4>Pain points and objections</h4><ul>{[...strategy.audience.painPoints, ...strategy.audience.objections].slice(0, 6).map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div>
              </div>
              <div className="campaign-segment-list">{strategy.audience.segments.map((segment) => <article key={segment.name}><strong>{segment.name}</strong><span>{segment.intent} intent</span><p>{segment.description}</p><small>{segment.message}</small></article>)}</div>
            </article>
          </section>

          <section className="campaign-strategy-section">
            <div className="campaign-section-heading"><div><p className="card-kicker">3 · Positioning and creative direction</p><h2>Review and edit the strategy</h2></div></div>
            <div className="campaign-strategy-edit-grid">
              <label>Core message<textarea rows={3} value={strategy.positioning.coreMessage} onChange={(event) => setStrategy({ ...strategy, positioning: { ...strategy.positioning, coreMessage: event.target.value } })} /></label>
              <label>Unique value proposition<textarea rows={3} value={strategy.positioning.valueProposition} onChange={(event) => setStrategy({ ...strategy, positioning: { ...strategy.positioning, valueProposition: event.target.value } })} /></label>
              <label>Campaign theme<input value={strategy.positioning.theme} onChange={(event) => setStrategy({ ...strategy, positioning: { ...strategy.positioning, theme: event.target.value } })} /></label>
              <label>Visual direction<textarea rows={3} value={strategy.positioning.visualDirection} onChange={(event) => setStrategy({ ...strategy, positioning: { ...strategy.positioning, visualDirection: event.target.value } })} /></label>
              <label>Primary CTA<input value={strategy.positioning.primaryCta} onChange={(event) => setStrategy({ ...strategy, positioning: { ...strategy.positioning, primaryCta: event.target.value } })} /></label>
              <label>Secondary CTA<input value={strategy.positioning.secondaryCta} onChange={(event) => setStrategy({ ...strategy, positioning: { ...strategy.positioning, secondaryCta: event.target.value } })} /></label>
            </div>
            <div className="campaign-hook-list"><strong>Suggested hooks</strong>{strategy.positioning.hooks.map((hook) => <p key={hook}>{hook}</p>)}</div>
            <div className="campaign-pillars">{strategy.positioning.contentPillars.map((pillar) => <article key={pillar.name}><strong>{pillar.name}</strong><p>{pillar.purpose}</p></article>)}</div>
            <button className="button button-outline" type="button" onClick={() => void saveStrategy()} disabled={savingStrategy || creating}>{savingStrategy ? "Saving strategy…" : "Save strategy edits"}</button>
          </section>

          <section className="campaign-strategy-section">
            <div className="campaign-section-heading"><div><p className="card-kicker">4 · Channel and funnel plan</p><h2>Recommended distribution</h2></div></div>
            <div className="campaign-channel-grid">{strategy.channelStrategy.map((channel) => <article className="campaign-insight-card" key={channel.platform}><h3>{channel.platform}</h3><p>{channel.reason}</p><p><strong>Role:</strong> {channel.role}</p><p><strong>Format/frequency:</strong> {channel.format} · {channel.frequency}</p><p><strong>Distribution:</strong> {channel.distribution}</p><small>{channel.paidApproach === "organic" ? "Organic recommendation" : "Optional paid test recommendation; no ad account is connected here."}</small></article>)}</div>
            <div className="campaign-funnel-grid">{strategy.funnel.map((stage) => <article key={stage.stage}><strong>{stage.stage}</strong><p>{stage.purpose}</p><small>{stage.contentApproach}</small><p><strong>CTA:</strong> {stage.callToAction}</p></article>)}</div>
          </section>

          <section className="campaign-strategy-section">
            <div className="campaign-section-heading"><div><p className="card-kicker">5 · Timeline and calendar</p><h2>Sequenced campaign plan</h2><p>Recommended dates are drafts only. They are not queued or published.</p></div></div>
            <div className="campaign-timeline">{strategy.timeline.map((phase) => <article key={`${phase.phase}-${phase.startDay}`}><span>Days {phase.startDay}–{phase.endDay}</span><strong>{phase.phase}</strong><p>{phase.objective}</p></article>)}</div>
            <div className="campaign-sequence-list">{strategy.contentSequence.map((item) => <article key={item.day}><span>Day {item.day} · {item.funnelStage}</span><strong>{item.topic}</strong><p>{item.phase} · {item.pillar}</p><small>{item.hook} · CTA: {item.callToAction}</small></article>)}</div>
          </section>

          <section className="campaign-strategy-section">
            <div className="campaign-section-heading"><div><p className="card-kicker">6 · Execution and experiments</p><h2>Tasks and testing plan</h2></div></div>
            {teamError && <p className="campaign-caution-note" role="status">Team assignments are unavailable: {teamError}</p>}
            <div className="campaign-task-list">{tasks.map((task, index) => <article key={`${index}-${task.title}`}><div><strong>{task.title}</strong><p>{task.description}</p><small>Due by day {task.dueDay} · {task.priority} priority{task.dependsOn.length ? ` · Depends on: ${task.dependsOn.join(", ")}` : ""}</small><label className="campaign-task-assignee">Assigned to<CompactSelect aria-label={`Assignee for ${task.title}`} value={task.assignee ?? ""} onChange={(event) => void updateTask(index, task.status, event.target.value)}><option value="">Unassigned</option>{teamMembers.map((member) => <option value={member.id} key={member.id}>{member.name} ({member.email})</option>)}</CompactSelect></label></div><CompactSelect aria-label={`Status for ${task.title}`} value={task.status} onChange={(event) => void updateTask(index, event.target.value as CampaignTask["status"], task.assignee)}><option value="NOT_STARTED">Not started</option><option value="IN_PROGRESS">In progress</option><option value="DONE">Done</option><option value="BLOCKED">Blocked</option></CompactSelect></article>)}</div>
            <div className="campaign-insight-grid"><article className="campaign-insight-card"><h3>Optional paid media</h3><p>{strategy.paidMedia.rationale}</p><p><strong>Low-budget test:</strong> {strategy.paidMedia.lowBudgetTest}</p><p><strong>Balanced:</strong> {strategy.paidMedia.balanced}</p><p><strong>Scale option:</strong> {strategy.paidMedia.scaleOption}</p><small>Recommendations only. Ad campaigns are not launched by this app.</small></article><article className="campaign-insight-card"><h3>Experiments</h3>{strategy.experiments.map((experiment) => <p key={experiment.variable}><strong>{experiment.variable}:</strong> {experiment.hypothesis} Metric: {experiment.metric}. {experiment.duration}. Decide: {experiment.decisionRule}</p>)}</article></div>
          </section>
          </details>

          <section className="campaign-strategy-section">
            <div className="campaign-section-heading"><div><p className="card-kicker">7 · Readiness and approval</p><h2>Launch readiness</h2></div><strong className="campaign-readiness-score">{readiness?.score ?? 0}%</strong></div>
            <ul className="campaign-readiness-list">{readiness?.checks.map((check) => <li className={check.complete ? "is-complete" : "is-incomplete"} key={check.key}>{check.complete ? "Complete" : check.critical ? "Required" : "Recommended"} · {check.label}</li>)}</ul>
            {readiness?.blockers.length ? <p className="campaign-caution-note">Before approval: {readiness.blockers.join("; ")}</p> : null}
            <p className="campaign-caution-note">Tracking suggestions: {strategy.trackingRecommendations.join(" · ")}</p>
            {strategy.assumptions.length > 0 && <details className="campaign-optional-fields"><summary>Assumptions and research limits</summary><ul>{strategy.assumptions.map((item) => <li key={item}>{item}</li>)}</ul><p>No external keyword, search-volume, competitor, or trend research is connected.</p></details>}
            <div className="campaign-workflow-actions">
              {campaignLifecycle === "PAUSED"
                ? <button className="button button-outline" type="button" onClick={() => void changeLifecycle(generated?.items.length === durationDays ? "REVIEW" : generated?.items.length ? "PRODUCTION" : "PLANNING")} disabled={creating}>Resume campaign</button>
                : campaignLifecycle !== "COMPLETED" && <button className="button button-outline" type="button" onClick={() => void changeLifecycle("PAUSED")} disabled={creating}>Pause campaign</button>}
              {!generated && <button className="button button-gold" type="button" onClick={() => void generateAssets()} disabled={creating || savingStrategy}>{creating ? `Generating day ${Math.min(generationProgress + 1, durationDays)} of ${durationDays}…` : `Generate ${durationDays} campaign assets`}</button>}
              {generated && generated.items.length < durationDays && <button className="button button-outline" type="button" onClick={() => void generateAssets(true)} disabled={creating}>{creating ? `Generating day ${Math.min(generationProgress + 1, durationDays)} of ${durationDays}…` : `Continue remaining assets (${generated.items.length}/${durationDays})`}</button>}
              {generated && generated.items.length > 0 && <button className="button button-outline" type="button" onClick={() => void savePartialCampaign()} disabled={creating}>Save partial campaign</button>}
              {generated && generated.items.length === durationDays && readiness?.ready && approvalQueuedCampaignId !== campaignId && <button className="button button-gold" type="button" onClick={() => void sendCurrentCampaignToApprovals()} disabled={creating}>Send scheduled drafts to Post Approvals</button>}
              {approvalQueuedCampaignId === campaignId && <Link className="button button-outline" href={`/dashboard/approvals?campaignId=${encodeURIComponent(campaignId)}`}>Review campaign posts</Link>}
              {campaignId && <Link className="button button-outline" href={`/dashboard/calendar?campaignId=${encodeURIComponent(campaignId)}`}>Open campaign calendar</Link>}
              {campaignLifecycle === "APPROVED" && <Link className="button button-outline" href="/dashboard/content-plans">Open Content Plans</Link>}
            </div>
            {creating && <progress className="campaign-generation-progress" max={durationDays} value={generationProgress} aria-label={`Generated ${generationProgress} of ${durationDays} daily assets`} />}
            {generated?.usage && <p className="create-usage">{generated.usage.limit === null ? `${generated.usage.used} generations used this month · Unlimited during trial` : `${generated.usage.used} of ${generated.usage.limit} generations used this month`} · Latest provider: {generated.provider}</p>}
            {generated?.designWarnings?.length ? <ul className="campaign-caution-note" role="status">{[...new Set(generated.designWarnings)].map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}
            <p className="campaign-caution-note">{generated?.items.length ?? 0} generated drafts · actual campaign-attributed reach, engagement, leads, conversions, and return are unavailable until a connected source provides those metrics. No performance is estimated here.</p>
          </section>
        </section>
      )}

      {campaignId && campaignAnalyticsError && <p className="campaign-caution-note" role="status">Campaign analytics could not be loaded: {campaignAnalyticsError}</p>}
      {campaignAnalytics && (
        <section className="campaign-results campaign-analytics-section" aria-label="Campaign performance">
          <div className="created-results-heading">
            <div><p className="card-kicker">Performance · {campaignAnalytics.dataStatus === "CONNECTED_SNAPSHOTS" ? "Connected data" : "No connected snapshots"}</p><h2>Campaign analytics</h2><p>Only connected campaign-attributed metrics are shown.</p></div>
          </div>
          {campaignAnalytics.supportedMetrics.length > 0 ? (
            <div className="campaign-analytics-overview">
              {campaignAnalytics.supportedMetrics.map((metric) => (
                <article key={metric}>
                  <span>{metric.replaceAll(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase())}</span>
                  <strong>{typeof campaignAnalytics.overview[metric] === "number"
                    ? campaignAnalytics.overview[metric].toLocaleString(undefined, { maximumFractionDigits: 2 })
                    : "Unavailable"}</strong>
                </article>
              ))}
            </div>
          ) : (
            <p className="campaign-caution-note">No supported campaign metrics have been recorded. A zero is not inferred where a platform snapshot is unavailable.</p>
          )}
          {campaignAnalytics.platformComparison.length > 0 && (
            <div className="campaign-platform-performance">
              {campaignAnalytics.platformComparison.map((platform) => (
                <article key={platform.platform}>
                  <strong>{platform.platform}</strong>
                  {Object.entries(platform.metrics).map(([metric, value]) => <span key={metric}>{metric}: {value.toLocaleString()}</span>)}
                </article>
              ))}
            </div>
          )}
          {campaignAnalytics.posts.length > 0 && (
            <div className="campaign-post-performance">
              {campaignAnalytics.posts.map((post) => (
                <article key={post.id}>
                  <strong>{post.title || "Untitled post"}</strong>
                  <span>{post.platforms.join(", ") || "Platform unavailable"}</span>
                    <small>{post.status.replaceAll("_", " ")}{post.scheduledAt ? ` · ${new Date(post.scheduledAt).toLocaleString()}` : ""} · {post.metricsAvailable ? "Connected metrics recorded" : "Metrics unavailable"}</small>
                </article>
              ))}
            </div>
          )}
          {campaignAnalytics.unavailableMetrics.length > 0 && (
            <p className="campaign-caution-note">Unavailable from connected sources: {campaignAnalytics.unavailableMetrics.map((metric) => metric.replaceAll(/([A-Z])/g, " $1").toLocaleLowerCase()).join(", ")}.</p>
          )}
          <p className="campaign-caution-note">Performance trends require a connected source with campaign-attributed time-series data; they are not estimated.</p>
          {campaignAnalytics.recommendations.length > 0 && (
            <div className="campaign-optimization-list">
              <strong>Optimization recommendations</strong>
              {campaignAnalytics.recommendations.map((recommendation) => <p key={recommendation}>{recommendation}</p>)}
            </div>
          )}
          <small className="campaign-caution-note">{campaignAnalytics.limitations.join(" ")}</small>
        </section>
      )}

      {generated && (
        <section className="campaign-results" aria-label="Generated campaign drafts">
          <div className="created-results-heading"><div><p className="card-kicker">Campaign calendar · {generated.items.length}/{durationDays}</p><h2>{savedPlan?.name ?? (name || goal)}</h2><p>These are editable saved drafts. Review content in the library and publish through the existing approvals workflow.</p></div><Link href="/dashboard/content">Review drafts</Link></div>
          <div className="campaign-draft-list">
            {(showAllDays ? generated.items : generated.items.slice(0, 6)).map((item, index) => {
              const scheduledDate = new Date(`${startDate}T09:00:00`);
              scheduledDate.setDate(scheduledDate.getDate() + index);
              const document = item.designs[0]?.designJson.document;
              const sequence = strategy?.contentSequence[index];
              return (
                <article className="campaign-draft-card" key={item.id}>
                  <header><span>Day {String(index + 1).padStart(2, "0")}</span><time dateTime={scheduledDate.toISOString()}>{scheduledDate.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</time></header>
                  {sequence && <small>{sequence.funnelStage} · {sequence.phase}</small>}
                  {document && <div className="campaign-draft-visual"><DesignDocumentPreview document={document} title={item.contentJson.title} compact /></div>}
                  <div className="campaign-draft-copy"><span>{item.contentJson.format.replaceAll("-", " ")}</span><h3>{item.contentJson.title}</h3></div>
                  <details className="campaign-draft-details">
                    <summary>Read draft copy</summary>
                    <p>{item.contentJson.caption}</p>
                    <small>{item.contentJson.platforms.join(" · ")}</small>
                  </details>
                </article>
              );
            })}
          </div>
          {generated.items.length > 6 && <button className="button button-outline campaign-show-days" type="button" onClick={() => setShowAllDays((visible) => !visible)}>{showAllDays ? "Show fewer days" : `Show all ${generated.items.length} days`}</button>}
        </section>
      )}

      {scheduleEntries.length > 0 && (
        <section className="campaign-schedule-section" aria-label="Campaign publishing dates">
          <div className="campaign-management-heading">
            <div><p className="card-kicker">Calendar</p><h2>Campaign schedule</h2></div>
            {campaignId && <Link className="campaign-inline-link" href={`/dashboard/calendar?campaignId=${encodeURIComponent(campaignId)}`}>Open calendar</Link>}
          </div>
          <p className="campaign-schedule-note">{confirmedSchedule.length ? "Dates and statuses from campaign posts." : "Proposed dates only; drafts are not confirmed as scheduled."}</p>
          <ol className="campaign-schedule-list">
            {scheduleEntries.slice(0, 5).map((entry) => (
              <li key={entry.id}>
                <time dateTime={entry.date}>{new Date(entry.date).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}<small>{new Date(entry.date).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</small></time>
                <span><strong>{entry.title}</strong><small>{entry.platforms.join(", ") || "Platform not set"}</small></span>
                <span className="campaign-schedule-status">{entry.status.replaceAll("_", " ")}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </section>
  );
}
