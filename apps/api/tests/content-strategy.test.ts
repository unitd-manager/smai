import assert from "node:assert/strict";
import test from "node:test";
import { buildStrategyPromptExample, validateContentStrategy, type StrategyGenerationInput } from "../src/services/content-strategy.js";

const input: StrategyGenerationInput = {
  brand: {
    name: "Juniper House",
    timezone: "America/New_York",
    industry: "Restaurant",
    description: "Neighborhood restaurant",
    products: "Seasonal meals",
    audience: "Local guests",
    offers: null,
    tone: "Warm and thoughtful",
    brandVoiceRules: [],
    bannedWords: [],
    city: "Brooklyn",
    country: "United States",
    languages: ["English"],
    goals: ["Increase local awareness"],
    preferredPlatforms: ["Instagram"],
    colors: ["#253746"],
    fonts: ["Inter"],
  },
  cadencePerWeek: 2,
  recentContent: [],
  previousStrategyPosts: [],
  performance: { available: false, snapshots: [] },
  competitorEvidence: [],
  seasonalMoments: [{ name: "Local Food Week", date: "2026-12-10", region: ["United States"], source: "Local calendar" }],
};

function validStrategy() {
  const pillar = (name: string, sharePercent: number) => ({
    name,
    purpose: `${name} purpose`,
    sharePercent,
    topics: [`${name} topic one`, `${name} topic two`],
    formats: ["post" as const],
  });
  return {
    businessUnderstanding: {
      summary: "A neighborhood restaurant with seasonal meals.",
      audience: "Local guests interested in seasonal food.",
      industryFit: "Restaurant content can show meals and the dining experience.",
      assumptions: [],
      informationGaps: [],
    },
    pillars: [pillar("Seasonal menu", 50), pillar("Kitchen stories", 30), pillar("Local community", 20)],
    funnelDistribution: [
      { stage: "Awareness", sharePercent: 40, rationale: "Introduce the restaurant." },
      { stage: "Consideration", sharePercent: 30, rationale: "Show the menu and setting." },
      { stage: "Conversion", sharePercent: 20, rationale: "Invite visits without inventing offers." },
      { stage: "Retention", sharePercent: 10, rationale: "Keep regular guests informed." },
    ],
    industryRecommendations: ["Show seasonal dishes with clear, accurate descriptions.", "Use behind-the-scenes content only with approved details."],
    recommendedFormats: [{ format: "post", reason: "A concise dish feature fits the platform." }, { format: "carousel", reason: "A multi-step menu story can use several images." }],
    weeklyPlan: [
      { day: "Tuesday", platform: "Instagram", format: "post", objective: "Introduce a seasonal dish.", pillar: "Seasonal menu", topic: "A seasonal plate", creativeBrief: "Photograph the supplied dish in natural dining-room light." },
      { day: "Friday", platform: "Instagram", format: "carousel", objective: "Show the dining experience.", pillar: "Kitchen stories", topic: "From kitchen to table", creativeBrief: "Use a short sequence of supplied preparation and dining images." },
    ],
    monthlyPlan: [1, 2, 3, 4].map((week) => ({
      week,
      focus: `Week ${week} focus`,
      objective: "Support local awareness.",
      topics: ["Seasonal menu story", "Kitchen detail"],
    })),
    captionDirection: {
      voice: "Warm and thoughtful.",
      writingPrinciples: ["Use clear food descriptions.", "Keep claims factual.", "Write for local guests."],
      captionStructure: "Start with a specific dish detail, then add useful context.",
      callToActionGuidance: "Invite a simple response without inventing an offer.",
      creativeDirection: "Use real food imagery and calm natural light.",
    },
    campaignOpportunities: [{ name: "Seasonal menu stories", objective: "Build local awareness.", concept: "Share confirmed seasonal dishes and their preparation." }],
    seasonalOpportunities: [{ name: "Local Food Week", date: "2026-12-10", reason: "The local calendar includes this event." }],
    restrictedCategories: ["Unverified health or nutrition claims."],
    marketingObjectives: [{ objective: "Increase local awareness.", kpis: ["Reach", "Profile visits"], measurementNote: "Use platform-reported values when available." }, { objective: "Encourage consideration.", kpis: ["Saves", "Menu link visits"], measurementNote: "Compare observed values over equal periods." }],
  };
}

test("validates a complete, brand-specific strategy distribution and cadence", () => {
  const strategy = validateContentStrategy(validStrategy(), input);
  assert.equal(strategy.pillars.reduce((sum, item) => sum + item.sharePercent, 0), 100);
  assert.equal(strategy.funnelDistribution.reduce((sum, item) => sum + item.sharePercent, 0), 100);
  assert.equal(strategy.weeklyPlan.length, input.cadencePerWeek);
});

test("the generation prompt example matches the schema for different cadences", () => {
  for (const cadencePerWeek of [1, 2, 5]) {
    const promptInput = {
      ...input,
      cadencePerWeek,
      brand: { ...input.brand, preferredPlatforms: ["Instagram", "LinkedIn"] },
    };
    const example = buildStrategyPromptExample(promptInput);
    assert.equal(validateContentStrategy(example, promptInput).weeklyPlan.length, cadencePerWeek);
  }
});

test("rejects pillar or funnel distributions that do not total 100", () => {
  const badPillars = validStrategy();
  badPillars.pillars[0]!.sharePercent = 49;
  assert.throws(() => validateContentStrategy(badPillars, input), /pillar shares must add up/i);

  const badFunnel = validStrategy();
  badFunnel.funnelDistribution[0]!.sharePercent = 39;
  assert.throws(() => validateContentStrategy(badFunnel, input), /funnel distribution must add up/i);
});

test("rejects wrong cadence, unselected platforms, and invented seasonal dates", () => {
  const wrongCadence = validStrategy();
  wrongCadence.weeklyPlan.pop();
  assert.throws(() => validateContentStrategy(wrongCadence, input), /weekly plan must contain exactly/i);

  const wrongPlatform = validStrategy();
  wrongPlatform.weeklyPlan[0]!.platform = "TikTok";
  assert.throws(() => validateContentStrategy(wrongPlatform, input), /selected platforms/i);

  const wrongSeason = validStrategy();
  wrongSeason.seasonalOpportunities[0]!.date = "2026-12-11";
  assert.throws(() => validateContentStrategy(wrongSeason, input), /supplied calendar/i);
});

test("requires varied formats, distinct weekly topics, and rotation from the previous strategy", () => {
  const repeatedFormat = validStrategy();
  repeatedFormat.weeklyPlan[1]!.format = "post";
  assert.throws(() => validateContentStrategy(repeatedFormat, input), /distinct formats/i);

  const repeatedTopic = validStrategy();
  repeatedTopic.weeklyPlan[1]!.topic = repeatedTopic.weeklyPlan[0]!.topic;
  assert.throws(() => validateContentStrategy(repeatedTopic, input), /distinct topic/i);

  const previousPosts = [
    { version: 4, topic: "Older seasonal story", format: "post", pillar: "Seasonal menu", creativeBrief: "A previous single image." },
    { version: 4, topic: "Earlier kitchen story", format: "carousel", pillar: "Kitchen stories", creativeBrief: "A previous sequence." },
  ];
  const sameFormatSequence = validStrategy();
  assert.throws(
    () => validateContentStrategy(sameFormatSequence, { ...input, previousStrategyPosts: previousPosts }),
    /change its format sequence/i,
  );
  assert.doesNotThrow(() => validateContentStrategy(
    sameFormatSequence,
    { ...input, previousStrategyPosts: previousPosts },
    { enforceFreshness: false },
  ));
});
