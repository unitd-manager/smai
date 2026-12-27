import { expect, test } from "./fixtures";
import { installSmaiApiMock, type ApiCall, type ApiReply } from "./mock-api";

const reply = (body: unknown, status = 200): ApiReply => ({ body, status });

function generatedItem(id: string, format = "post", withImageOptions = false) {
  const previewUrl = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='600' height='600'><rect width='600' height='600' fill='#d7dedc'/><text x='40' y='80'>Local artwork fixture</text></svg>")}`;
  return {
    id,
    contentJson: {
      format,
      title: `Local draft ${id}`,
      caption: `A useful ${format} for the local test audience.`,
      hashtags: ["LocalTest"],
      platforms: ["Instagram"],
    },
    provider: "mock",
    designs: withImageOptions
      ? [
          { id: `${id}-design-1`, title: "Coastal morning · Editorial", previewUrl, designJson: {} },
          { id: `${id}-design-2`, title: "Coastal morning · Split image", previewUrl, designJson: {} },
        ]
      : [],
  };
}

test("successful login submits credentials and opens the authenticated dashboard", async ({ page }) => {
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "POST" && call.path === "/api/auth/login") {
      return reply({ user: { id: "test-user", email: "local@example.test" } });
    }
    return undefined;
  });

  await page.goto("/login");
  await page.getByLabel("Work email").fill("local@example.test");
  await page.getByRole("textbox", { name: "Password" }).fill("test-only-password");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "Your publishing week" })).toBeVisible();
  expect(calls.find((call) => call.method === "POST" && call.path === "/api/auth/login")?.body).toEqual({
    email: "local@example.test",
    password: "test-only-password",
  });
});

test("AI content generation creates a reviewable draft through the API contract", async ({ page }) => {
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "POST" && call.path === "/api/content/generate") {
      return reply({
        provider: "playwright-fixture",
        fallbackUsed: false,
        cloudflareConfigured: true,
        groqConfigured: false,
        openaiConfigured: false,
        configured: true,
        usage: { used: 1, limit: 10 },
        items: [{
          ...generatedItem("generated-content", "post", true),
          contentJson: {
            ...generatedItem("generated-content").contentJson,
            title: "A slower morning in the city",
            caption: "Find a quiet corner and make room for a slower morning.",
            platformCaptions: [{
              platform: "Instagram",
              caption: "Find a quiet corner and make room for a slower morning.",
              hashtags: ["LocalTest"],
            }, {
              platform: "LinkedIn",
              caption: "Find a quiet corner and make room for a slower morning.",
              hashtags: ["LocalTest"],
            }],
            platforms: ["Instagram", "LinkedIn"],
          },
        }],
        aiArtworkGenerated: true,
      });
    }
    if (call.method === "POST" && call.path === "/api/posts/drafts") {
      return reply({ post: { id: "draft-post", status: "DRAFT" }, demoMode: true });
    }
    if (call.method === "POST" && call.path === "/api/content-sets") {
      return reply({ set: { id: "content-set-1", name: "A useful guide to a quiet weekend stay." } });
    }
    return undefined;
  });

  await page.goto("/dashboard/create");
  await page.locator("#create-content-idea").fill("A useful guide to a quiet weekend stay.");
  await page.getByRole("button", { name: "Generate drafts to review" }).click();
  await expect(page.getByRole("heading", { name: "A slower morning in the city" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "1 draft is ready" })).toBeVisible();
  await expect(page.getByRole("img", { name: "A slower morning in the city preview" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show design option 2: Coastal morning · Split image" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "prompt-matched AI artwork and editable layouts" })).toBeVisible();

  await page.getByRole("button", { name: "Save as Content Set" }).click();
  await expect(page.getByRole("status").filter({ hasText: "as a Content Set" })).toBeVisible();

  await page.getByRole("button", { name: "Save as Posts draft" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved as a draft in Posts" })).toBeVisible();

  const generation = calls.find((call) => call.method === "POST" && call.path === "/api/content/generate");
  expect(generation?.body).toMatchObject({
    idea: "A useful guide to a quiet weekend stay.",
    formats: ["post"],
    platforms: ["Instagram", "LinkedIn"],
  });
  expect(calls.find((call) => call.method === "POST" && call.path === "/api/posts/drafts")?.body)
    .toMatchObject({ contentId: "generated-content", platforms: ["Instagram", "LinkedIn"] });
  expect(calls.find((call) => call.method === "POST" && call.path === "/api/content-sets")?.body)
    .toMatchObject({ name: "A useful guide to a quiet weekend stay.", platforms: ["Instagram", "LinkedIn"] });
});

test("template preview edits carry into the Create workflow", async ({ page }) => {
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "GET" && call.path === "/api/templates") {
      return reply({
        templates: [{
          id: "local-post-template",
          name: "Local Post - Practical",
          format: "post",
          language: "en",
          workspaceId: null,
          templateJson: { category: "Educational", layout: "editorial", variant: 0, palette: ["#17202a", "#2563eb", "#ffffff"] },
        }],
      });
    }
    if (call.method === "POST" && call.path === "/api/content/generate") {
      return reply({
        provider: "playwright-fixture",
        fallbackUsed: false,
        cloudflareConfigured: true,
        groqConfigured: false,
        openaiConfigured: false,
        configured: true,
        usage: { used: 1, limit: 10 },
        items: [generatedItem("template-content")],
        aiArtworkGenerated: false,
      });
    }
    return undefined;
  });

  await page.goto("/dashboard/templates");
  await page.getByRole("button", { name: "Preview and edit" }).first().click();
  const preview = page.getByRole("dialog");
  await expect(preview).toBeVisible();
  await preview.getByLabel("Headline").fill("A local template headline");
  await preview.getByLabel("What should the post be about?").fill("Describe a small independent hotel.");
  await preview.getByRole("button", { name: "Use this template" }).click();

  await expect(page).toHaveURL(/\/dashboard\/create$/);
  await expect(page.getByText(/Selected template:/)).toBeVisible();
  await expect(page.locator("#create-content-idea")).toHaveValue("Describe a small independent hotel.");
  await page.getByRole("button", { name: "Generate drafts to review" }).click();
  const generation = calls.find((call) => call.method === "POST" && call.path === "/api/content/generate");
  await expect(page.getByRole("heading", { name: "Local draft template-content" })).toBeVisible();
  expect(generation?.body).toMatchObject({
    templateCopy: {
      headline: "A local template headline",
      brief: "Describe a small independent hotel.",
    },
  });
});

