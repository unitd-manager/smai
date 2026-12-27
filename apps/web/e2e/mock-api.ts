import type { Page } from "@playwright/test";

export type ApiCall = {
  method: string;
  path: string;
  search: string;
  body: unknown;
  headers: Record<string, string>;
};

export type ApiReply = {
  status?: number;
  body: unknown;
  headers?: Record<string, string>;
};

export type ApiResolver = (call: ApiCall) => ApiReply | undefined | Promise<ApiReply | undefined>;

const testWorkspace = {
  id: "test-workspace",
  name: "Local Test Workspace",
  role: "OWNER",
  trialEndsAt: "2030-01-01T00:00:00.000Z",
  trialDaysRemaining: 14,
  subscriptionStatus: "trialing",
  trialExempt: false,
  agencyOwner: false,
  tenantStatus: "READY",
  brands: [{ id: "test-brand", name: "Test Brand" }],
};

const testBrand = {
  id: "test-brand",
  name: "Test Brand",
  timezone: "UTC",
  profile: {
    industry: "Hospitality",
    products: "Independent boutique stays",
    audience: "Independent travelers",
    tone: "Warm and practical",
    goals: ["Awareness"],
    preferredPlatforms: ["Instagram"],
    languages: ["English"],
    country: "United States",
  },
  kit: { logoUrl: null, colors: ["#17202a"], fonts: ["Inter"] },
};

const emptyCompetitorData = {
  brand: {
    id: "test-brand",
    name: "Test Brand",
    industry: "Hospitality",
    location: "United States",
    website: null,
    products: "Independent boutique stays",
    audience: "Independent travelers",
    tone: "Warm and practical",
    description: null,
  },
  competitors: [],
  researchJobs: [],
  dataCollection: {
    automaticMonitoring: false,
    connectedCompetitorPlatforms: [],
    websiteSearchAvailable: false,
    websiteSearchProvider: null,
    instagramAccountConnected: false,
    instagramCompetitorInsightsAvailable: false,
    instagramCompetitorInsightsMessage: "Not connected in this local test.",
    youtubeApiAvailable: false,
    xApiAvailable: false,
    message: "Local Playwright fixture.",
  },
};

