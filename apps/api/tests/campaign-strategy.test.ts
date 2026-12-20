import assert from "node:assert/strict";
import test from "node:test";
import { buildCampaignChannelStrategy, type CampaignStrategyRequest } from "../src/services/campaign-strategy.js";

const request: CampaignStrategyRequest = {
  name: "Spring launch",
  objective: "Brand Awareness",
  goal: "Introduce the new seasonal menu",
  audience: "Local guests",
  startsAt: "2026-12-01T09:00:00.000Z",
  endsAt: "2026-12-07T23:59:59.000Z",
  durationDays: 7,
  platforms: ["Instagram", "Facebook"],
  formats: ["post", "carousel"],
  primaryKpi: { metric: "Reach", target: "Compare with previous week" },
  budget: "",
  brand: {
    name: "Juniper House",
    industry: "Restaurant",
    description: null,
    products: "Seasonal meals",
    audience: "Local guests",
    offers: null,
    tone: "Warm",
    voiceRules: [],
    bannedWords: [],
    colors: [],
  },
  contentAudit: { existingDrafts: [], availableAssets: [], analyticsAvailable: false, performanceByPlatform: [] },
  marketingBrainInsights: [],
  competitorInsights: [],
  history: [],
};

test("campaign channel strategy follows selected platforms and planned cadence", () => {
  const channels = buildCampaignChannelStrategy(request);

  assert.deepEqual(channels.map((channel) => channel.platform), ["Instagram", "Facebook"]);
  assert.ok(channels.every((channel) => channel.format === "post, carousel"));
  assert.ok(channels.every((channel) => channel.frequency === "One scheduled content draft per day for 7 days."));
  assert.ok(channels.every((channel) => channel.paidApproach === "organic"));
});
