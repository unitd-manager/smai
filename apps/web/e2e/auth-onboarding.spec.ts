import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function mockOnboardingApi(page: Page, dashboardGate?: Promise<void>) {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.pathname === "/api/auth/signup" && request.method() === "POST") {
      await fulfillJson(route, { user: { id: "test-user", email: "local@example.test" } });
      return;
    }
    if (url.pathname === "/api/workspaces") {
      await fulfillJson(route, {
        workspaces: [{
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
        }],
        user: { name: "Local Tester", email: "local@example.test" },
        isSuperAdmin: false,
      });
      return;
    }
    if (url.pathname === "/api/dashboard") {
      if (dashboardGate) await dashboardGate;
      await fulfillJson(route, { trialExpired: false, subscriptionStatus: "trialing" });
      return;
    }
    if (url.pathname === "/api/brand-profile" && request.method() === "GET") {
      await fulfillJson(route, {
        brand: {
          id: "test-brand",
          name: "Test Brand",
          timezone: "UTC",
          profile: null,
          kit: { logoUrl: null, colors: [], fonts: [] },
        },
      });
      return;
    }
    if (url.pathname === "/api/media/uploads" && request.method() === "GET") {
      await fulfillJson(route, { assets: [] });
      return;
    }
    if (url.pathname === "/api/media/uploads" && request.method() === "POST") {
      await fulfillJson(route, {
        asset: { id: "test-logo", fileName: "brand.png", mimeType: "image/png", sizeBytes: "68" },
      });
      return;
    }
    if (url.pathname === "/api/media/uploads/test-logo/file") {
      await route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" />',
      });
      return;
    }
    if (url.pathname === "/api/brand-profile" && request.method() === "PUT") {
      await fulfillJson(route, { strategyGenerationJob: null });
      return;
    }
    if (url.pathname === "/api/notifications") {
      await fulfillJson(route, { notifications: [], unreadCount: 0 });
      return;
    }
    if (url.pathname === "/api/theme-settings") {
      await fulfillJson(route, { userSettings: null, workspaceSettings: null });
      return;
    }
    await fulfillJson(route, { error: `No onboarding API fixture for ${request.method()} ${url.pathname}.` }, 501);
  });
}

test("login blocks missing fields and displays an authentication error", async ({ page }) => {
  let loginRequests = 0;
  test.info().annotations.push({
    type: "expected-api-failure",
    description: "POST /api/auth/login 401",
  });
  await page.route("**/api/auth/login", async (route) => {
    loginRequests += 1;
    await fulfillJson(route, { error: "The email or password is incorrect." }, 401);
  });

  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Your content workspace" })).toBeVisible();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByLabel("Work email")).toHaveJSProperty("validity.valid", false);
  expect(loginRequests).toBe(0);

  await page.getByLabel("Work email").fill("local@example.test");
  await page.getByRole("textbox", { name: "Password" }).fill("incorrect-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("The email or password is incorrect.", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect(loginRequests).toBe(1);
});

test("signup validates account details and onboarding saves a complete Brand Kit", async ({ page }) => {
  let savedProfile: Record<string, unknown> | undefined;
  let signupRequests = 0;
  let releaseDashboard!: () => void;
  const dashboardGate = new Promise<void>((resolve) => { releaseDashboard = resolve; });
  await mockOnboardingApi(page, dashboardGate);
  page.on("request", (request) => {
    if (request.url().endsWith("/api/auth/signup") && request.method() === "POST") signupRequests += 1;
  });
  await page.route("**/api/brand-profile", async (route) => {
    if (route.request().method() === "PUT") {
      savedProfile = route.request().postDataJSON() as Record<string, unknown>;
      await fulfillJson(route, { strategyGenerationJob: null });
      return;
    }
    await fulfillJson(route, {
      brand: {
        id: "test-brand",
        name: "Test Brand",
        timezone: "UTC",
        profile: null,
        kit: { logoUrl: null, colors: [], fonts: [] },
      },
    });
  });

  await page.goto("/signup");
  await expect(page.getByRole("heading", { name: /Tell us about your business/ })).toBeVisible();
  await page.getByLabel("Account type").click();
  await page.getByRole("option", { name: "Personal use" }).click();
  await expect(page.getByPlaceholder("https://example.com")).toHaveCount(0);
  await page.getByRole("button", { name: "Start my 14-day trial" }).click();
  await expect(page.getByLabel("Full name")).toHaveJSProperty("validity.valid", false);
  expect(signupRequests).toBe(0);
  await page.getByLabel("Full name").fill("Local Tester");
  await page.getByLabel("Company or brand name").fill("Test Brand");
  await page.getByLabel("Work email").fill("local@example.test");
  await page.getByRole("textbox", { name: "Password" }).fill("test-only-password-123");
  const signupRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/auth/signup") && request.method() === "POST",
  );
  await page.getByRole("button", { name: "Start my 14-day trial" }).click();
  const request = await signupRequest;
  expect(request.postDataJSON()).toMatchObject({
    name: "Local Tester",
    email: "local@example.test",
    companyName: "Test Brand",
    accountType: "personal",
  });
  expect(signupRequests).toBe(1);

  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.getByRole("heading", { name: "Brand Kit" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save brand profile" })).toBeDisabled();
  await expect(page.getByText("Checking workspace access…")).toBeVisible();
  releaseDashboard();
  await expect(page.getByRole("button", { name: "Save brand profile" })).toBeEnabled();

  await page.getByLabel("Business or brand name").fill("Sample Local Studio");
  await page.getByRole("textbox", { name: "Industry", exact: true }).fill("Hospitality");
  await page.getByLabel("What do you sell or offer?").fill("Locally owned boutique stays.");
  await page.getByLabel("Who is your audience?").fill("Independent travelers.");
  await page.getByLabel("Tone of voice").fill("Warm and practical.");
  await page.getByLabel("Goals").fill("Awareness, enquiries");
  await page.getByLabel("Preferred platforms").fill("Instagram");
  await page.getByLabel("Upload brand logo").setInputFiles({
    name: "brand.png",
    mimeType: "image/png",
    buffer: Buffer.from("local-test-image"),
  });
  await page.getByLabel("Brand logo", { exact: true }).click();
  await page.getByRole("option", { name: "brand.png" }).click();
  await page.getByLabel("Fonts").fill("Inter");
  await expect(page.getByText(/Logo uploaded to your workspace media library/)).toBeVisible();
  await page.getByRole("button", { name: "Save brand profile" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your profile is saved" })).toBeVisible();

  expect(savedProfile).toMatchObject({
    brandName: "Sample Local Studio",
    industry: "Hospitality",
    goals: ["Awareness", "enquiries"],
    preferredPlatforms: ["Instagram"],
    logoAssetId: "test-logo",
  });
});
