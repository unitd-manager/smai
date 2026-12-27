import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const testPassword = "Local-E2E-Test-Password-2026!";
const workspaceId = "http-test-workspace-a";
const brandId = "http-test-brand";

type ApiResult = { status: number; body: unknown };

async function prepareExpressApi(page: Page) {
  await page.unroute("**/api/**");
  await page.goto("/login");
  const status = await page.evaluate(async () => {
    const response = await fetch("/api/__e2e/reset", { method: "POST" });
    return response.status;
  });
  expect(status).toBe(204);
}

async function signIn(page: Page, email = "owner@e2e.example.test") {
  await page.goto("/login");
  const loginResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/auth/login" && response.request().method() === "POST",
  );
  const workspaceResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/workspaces" && response.request().method() === "GET",
  );
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  const loginResponse = await loginResponsePromise;
  expect(loginResponse.status()).toBe(200);
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);
  expect((await workspaceResponsePromise).status()).toBe(200);
}

async function requestJson(page: Page, path: string, method = "GET", body?: unknown): Promise<ApiResult> {
  return page.evaluate(async ({ path, method, body, workspaceId, brandId }) => {
    const response = await fetch(path, {
      method,
      headers: {
        "x-workspace-id": workspaceId,
        "x-brand-id": brandId,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  }, { path, method, body, workspaceId, brandId });
}

async function getJsonResponse(page: Page, path: string, method = "GET") {
  const response = await page.waitForResponse((candidate) =>
    new URL(candidate.url()).pathname === path && candidate.request().method() === method,
  );
  expect(response.status(), `${method} ${path} must succeed through Next's API proxy`).toBe(200);
  return response.json() as Promise<Record<string, unknown>>;
}

test("login cookie authenticates the browser to the real Express workspace API", async ({ page }) => {
  await prepareExpressApi(page);
  const workspaceResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/workspaces" && response.request().method() === "GET",
  );
  await signIn(page);

  const workspacesResponse = await workspaceResponsePromise;
  expect(workspacesResponse.status()).toBe(200);
  const workspaces = await workspacesResponse.json() as {
    workspaces: Array<{ id: string; role: string; tenantStatus: string; brands: Array<{ id: string }> }>;
    user: { email: string };
  };
  expect(workspaces.user.email).toBe("owner@e2e.example.test");
  expect(workspaces.workspaces).toEqual([expect.objectContaining({
    id: workspaceId,
    role: "OWNER",
    tenantStatus: "READY",
    brands: [expect.objectContaining({ id: brandId })],
  })]);
});

test("Express rejects anonymous, invalid and unauthorized browser requests", async ({ page }) => {
  test.info().annotations.push(
    { type: "expected-api-failure", description: "GET /api/posts 401" },
    { type: "expected-api-failure", description: "POST /api/content/generate 400" },
    { type: "expected-api-failure", description: "POST /api/sites 403" },
  );
  await prepareExpressApi(page);

  const anonymous = await requestJson(page, "/api/posts");
  expect(anonymous.status).toBe(401);
  expect(anonymous.body).toHaveProperty("error");

  await signIn(page);
  const invalidContent = await requestJson(page, "/api/content/generate", "POST", {});
  expect(invalidContent.status).toBe(400);
  expect(invalidContent.body).toHaveProperty("error");

  await signIn(page, "viewer@e2e.example.test");
  const forbiddenWrite = await requestJson(page, "/api/sites", "POST", {});
  expect(forbiddenWrite.status).toBe(403);
  expect(forbiddenWrite.body).toHaveProperty("error");
});

test("content generation and saving a Posts draft use mocked providers and in-memory Prisma", async ({ page }) => {
  await prepareExpressApi(page);
  await signIn(page);
  await page.goto("/dashboard/create");
  await expect(page.getByRole("heading", { name: "Create content" })).toBeVisible();

  const generationResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/content/generate" && response.request().method() === "POST",
  );
  await page.locator("#create-content-idea").fill("Share one useful planning tip for small creative teams.");
  await page.getByRole("button", { name: "Generate drafts to review" }).click();
  const generationResponse = await generationResponsePromise;
  expect(generationResponse.status()).toBe(201);
  const generated = await generationResponse.json() as {
    provider: string;
    items: Array<{ id: string; contentJson: { caption: string }; designs: Array<{ id: string }> }>;
  };
  expect(generated.provider).toBe("cloudflare");
  expect(generated.items[0]?.contentJson.caption).toBe("Share a practical idea from your team with the people who need it.");
  expect(generated.items[0]?.designs.length).toBeGreaterThan(0);
  await expect(page.getByRole("status").filter({ hasText: "1 draft is ready for your review" })).toBeVisible();

  const saveResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/posts/drafts" && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Save as Posts draft" }).click();
  const saveResponse = await saveResponsePromise;
  expect(saveResponse.status()).toBe(201);
  expect(await saveResponse.json()).toMatchObject({ post: { status: "DRAFT" }, demoMode: true });
  await expect(page.getByRole("status").filter({ hasText: "Saved as a draft in Posts" })).toBeVisible();

  const diagnostics = await requestJson(page, "/api/__e2e/diagnostics");
  expect(diagnostics.status).toBe(200);
  expect(diagnostics.body).toMatchObject({
    generatedContentRecords: 1,
    postRecords: 1,
    cloudflareTextMocks: 1,
    blockedExternalRequestCount: 0,
  });
  expect((diagnostics.body as { databaseWriteCalls: number }).databaseWriteCalls).toBeGreaterThan(0);
  expect((diagnostics.body as { contentVersionRecords: number }).contentVersionRecords).toBeGreaterThan(0);
  expect((diagnostics.body as { designRecords: number }).designRecords).toBeGreaterThan(0);
  expect((diagnostics.body as { mediaObjectRecords: number; mediaReferenceRecords: number }).mediaObjectRecords).toBeGreaterThan(0);
  expect((diagnostics.body as { mediaObjectRecords: number; mediaReferenceRecords: number }).mediaReferenceRecords).toBeGreaterThan(0);
});