test("content library edits a saved item and persists the edited fields", async ({ page }) => {
  let title = "Saved travel tip";
  let caption = "Take a slower weekend.";
  let savedPayload: unknown;
  const item = () => ({
    id: "content-saved",
    request: "A weekend travel tip",
    contentJson: { format: "post", title, caption, hashtags: ["Weekend"], platforms: ["Instagram"] },
    provider: "mock",
    status: "DRAFT",
    createdAt: "2026-01-01T12:00:00.000Z",
    brand: { name: "Test Brand", profile: { country: "United States" } },
  });
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "GET" && call.path === "/api/content") {
      return reply({ items: [item()], countries: [], configured: true });
    }
    if (call.method === "PATCH" && call.path === "/api/content/content-saved") {
      savedPayload = call.body;
      const body = call.body as { title: string; caption: string; hashtags: string[] };
      title = body.title;
      caption = body.caption;
      return reply({});
    }
    return undefined;
  });

  await page.goto("/dashboard/content");
  await expect(page.getByRole("heading", { name: "Saved travel tip" })).toBeVisible();
  await page.getByRole("button", { name: "Actions for Saved travel tip" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await page.locator(".content-editor input").first().fill("Updated weekend guide");
  await page.locator(".content-editor textarea").first().fill("Plan a quiet weekend by the coast.");
  await page.getByRole("button", { name: "Save changes" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Your content changes have been saved." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Updated weekend guide" })).toBeVisible();
  expect(savedPayload).toEqual({
    title: "Updated weekend guide",
    caption: "Plan a quiet weekend by the coast.",
    hashtags: ["Weekend"],
  });
  expect(calls.some((call) => call.method === "PATCH" && call.path === "/api/content/content-saved")).toBe(true);
});

