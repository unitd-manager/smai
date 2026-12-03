import { app } from "./app.js";
import { env } from "./env.js";
import { publishDueJobs } from "./services/publishing.js";
import { renderQueuedVideos } from "./services/video-worker.js";
import { pollMagicHourJobs } from "./services/magic-hour-worker.js";
import { runStartupPreflight } from "./routes/system.js";
import { sendDueApprovalEmails } from "./services/approval-email.js";
import { runInstagramAutopilot } from "./services/instagram-autopilot.js";
import { enqueueDueCompetitorRefreshes, runCompetitorResearchJobs } from "./services/competitor-research-worker.js";
import { enqueueDueContentStrategyReviews, runContentStrategyJobs } from "./services/content-strategy-worker.js";
import { cleanupInboxAutomationEvents, runInboxAutomationJobs } from "./services/inbox-automation.js";
import { closeTenantProvisioner, runTenantProvisioningJobs } from "./services/tenant-provisioning.js";
import { closeTenantClients, runForEachReadyTenant } from "./services/tenant-db.js";
import { centralPrisma } from "./db.js";

app.listen(env.API_PORT, () => {
  console.info(`${env.PRODUCT_NAME} API listening on http://localhost:${env.API_PORT}`);
});
void runStartupPreflight().catch((error: unknown) => {
  console.error("API startup preflight failed unexpectedly.", error);
});

const tenantProvisioningWorker = setInterval(() => {
  void runTenantProvisioningJobs().catch((error: unknown) => {
    console.error("Tenant database provisioning worker failed.", error);
  });
}, 10_000);
tenantProvisioningWorker.unref();
void runTenantProvisioningJobs().catch((error: unknown) => {
  console.error("Tenant database provisioning recovery failed.", error);
});

const runTenantWorker = (name: string, worker: () => Promise<unknown>) =>
  runForEachReadyTenant(name, worker);

const publishWorker = setInterval(() => {
  void runTenantWorker("publishing", publishDueJobs).catch((error: unknown) => {
    console.error("Publishing worker failed.", error);
  });
}, 5_000);
publishWorker.unref();
void runTenantWorker("publishing", publishDueJobs).catch((error: unknown) => {
  console.error("Publishing worker startup recovery failed.", error);
});

const videoWorker = setInterval(() => {
  void runTenantWorker("video-render", renderQueuedVideos).catch((error: unknown) => {
    console.error("Video render worker failed.", error);
  });
}, 2_000);
videoWorker.unref();
const magicHourWorker = setInterval(() => {
  void runTenantWorker("magic-hour", pollMagicHourJobs).catch((error: unknown) => {
    console.error("Magic Hour project poller failed.", error);
  });
}, 5_000);
magicHourWorker.unref();
void runTenantWorker("magic-hour", pollMagicHourJobs).catch((error: unknown) => {
  console.error("Magic Hour startup poll failed.", error);
});
void runTenantWorker("video-render", renderQueuedVideos).catch((error: unknown) => {
  console.error("Video render worker startup recovery failed.", error);
});

const approvalEmailWorker = setInterval(() => {
  void runTenantWorker("approval-email", sendDueApprovalEmails).catch((error: unknown) => {
    console.error("Approval email worker failed.", error);
  });
}, 30_000);
approvalEmailWorker.unref();
void runTenantWorker("approval-email", sendDueApprovalEmails).catch((error: unknown) => {
  console.error("Approval email startup recovery failed.", error);
});

const instagramAutopilotWorker = setInterval(() => {
  void runTenantWorker("instagram-autopilot", runInstagramAutopilot).catch((error: unknown) => {
    console.error("Instagram Autopilot worker failed.", error);
  });
}, 30_000);
instagramAutopilotWorker.unref();
void runTenantWorker("instagram-autopilot", runInstagramAutopilot).catch((error: unknown) => {
  console.error("Instagram Autopilot startup recovery failed.", error);
});

const competitorResearchWorker = setInterval(() => {
  void runTenantWorker("competitor-research", runCompetitorResearchJobs).catch((error: unknown) => {
    console.error("Competitor research worker failed.", error);
  });
}, 10_000);
competitorResearchWorker.unref();
void runTenantWorker("competitor-research", runCompetitorResearchJobs).catch((error: unknown) => {
  console.error("Competitor research startup recovery failed.", error);
});

const competitorRefreshScheduler = setInterval(() => {
  void runTenantWorker("competitor-refresh-scheduler", enqueueDueCompetitorRefreshes).catch((error: unknown) => {
    console.error("Competitor refresh scheduler failed.", error);
  });
}, 60 * 60 * 1000);
competitorRefreshScheduler.unref();
const contentStrategyWorker = setInterval(() => {
  void runTenantWorker("content-strategy", runContentStrategyJobs).catch((error: unknown) => {
    console.error("Brand content strategy worker failed.", error);
  });
}, 2_000);
contentStrategyWorker.unref();
const inboxAutomationWorker = setInterval(() => {
  void runTenantWorker("inbox-automation", runInboxAutomationJobs).catch((error: unknown) => {
    console.error("Inbox automation worker failed.", error);
  });
}, 3_000);
inboxAutomationWorker.unref();
const inboxAutomationCleanupWorker = setInterval(() => {
  void runTenantWorker("inbox-automation-cleanup", cleanupInboxAutomationEvents).catch((error: unknown) => {
    console.error("Inbox automation retention cleanup failed.", error);
  });
}, 60 * 60 * 1000);
inboxAutomationCleanupWorker.unref();
const contentStrategyReviewScheduler = setInterval(() => {
  void runTenantWorker("content-strategy-review-scheduler", enqueueDueContentStrategyReviews).catch((error: unknown) => {
    console.error("Evidence-based content strategy review scheduling failed.", error);
  });
}, 60 * 60 * 1000);
contentStrategyReviewScheduler.unref();
void runTenantWorker("content-strategy-review-scheduler", enqueueDueContentStrategyReviews).catch((error: unknown) => {
  console.error("Content strategy review startup scheduling failed.", error);
});
void runTenantWorker("content-strategy", runContentStrategyJobs).catch((error: unknown) => {
  console.error("Brand content strategy startup recovery failed.", error);
});
void runTenantWorker("inbox-automation", runInboxAutomationJobs).catch((error: unknown) => {
  console.error("Inbox automation startup recovery failed.", error);
});
void runTenantWorker("inbox-automation-cleanup", cleanupInboxAutomationEvents).catch((error: unknown) => {
  console.error("Inbox automation retention cleanup startup failed.", error);
});
void runTenantWorker("competitor-refresh-scheduler", enqueueDueCompetitorRefreshes).catch((error: unknown) => {
  console.error("Competitor refresh startup scheduling failed.", error);
});

async function closeDatabaseClients() {
  clearInterval(tenantProvisioningWorker);
  await Promise.all([
    closeTenantClients(),
    closeTenantProvisioner(),
    centralPrisma.$disconnect(),
  ]);
}

process.once("SIGTERM", () => { void closeDatabaseClients(); });
process.once("SIGINT", () => { void closeDatabaseClients(); });