function defaultReply(call: ApiCall): ApiReply | undefined {
  if (call.method === "GET" && call.path === "/api/workspaces") {
    return {
      body: {
        workspaces: [testWorkspace],
        user: { name: "Local Tester", email: "local@example.test" },
        isSuperAdmin: false,
      },
    };
  }
  if (call.method === "GET" && call.path === "/api/brand-profile") return { body: { brand: testBrand } };
  if (call.method === "GET" && call.path === "/api/dashboard") {
    return {
      body: {
        workspace: { id: testWorkspace.id, name: testWorkspace.name, trialEndsAt: testWorkspace.trialEndsAt },
        brand: { id: testBrand.id, name: testBrand.name },
        trialExpired: false,
        trialDaysRemaining: 14,
      },
    };
  }
  if (call.method === "GET" && call.path === "/api/marketing-brain") {
    return {
      body: {
        brand: { name: testBrand.name, industry: "Hospitality" },
        publishingDirection: null,
        approvedStrategy: null,
        competitors: { insights: [] },
        recommendations: [],
        priorities: [],
      },
    };
  }
  if (call.method === "GET" && call.path === "/api/notifications") {
    return { body: { notifications: [], unreadCount: 0 } };
  }
  if (call.method === "POST" && call.path === "/api/posts/sync-instagram") {
    return { body: { deletedTargets: 0 } };
  }
  if (call.method === "GET" && call.path === "/api/brand-profile/instagram-autopilot/status") {
    return {
      body: {
        brand: { instagramAutopilotEnabled: false, instagramAutopilotNextRunAt: null },
        blockers: [],
      },
    };
  }
  if (call.path === "/api/theme-settings" && call.method === "GET") {
    return { body: { userSettings: null, workspaceSettings: null } };
  }
  if (call.path === "/api/theme-settings" && call.method === "PUT") {
    return { body: { settings: (call.body as { settings?: unknown } | null)?.settings ?? null } };
  }
  if (call.method === "GET" && call.path === "/api/auth/me") {
    return { body: { user: { name: "Local Tester", email: "local@example.test" } } };
  }
  if (call.method === "GET" && call.path === "/api/content/configuration") {
    return { body: { configured: true } };
  }
  if (call.method === "GET" && call.path === "/api/templates") return { body: { templates: [] } };
  if (call.method === "GET" && call.path === "/api/content") {
    return { body: { items: [], countries: [], configured: true, hasMore: false, nextOffset: 0 } };
  }
  if (call.method === "GET" && call.path === "/api/posts") return { body: { posts: [], hasMore: false } };
  if (call.method === "GET" && call.path === "/api/designs") {
    return { body: { designs: [], hasMore: false, nextOffset: 0 } };
  }
  if (call.method === "GET" && call.path === "/api/videos/jobs") {
    return { body: { jobs: [], hasMore: false, nextOffset: 0 } };
  }
  if (call.method === "GET" && call.path === "/api/media/uploads") {
    return { body: { assets: [], hasMore: false, nextOffset: 0 } };
  }
  if (call.method === "GET" && call.path === "/api/content-plans") return { body: { plans: [] } };
  if (call.method === "GET" && call.path === "/api/content-sets") return { body: { sets: [] } };
  if (call.method === "GET" && call.path === "/api/content-strategy") {
    return {
      body: {
        brand: { id: testBrand.id, name: testBrand.name, profile: { industry: "Hospitality" } },
        strategy: null,
        latestVersion: null,
        versions: [],
        latestJob: null,
      },
    };
  }
  if (call.method === "POST" && call.path === "/api/content-strategy/generate") {
    return { body: { job: { id: "local-strategy-job", status: "QUEUED" } } };
  }
  if (call.method === "GET" && call.path === "/api/posts/approvals") return { body: { approvals: [] } };
  if (call.method === "GET" && call.path === "/api/team") {
    return { body: { members: [], invites: [], currentRole: "OWNER" } };
  }
  if (call.method === "GET" && call.path === "/api/campaigns") return { body: { campaigns: [] } };
  if (call.method === "GET" && call.path === "/api/campaigns/summary") {
    return { body: { summary: { total: 0, active: 0, scheduled: 0, completed: 0, draft: 0, attention: 0 } } };
  }
  if (call.method === "GET" && call.path === "/api/competitors") return { body: emptyCompetitorData };
  if (call.method === "GET" && call.path === "/api/social-accounts") {
    return {
      body: {
        accounts: [],
        instagramConfigured: false,
        facebookConfigured: false,
        instagramRedirectUri: null,
        facebookRedirectUri: null,
        mediaPublishingConfigured: false,
        mediaPublishingMessage: "Disabled in local Playwright tests.",
      },
    };
  }
  if (call.method === "GET" && call.path === "/api/inbox") {
    return { body: { accounts: [], fetchedAt: new Date().toISOString() } };
  }
  if (call.method === "GET" && call.path === "/api/agency/clients") {
    return {
      body: {
        agency: { name: "Local Test Agency", workspaceId: "test-workspace", clientCount: 0, clientLimit: 25 },
        clients: [],
      },
    };
  }
  if (call.method === "GET" && call.path === "/api/videos/configuration") {
    return {
      body: {
        tools: { ffmpeg: false, ffprobe: false, message: "Rendering is disabled in local Playwright tests." },
        tts: { defaultProvider: "piper", providers: { piper: false }, piperExecutable: "", voices: [] },
        scriptProvider: "cloudflare",
        cloudflareConfigured: false,
        groqConfigured: false,
        openaiConfigured: false,
        activeWritingProvider: "cloudflare",
        pexelsConfigured: false,
        music: [],
        musicStyles: [],
      },
    };
  }
  if (call.method === "GET" && call.path === "/api/videos/magic-hour/configuration") {
    return { body: { configured: false, credits: null, voicesUnavailable: false, voices: [] } };
  }
  if (call.method === "GET" && call.path === "/api/listening") {
    return { body: { posts: [], accounts: [], connected: false } };
  }
  return undefined;
}

export async function installSmaiApiMock(page: Page, resolve?: ApiResolver) {
  const calls: ApiCall[] = [];
  await page.addInitScript(() => {
    if (window.location.protocol === "http:" || window.location.protocol === "https:") {
      window.localStorage.setItem("united-technologies.workspaceId", "test-workspace");
      window.localStorage.setItem("united-technologies.brandId", "test-brand");
    }
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    let body: unknown = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = request.postDataBuffer()?.toString("utf8") ?? null;
    }
    const call: ApiCall = {
      method: request.method(),
      path: url.pathname,
      search: url.search,
      body,
      headers: await request.allHeaders(),
    };
    calls.push(call);
    const reply = await resolve?.(call) ?? defaultReply(call);
    if (!reply) {
      await route.fulfill({
        status: 501,
        contentType: "application/json",
        body: JSON.stringify({ error: `No API fixture for ${call.method} ${call.path}.` }),
      });
      return;
    }
    await route.fulfill({
      status: reply.status ?? 200,
      contentType: "application/json",
      headers: reply.headers,
      body: JSON.stringify(reply.body),
    });
  });
  return { calls };
}