test("first-week content plan generation schedules drafts into the approval workflow", async ({ page }) => {
  const planItems = Array.from({ length: 5 }, (_, index) => ({
    id: `week-content-${index + 1}`,
    contentJson: { format: index % 2 ? "carousel" : "post" },
  }));
  const { calls } = await installSmaiApiMock(page, (call: ApiCall) => {
    if (call.method === "GET" && call.path === "/api/content-plans") return reply({ plans: [] });
    if (call.method === "POST" && call.path === "/api/content/generate") return reply({ items: planItems });
    if (call.method === "POST" && call.path === "/api/content-plans") {
      return reply({
        plan: {
          id: "first-week-plan",
          name: "Test Brand · First week",
          startsAt: "2026-01-01T00:00:00.000Z",
          endsAt: "2026-01-07T00:00:00.000Z",
          status: "DRAFT",
          planJson: { goal: "Introduce the brand", audience: "Independent travelers", platforms: ["Instagram"], items: [] },
        },
      });
    }
    if (call.method === "POST" && call.path === "/api/content-plans/first-week-plan/execute") return reply({ created: 5 });
    return undefined;
  });

  await page.goto("/dashboard/content-plans");
  await page.getByRole("button", { name: "Generate my first week" }).click();
  await expect(page.getByRole("status").filter({ hasText: "5 posts have been added to the calendar" })).toBeVisible();

  expect(calls.find((call) => call.method === "POST" && call.path === "/api/content/generate")?.body)
    .toMatchObject({ formats: ["post", "carousel", "post", "carousel", "post"], platforms: ["Instagram"] });
  expect(calls.find((call) => call.method === "POST" && call.path === "/api/content-plans")?.body)
    .toMatchObject({ platforms: ["Instagram"], items: expect.arrayContaining([expect.objectContaining({ contentId: "week-content-1" })]) });
  expect(calls.find((call) => call.method === "POST" && call.path.endsWith("/execute"))?.body).toEqual({ mode: "approval" });
});

test("media library imports a local file without contacting external storage", async ({ page }) => {
  let uploadedFileName = "";
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "POST" && call.path === "/api/media/uploads") {
      uploadedFileName = call.headers["x-file-name"] ?? "";
      return reply({ contentId: "imported-local-image" });
    }
    return undefined;
  });

  await page.goto("/dashboard/media-library");
  await page.getByLabel("Choose an image, MP4 video, or PDF from your device").setInputFiles({
    name: "local-social-image.png",
    mimeType: "image/png",
    buffer: Buffer.from("playwright-local-image"),
  });
  await expect(page.getByRole("status").filter({ hasText: "File saved to your workspace" })).toBeVisible();
  expect(uploadedFileName).toBe("local-social-image.png");
  expect(calls.some((call) => call.method === "POST" && call.path === "/api/media/uploads")).toBe(true);
});

test("calendar navigation changes its view and reloads the requested date range", async ({ page }) => {
  const { calls } = await installSmaiApiMock(page);
  await page.goto("/dashboard/calendar");
  await expect(page.getByRole("heading", { name: "Publishing calendar" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Previous calendar period" })).toBeVisible();

  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByRole("button", { name: "Week", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Day", exact: true }).click();
  await expect(page.getByRole("button", { name: "Day", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => calls.filter((call) => call.method === "GET" && call.path === "/api/posts").length).toBeGreaterThan(1);
  expect(calls.filter((call) => call.path === "/api/posts").every((call) => call.search.includes("calendar=true"))).toBe(true);
});

test("approval review posts the decision and removes the item from the pending view", async ({ page }) => {
  let approved = false;
  const approval = {
    id: "approval-1",
    status: "PENDING",
    comment: null,
    createdAt: "2026-01-02T12:00:00.000Z",
    post: {
      id: "post-1",
      title: "A draft awaiting review",
      caption: "A local approval fixture.",
      status: "DRAFT",
      scheduledAt: null,
      timezone: "UTC",
      brand: { name: "Test Brand" },
      targets: [{ id: "target-1", platform: "Instagram", status: "PENDING" }],
    },
  };
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "GET" && call.path === "/api/posts/approvals") {
      return reply({ approvals: approved ? [] : [approval] });
    }
    if (call.method === "POST" && call.path === "/api/posts/approvals/approval-1/review") {
      approved = true;
      return reply({});
    }
    return undefined;
  });

  await page.goto("/dashboard/approvals");
  await expect(page.getByRole("heading", { name: "A draft awaiting review" })).toBeVisible();
  await page.getByRole("button", { name: "Approve draft" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Post approved. It has not been published." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No posts are waiting for approval" })).toBeVisible();
  expect(calls.find((call) => call.method === "POST" && call.path.endsWith("/review"))?.body)
    .toMatchObject({ status: "APPROVED", comment: "" });
});

test("social account disconnection uses the local API fixture and refreshes account state", async ({ page }) => {
  let connected = true;
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "GET" && call.path === "/api/social-accounts") {
      return reply({
        accounts: connected ? [{
          id: "social-account-1",
          provider: "instagram",
          displayName: "Local Test Instagram",
          status: "CONNECTED",
          tokenExpiresAt: null,
        }] : [],
        instagramConfigured: false,
        facebookConfigured: false,
        instagramRedirectUri: null,
        facebookRedirectUri: null,
        mediaPublishingConfigured: false,
        mediaPublishingMessage: "Disabled in local Playwright tests.",
      });
    }
    if (call.method === "DELETE" && call.path === "/api/social-accounts/social-account-1") {
      connected = false;
      return reply({});
    }
    return undefined;
  });

  await page.goto("/dashboard/social-accounts/instagram");
  await expect(page.getByRole("heading", { name: "Local Test Instagram" })).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("heading", { name: "Connection setup is incomplete" })).toBeVisible();
  expect(calls.some((call) => call.method === "DELETE" && call.path === "/api/social-accounts/social-account-1")).toBe(true);
});

