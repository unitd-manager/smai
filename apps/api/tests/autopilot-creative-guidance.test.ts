import assert from "node:assert/strict";
import test from "node:test";
import { createDesignDocument, renderDesignPageSvg } from "@united-technologies/shared/design-document";
import { buildAutopilotCompetitorGuidance, buildAutopilotMarketingBrainGuidance, buildAutopilotStrategyGuidance, getAutopilotRunProgress, getAutopilotWeeklyRunSettings, readAutopilotScheduleSettings } from "../src/services/instagram-autopilot.js";
import { starterTemplates } from "../src/services/template-library.js";

test("competitor guidance summarizes strategy signals without using post copy", () => {
  const guidance = buildAutopilotCompetitorGuidance([{
    observedAt: new Date("2026-11-27T00:00:00.000Z"),
    analysis: {
      content: { formats: ["Short-form video"], patterns: ["Show a problem, then a practical demonstration"] },
      actionPlan: { formatsToPrioritize: ["Short-form video"], topicsToOwn: ["Care tips"], audienceNeeds: ["Clear setup instructions"] },
      audience: { unmetNeeds: ["A simple comparison guide"] },
      creative: { differentiationIdeas: ["Use a calm expert voice"] },
    },
  }]);

  assert.match(guidance, /Short-form video/);
  assert.match(guidance, /Clear setup instructions/);
  assert.match(guidance, /2026-11-27/);
  assert.match(guidance, /Do not copy competitor wording/);
});

test("autopilot competitor guidance is empty when there are no analyzed signals", () => {
  assert.equal(buildAutopilotCompetitorGuidance([]), "");
  assert.equal(buildAutopilotCompetitorGuidance([{
    observedAt: new Date(),
    analysis: { content: {}, actionPlan: {}, audience: {}, creative: {} },
  }]), "");
});

test("Autopilot applies Marketing Brain recommendations without promising outcomes", () => {
  const guidance = buildAutopilotMarketingBrainGuidance([{
    title: "Test a distinct content angle",
    explanation: "A saved competitor analysis suggests a useful topic to validate with your audience.",
  }]);

  assert.match(guidance, /Test a distinct content angle/);
  assert.match(guidance, /not guaranteed outcomes/);
  assert.equal(buildAutopilotMarketingBrainGuidance([]), "");
});

test("Autopilot follows a distinct approved strategy slot for each generated post", () => {
  const strategy = {
    weeklyPlan: [
      { day: "Tuesday", platform: "Instagram", format: "carousel", objective: "Explain a service", pillar: "Education", topic: "How to prepare", creativeBrief: "Use a numbered step-by-step sequence." },
      { day: "Thursday", platform: "Instagram", format: "flyer", objective: "Invite enquiries", pillar: "Services", topic: "What to expect", creativeBrief: "Use a realistic service scene." },
    ],
  };

  assert.match(buildAutopilotStrategyGuidance(strategy, 0), /Tuesday · Instagram · carousel/);
  assert.match(buildAutopilotStrategyGuidance(strategy, 1), /Thursday · Instagram · flyer/);
  assert.match(buildAutopilotStrategyGuidance(strategy, 2), /How to prepare/);
  assert.equal(buildAutopilotStrategyGuidance(null, 0), "");
});

test("weekly settings preserve template choices and default older settings to AI", () => {
  const configured = readAutopilotScheduleSettings({
    creationMode: "template",
    templateIds: { post: "starter-post-1", unknown: "ignored" },
    automationCreationMode: "ai",
    automationTemplateIds: {},
  });
  assert.equal(configured.creationMode, "template");
  assert.deepEqual(configured.templateIds, { post: "starter-post-1" });
  assert.equal(configured.automationCreationMode, "ai");
  assert.deepEqual(configured.automationTemplateIds, {});
  const defaults = readAutopilotScheduleSettings({});
  assert.equal(defaults.creationMode, "ai");
  assert.equal(defaults.weekday, 2);
  assert.equal(defaults.time, "09:00");
});

