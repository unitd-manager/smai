import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3100";
const parsedBaseURL = new URL(baseURL);
const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const isolatedApiTarget = "http://127.0.0.1:3101";

if (parsedBaseURL.protocol !== "http:" || !loopbackHosts.has(parsedBaseURL.hostname) ||
  parsedBaseURL.pathname !== "/" || parsedBaseURL.search || parsedBaseURL.hash) {
  throw new Error("Playwright is restricted to an HTTP loopback URL, such as http://127.0.0.1:3000.");
}

export default defineConfig({
  testDir: "./apps/web/e2e",
  fullyParallel: false,
  workers: 1,
  reporter: [
    ["list"],
    ["html", { outputFolder: "playwright-report", open: "never" }],
  ],
  use: {
    baseURL,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      command: "npm run test:e2e:api-server --workspace=@united-technologies/api",
      url: `${isolatedApiTarget}/__e2e/ready`,
      reuseExistingServer: false,
      env: {
        ...process.env,
        SMAI_E2E_API_SERVER: "1",
      },
      timeout: 240_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: `npm run dev --workspace=@united-technologies/web -- --hostname 127.0.0.1 --port ${parsedBaseURL.port || "3100"}`,
      url: new URL("/login", baseURL).toString(),
      reuseExistingServer: false,
      env: {
        ...process.env,
        NEXT_PUBLIC_API_BASE_URL: isolatedApiTarget,
        NEXT_TEST_MODE: "true",
      },
      timeout: 120_000,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