test("calendar, approvals, media and campaigns display actual Express responses", async ({ page }) => {
  test.info().annotations.push({
    type: "expected-api-failure",
    description: "POST /api/campaigns 400",
  });
  await prepareExpressApi(page);
  await signIn(page);

  const calendarResponsePromise = getJsonResponse(page, "/api/posts");
  await page.goto("/dashboard/calendar");
  expect(await calendarResponsePromise).toMatchObject({ posts: [], hasMore: false });
  await expect(page.getByRole("heading", { name: "Calendar" })).toBeVisible();

  const approvalsResponsePromise = getJsonResponse(page, "/api/posts/approvals");
  await page.goto("/dashboard/approvals");
  expect(await approvalsResponsePromise).toMatchObject({ approvals: [] });
  await page.getByRole("button", { name: /Team approvals/ }).click();
  await expect(page.getByRole("heading", { name: "Publishing" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Team approvals/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("No posts are waiting for approval")).toBeVisible();

  const mediaResponsePromise = getJsonResponse(page, "/api/media/uploads");
  await page.goto("/dashboard/media-library");
  expect(await mediaResponsePromise).toMatchObject({ assets: [], hasMore: false });
  const mediaUploadPromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/media/uploads" && response.request().method() === "POST",
  );
  await page.getByLabel("Choose an image, MP4 video, or PDF from your device").setInputFiles({
    name: "local-e2e.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8n8AAAAASUVORK5CYII=", "base64"),
  });
  const mediaUploadResponse = await mediaUploadPromise;
  expect(mediaUploadResponse.status()).toBe(201);
  expect(await mediaUploadResponse.json()).toMatchObject({
    asset: { fileName: "local-e2e.png", mimeType: "image/png" },
  });
  await expect(page.getByRole("status").filter({ hasText: "File saved to your workspace" })).toBeVisible();
  await expect(page.locator(".media-toolbar")).toContainText("1 assets");
  const uploadedAssets = await requestJson(page, "/api/media/uploads?library=media&limit=20&offset=0");
  expect(uploadedAssets.status).toBe(200);
  expect((uploadedAssets.body as { assets: Array<{ fileName: string }> }).assets).toEqual(
    expect.arrayContaining([expect.objectContaining({ fileName: "local-e2e.png" })]),
  );

  const campaignListPromise = getJsonResponse(page, "/api/campaigns");
  const campaignSummaryPromise = getJsonResponse(page, "/api/campaigns/summary");
  await page.goto("/dashboard/campaigns");
  expect(await campaignListPromise).toMatchObject({ campaigns: [] });
  expect(await campaignSummaryPromise).toMatchObject({ summary: { total: 0, active: 0 } });
  await expect(page.getByRole("heading", { name: "Campaigns", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Create campaign" }).click();
  await expect(page.getByRole("heading", { name: "Create a campaign" })).toBeVisible();

  const invalidCampaign = await requestJson(page, "/api/campaigns", "POST", {});
  expect(invalidCampaign.status).toBe(400);
  expect(invalidCampaign.body).toHaveProperty("error");

  const diagnostics = await requestJson(page, "/api/__e2e/diagnostics");
  expect(diagnostics.status).toBe(200);
  expect(diagnostics.body).toMatchObject({ mediaAssetRecords: 1, blockedExternalRequestCount: 0 });
});