test("team invitation creates a test-only backup link without sending email", async ({ page }) => {
  const invites: Array<{ id: string; email: string; role: string; expiresAt: string; createdAt: string }> = [];
  let invitePayload: unknown;
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "GET" && call.path === "/api/team") {
      return reply({ members: [], invites, currentRole: "OWNER" });
    }
    if (call.method === "POST" && call.path === "/api/team/invites") {
      invitePayload = call.body;
      const body = call.body as { email: string; role: string };
      const invite = {
        id: "invite-1",
        email: body.email,
        role: body.role,
        expiresAt: "2030-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      invites.push(invite);
      return reply({
        invite,
        inviteUrl: "http://127.0.0.1:3100/accept-invite?token=local-test-token",
        emailStatus: "not_configured",
        emailMessage: "Email delivery is disabled in this local test.",
      });
    }
    return undefined;
  });

  await page.goto("/dashboard/team");
  const inviteForm = page.locator(".team-invite-form");
  await inviteForm.locator('input[type="email"]').fill("new-member@example.test");
  await inviteForm.getByRole("button", { name: "Send invitation" }).click();

  await expect(page.getByRole("heading", { name: "Pending invitations" })).toBeVisible();
  await expect(page.locator('input[readonly]')).toHaveValue("http://127.0.0.1:3100/accept-invite?token=local-test-token");
  await expect(page.getByRole("alert").filter({ hasText: "email could not be sent" })).toBeVisible();
  expect(invitePayload).toEqual({ email: "new-member@example.test", role: "CONTRIBUTOR" });
  expect(calls.some((call) => call.method === "POST" && call.path === "/api/team/invites")).toBe(true);
});

test("competitor profile creation saves entered details through the mocked workspace API", async ({ page }) => {
  const competitors: Array<Record<string, unknown>> = [];
  let submitted: unknown;
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "GET" && call.path === "/api/competitors") {
      return reply({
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
        competitors,
        researchJobs: [],
        dataCollection: {
          automaticMonitoring: false,
          connectedCompetitorPlatforms: [],
          websiteSearchAvailable: false,
          websiteSearchProvider: null,
          instagramAccountConnected: false,
          instagramCompetitorInsightsAvailable: false,
          instagramCompetitorInsightsMessage: "Disabled in local tests.",
          youtubeApiAvailable: false,
          xApiAvailable: false,
          message: "Local Playwright fixture.",
        },
      });
    }
    if (call.method === "POST" && call.path === "/api/competitors") {
      submitted = call.body;
      const body = call.body as Record<string, unknown>;
      const competitor = {
        id: "competitor-1",
        ...body,
        industry: body.industry || null,
        websiteUrl: body.websiteUrl || null,
        location: body.location || null,
        overview: body.overview || null,
        products: body.products || null,
        audience: body.audience || null,
        uniqueValue: body.uniqueValue || null,
        brandVoice: body.brandVoice || null,
        notes: body.notes || null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        snapshots: [],
      };
      competitors.push(competitor);
      return reply({ competitor });
    }
    if (call.method === "POST" && call.path === "/api/competitors/competitor-1/research-website") {
      return reply({ logoUrl: null, logoText: "Harbor House" });
    }
    return undefined;
  });

  await page.goto("/dashboard/competitors");
  await page.getByRole("button", { name: "Add competitor" }).click();
  const profileForm = page.locator(".competitor-profile-form").first();
  await profileForm.locator('label:has-text("Business name") input').first().fill("Harbor House");
  await profileForm.locator('label:has-text("Website URL") input').first().fill("https://harbor-house.example");
  await profileForm.locator('button[type="submit"]').click();

  await expect(page.getByRole("status").filter({ hasText: "Harbor House saved." }).first()).toBeVisible();
  expect(submitted).toMatchObject({
    name: "Harbor House",
    websiteUrl: "https://harbor-house.example",
    category: "direct",
  });
  expect(calls.some((call) => call.method === "POST" && call.path === "/api/competitors")).toBe(true);
});

