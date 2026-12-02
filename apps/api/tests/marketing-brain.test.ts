import assert from "node:assert/strict";
import test from "node:test";
import { buildPublishingDirection, createRecommendationSuggestions } from "../src/services/marketing-brain.js";
import { getIndustryKnowledge } from "../src/services/industry-knowledge.js";
import { getUpcomingSeasonalMoments } from "../src/data/seasonal-calendar.js";

const now = new Date("2026-11-05T00:00:00.000Z");

test("Marketing Brain includes the latest draft publishing direction for preview", () => {
  const weeklyPlan = [{
    day: "Monday",
    platform: "Instagram",
    format: "carousel",
    objective: "Encourage saves",
    pillar: "Useful tips",
    topic: "A quick planning guide",
    creativeBrief: "Show three practical steps.",
  }];
  const direction = buildPublishingDirection("DRAFT", {
    version: 3,
    status: "DRAFT",
    strategyJson: { weeklyPlan },
  });

  assert.deepEqual(direction, { version: 3, status: "DRAFT", weeklyPlan });
  assert.equal(buildPublishingDirection("APPROVED", {
    version: 4,
    status: "DRAFT",
    strategyJson: { weeklyPlan },
  })?.status, "DRAFT");
});

test("Marketing Brain starts with a review-first recommendation when no publishing data exists", () => {
  const suggestions = createRecommendationSuggestions({
    now,
    posts: [],
    generated: [],
    goals: [],
    analyticsAvailable: false,
  });

  assert.equal(suggestions[0]?.key, "start-publishing");
  assert.match(suggestions[0]?.explanation ?? "", /reviewed draft/);
  assert.equal(suggestions[0]?.actionHref, "/dashboard/create");
  assert.equal(suggestions[0]?.metadata.limitedData, true);
});

test("Marketing Brain explains cadence and content-mix suggestions from recent activity", () => {
  const suggestions = createRecommendationSuggestions({
    now,
    posts: [{ status: "PUBLISHED", createdAt: new Date("2026-10-20T00:00:00.000Z"), scheduledAt: null }],
    generated: [{ contentJson: { format: "post" } }, { contentJson: { format: "carousel" } }],
    goals: ["awareness"],
    analyticsAvailable: false,
  });

  assert.deepEqual(suggestions.map((suggestion) => suggestion.key), ["posting-gap", "content-mix-video", "posting-frequency"]);
  assert.ok(suggestions.every((suggestion) => suggestion.title && suggestion.explanation && suggestion.actionHref));
  assert.equal(suggestions[2]?.metadata.limitedData, true);
});

test("Marketing Brain does not recommend a posting gap when a post is current", () => {
  const suggestions = createRecommendationSuggestions({
    now,
    posts: [{ status: "SCHEDULED", createdAt: now, scheduledAt: new Date("2026-11-06T00:00:00.000Z") }],
    generated: [{ contentJson: { format: "video" } }],
    goals: [],
    analyticsAvailable: true,
  });
  assert.equal(suggestions.some((suggestion) => suggestion.key === "posting-gap"), false);
  assert.equal(suggestions.some((suggestion) => suggestion.key === "content-mix-video"), false);
});

test("Marketing Brain links an upcoming local seasonal moment to a prefilled campaign draft", () => {
  const upcoming = getUpcomingSeasonalMoments(now, "India");
  assert.ok(upcoming.some((moment) => moment.name === "Diwali" && moment.date === "2026-11-08"));
  const suggestions = createRecommendationSuggestions({
    now,
    posts: [],
    generated: [],
    goals: [],
    analyticsAvailable: false,
    seasonalMoments: upcoming,
  });
  const seasonal = suggestions.find((suggestion) => suggestion.key === "seasonal-diwali-2026");

  assert.equal(seasonal?.kind, "seasonal");
  assert.match(seasonal?.actionHref ?? "", /dashboard\/campaigns\?goal=/);
  assert.match(seasonal?.explanation ?? "", /planning prompt/);
});

test("Marketing Brain turns saved competitor opportunities into evidence-limited campaign ideas", () => {
  const suggestions = createRecommendationSuggestions({
    now,
    posts: [],
    generated: [],
    goals: ["awareness"],
    analyticsAvailable: false,
    competitorInsights: [{
      name: "Example Clinic",
      observedAt: new Date("2026-11-04T00:00:00.000Z"),
      opportunities: ["Clear appointment preparation guidance"],
    }],
  });
  const competitorSuggestion = suggestions.find((suggestion) => suggestion.key === "competitor-opportunity");

  assert.match(competitorSuggestion?.title ?? "", /appointment preparation guidance/);
  assert.match(competitorSuggestion?.explanation ?? "", /hypothesis/);
  assert.match(competitorSuggestion?.actionHref ?? "", /dashboard\/campaigns\?goal=/);
  assert.equal(competitorSuggestion?.metadata.evidenceLimited, true);
});

test("the industry cache provides bounded, explicit guidance without representing it as external research", () => {
  const knowledge = getIndustryKnowledge("Healthcare", "Community clinic");
  assert.match(knowledge.guidance.join(" "), /unsupported health outcomes/);
  assert.match(knowledge.limitation, /not live market research/);
  assert.ok(knowledge.version > 0);
});