test("legacy recurring settings inherit their previous creation mode", () => {
  const legacy = readAutopilotScheduleSettings({
    creationMode: "template",
    templateIds: { post: "starter-post-1" },
    counts: { post: 2, carousel: 1 },
  });
  assert.equal(legacy.automationCreationMode, "template");
  assert.deepEqual(legacy.automationTemplateIds, { post: "starter-post-1" });
  assert.deepEqual(legacy.automationCounts, legacy.counts);
});

test("manual and weekly Autopilot batches keep separate format counts", () => {
  const configured = readAutopilotScheduleSettings({
    counts: { post: 2, carousel: 1 },
    automationCounts: { post: 1, carousel: 4 },
  });
  assert.equal(configured.counts.post, 2);
  assert.equal(configured.counts.carousel, 1);
  assert.equal(configured.automationCounts.post, 1);
  assert.equal(configured.automationCounts.carousel, 4);
  const weeklyRun = getAutopilotWeeklyRunSettings(configured);
  assert.deepEqual(weeklyRun.counts, configured.automationCounts);
  assert.equal(weeklyRun.creationMode, configured.automationCreationMode);
});

test("older Autopilot batches keep their saved format counts when new formats are added", () => {
  const legacy = readAutopilotScheduleSettings({ counts: { post: 4, carousel: 3, brochure: 0 } });
  assert.equal(legacy.counts.post, 4);
  assert.equal(legacy.counts.carousel, 3);
  assert.equal(legacy.counts.poster, 0);
  assert.equal(legacy.counts.flyer, 0);
  assert.equal(legacy.automationCounts.poster, 0);
  assert.equal(legacy.automationCounts.flyer, 0);
});

test("Autopilot reports per-post generation progress from saved batch assets", () => {
  const progress = getAutopilotRunProgress({
    status: "GENERATING",
    contentIds: {
      __settings: { counts: { post: 2, carousel: 1 } },
      "0": "content-one",
      "1": "content-two",
    },
    videoJobIds: {},
  });

  assert.equal(progress.total, 3);
  assert.equal(progress.completed, 2);
  assert.deepEqual(progress.items.map(({ number, format, status }) => ({ number, format, status })), [
    { number: 1, format: "post", status: "READY" },
    { number: 2, format: "carousel", status: "READY" },
    { number: 3, format: "post", status: "GENERATING" },
  ]);
});

test("manual and recurring video settings stay independent and older schedules get safe defaults", () => {
  const configured = readAutopilotScheduleSettings({
    videoSettings: {
      videoType: "realistic-avatar",
      durationSeconds: 30,
      narrationEnabled: true,
      voiceName: "voice-manual",
      musicId: "calm-horizon",
      musicStyle: "calm",
    },
    automationVideoSettings: {
      videoType: "animated-avatar",
      durationSeconds: 10,
      narrationEnabled: false,
      voiceName: "voice-weekly",
      musicId: "none",
      musicStyle: "bright",
    },
  });
  assert.equal(configured.videoSettings.videoType, "realistic-avatar");
  assert.equal(configured.videoSettings.voiceName, "voice-manual");
  assert.equal(configured.automationVideoSettings.videoType, "animated-avatar");
  assert.equal(configured.automationVideoSettings.voiceName, "voice-weekly");
  assert.equal(configured.automationVideoSettings.musicId, "none");

  const legacy = readAutopilotScheduleSettings({});
  assert.equal(legacy.videoSettings.videoType, "product-motion");
  assert.equal(legacy.videoSettings.durationSeconds, 15);
  assert.equal(legacy.automationVideoSettings.videoType, "product-motion");
});

test("starter template treatments map to distinct rendered layouts", () => {
  const templates = starterTemplates.filter((template) => template.format === "post").slice(0, 10);
  const layouts = templates.map((template) => template.templateJson.layout);
  assert.equal(new Set(layouts).size, templates.length);

  const previews = templates.map((template) => renderDesignPageSvg(createDesignDocument({
    id: template.id,
    title: "A useful brand story",
    format: "post",
    colors: template.templateJson.palette as string[],
    template: template.templateJson,
    content: { brandName: "Studio North", caption: "A practical, original message for the audience." },
  })));
  assert.equal(new Set(previews).size, templates.length);
});