test("campaign creation validates the brief and advances through schedule settings", async ({ page }) => {
  const { calls } = await installSmaiApiMock(page);
  await page.goto("/dashboard/campaigns");
  await expect(page.getByRole("heading", { name: "Create a campaign" })).toBeVisible();

  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.locator(".campaign-error-panel")).toContainText("brief of at least 8 characters");
  await page.getByLabel("Campaign name").fill("Harbor House spring launch");
  await page.getByLabel("Campaign description or brief").fill("Introduce the new spring guest experience.");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText("Step 2 of 6")).toBeVisible();
  await page.getByLabel("Target audience").fill("Independent travelers planning a coastal weekend");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText("Step 3 of 6")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText("Step 4 of 6")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText("Step 5 of 6")).toBeVisible();
  await page.getByLabel("Campaign duration").click();
  await page.getByRole("option", { name: "1 week" }).click();
  await expect(page.getByText("Step 5 of 6")).toBeVisible();
  await expect(page.getByLabel("Start date")).toBeVisible();
  expect(calls.filter((call) => call.method === "POST" && call.path === "/api/campaigns")).toEqual([]);
});

test("Marketing Brain queues a fresh strategy using the local API fixture", async ({ page }) => {
  const { calls } = await installSmaiApiMock(page);
  await page.goto("/dashboard/marketing-brain");

  await expect(page.getByRole("heading", { name: "Marketing Brain" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Start with one useful post for your audience" })).toBeVisible();
  await expect.poll(() => calls.filter((call) => call.method === "POST" && call.path === "/api/content-strategy/generate").length).toBe(1);
  const generation = calls.find((call) => call.method === "POST" && call.path === "/api/content-strategy/generate");
  expect(generation?.body).toEqual({});
  expect(calls.some((call) => call.method === "GET" && call.path === "/api/marketing-brain")).toBe(true);
});

test("Inbox sends a reply through the mocked conversation API", async ({ page }) => {
  const messages = [{
    id: "incoming-message",
    text: "Do you have a quiet room available this weekend?",
    createdAt: "2026-01-02T12:00:00.000Z",
    senderId: "guest-1",
    senderName: "Taylor Guest",
    attachments: [],
  }];
  let replyBody: unknown;
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "GET" && call.path === "/api/inbox") {
      return reply({
        fetchedAt: "2026-01-02T12:00:00.000Z",
        accounts: [{
          id: "ig-account",
          provider: "instagram",
          displayName: "Test Brand Instagram",
          providerAccountId: "brand-instagram",
          error: null,
          conversations: [{
            id: "conversation-1",
            updatedAt: "2026-01-02T12:00:00.000Z",
            participants: [
              { id: "brand-instagram", name: "Test Brand", isSelf: true },
              { id: "guest-1", name: "Taylor Guest", isSelf: false },
            ],
            messages,
          }],
        }],
      });
    }
    if (call.method === "POST" && call.path === "/api/inbox/ig-account/conversation-1/reply") {
      replyBody = call.body;
      const body = call.body as { text: string };
      messages.push({
        id: "outgoing-message",
        text: body.text,
        createdAt: "2026-01-02T12:05:00.000Z",
        senderId: "brand-instagram",
        senderName: "Test Brand",
        attachments: [],
      });
      return reply({ message: { id: "outgoing-message" } });
    }
    return undefined;
  });

  await page.goto("/dashboard/inbox");
  await expect(page.getByRole("heading", { name: "Taylor Guest" })).toBeVisible();
  const thread = page.getByRole("region", { name: "Conversation messages" });
  await expect(thread.getByText("Do you have a quiet room available this weekend?")).toBeVisible();
  await page.getByLabel("Write a reply").fill("Yes, we have a quiet room available.");
  await page.getByRole("button", { name: "Send reply" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Reply sent." })).toBeVisible();
  await expect(thread.getByText("Yes, we have a quiet room available.")).toBeVisible();
  expect(replyBody).toEqual({ text: "Yes, we have a quiet room available." });
  expect(calls.some((call) => call.method === "POST" && call.path.endsWith("/reply"))).toBe(true);
});

test("Listening filters posts to those with comments and analytics changes the reporting period", async ({ page }) => {
  const posts = [
    {
      id: "post-with-comments", caption: "A weekend by the coast", mediaType: "IMAGE", permalink: null,
      timestamp: "2026-01-02T12:00:00.000Z", likes: 12, commentsCount: 1,
      insights: { views: 100, reach: 80, saved: 2, shares: 1 },
      comments: [{ id: "comment-1", text: "This looks peaceful.", timestamp: "2026-01-02T12:10:00.000Z", username: "local_guest", likes: 0 }],
      commentsAvailable: true,
    },
    {
      id: "post-without-comments", caption: "A quiet morning", mediaType: "IMAGE", permalink: null,
      timestamp: "2026-01-01T12:00:00.000Z", likes: 4, commentsCount: 0,
      insights: { views: 50, reach: 40, saved: 1, shares: 0 }, comments: [], commentsAvailable: true,
    },
  ];
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "GET" && call.path === "/api/listening") {
      return reply({
        accounts: [{ id: "instagram-1", displayName: "Test Brand Instagram" }],
        selectedAccountId: "instagram-1",
        posts,
        fetchedAt: "2026-01-02T12:00:00.000Z",
      });
    }
    if (call.method === "GET" && call.path === "/api/posts") return reply({ posts: [], hasMore: false });
    return undefined;
  });

  await page.goto("/dashboard/listening");
  await expect(page.getByText("A weekend by the coast")).toBeVisible();
  await expect(page.getByText("A quiet morning")).toBeVisible();
  await page.getByRole("button", { name: "With comments" }).click();
  await expect(page.getByText("A weekend by the coast")).toBeVisible();
  await expect(page.getByText("A quiet morning")).toHaveCount(0);

  await page.goto("/dashboard/analytics");
  const periodSwitch = page.getByRole("group", { name: "Publishing activity period" });
  await periodSwitch.getByRole("button", { name: "30 days" }).click();
  await expect(periodSwitch.getByRole("button", { name: "30 days" })).toHaveAttribute("aria-pressed", "true");
  expect(calls.some((call) => call.method === "GET" && call.path === "/api/posts")).toBe(true);
});

test("Video Studio queues a description-based video through the mocked provider", async ({ page }) => {
  let generationPayload: unknown;
  const { calls } = await installSmaiApiMock(page, (call) => {
    if (call.method === "GET" && call.path === "/api/videos/magic-hour/configuration") {
      return reply({ configured: true, credits: 25, voices: [], voicesUnavailable: false });
    }
    if (call.method === "POST" && call.path === "/api/videos/magic-hour/generate") {
      generationPayload = call.body;
      return reply({ job: { id: "local-video-job" }, credits: 25 });
    }
    return undefined;
  });
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto("/dashboard/videos");
  const creator = page.locator("#magic-hour-creator");
  await creator.scrollIntoViewIfNeeded();
  await expect(creator.getByRole("heading", { name: "Magic Hour" })).toBeVisible();
  await creator.getByRole("button", { name: "Generate from description" }).click();
  await creator.getByLabel("Product or service").fill("Harbor House weekend stays");
  await creator.getByLabel("What should viewers see?").fill("Show a guest arriving, settling in, and looking out over the coast.");
  await creator.getByRole("button", { name: "Generate video" }).click();

  await expect(creator.getByRole("status").filter({ hasText: "Video queued" })).toBeVisible();
  expect(generationPayload).toMatchObject({
    generationType: "product-text",
    productName: "Harbor House weekend stays",
    description: "Show a guest arriving, settling in, and looking out over the coast.",
  });
  expect(calls.some((call) => call.method === "POST" && call.path === "/api/videos/magic-hour/generate")).toBe(true);
});
