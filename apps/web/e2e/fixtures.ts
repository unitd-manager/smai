import { expect, test as base } from "@playwright/test";

export const test = base.extend({
  page: async ({ page }, run, testInfo) => {
    const diagnostics: string[] = [];
    const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3100";
    const allowedOrigin = new URL(baseURL).origin;

    await page.route("**/*", async (route) => {
      const requestUrl = new URL(route.request().url());
      if (requestUrl.protocol === "data:" || requestUrl.protocol === "blob:" || requestUrl.protocol === "about:") {
        await route.fallback();
        return;
      }
      if (requestUrl.origin !== allowedOrigin) {
        diagnostics.push(`Blocked non-local request: ${route.request().method()} ${requestUrl.origin}${requestUrl.pathname}`);
        await route.abort("blockedbyclient");
        return;
      }
      await route.fallback();
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      diagnostics.push(`Unmocked API request: ${request.method()} ${new URL(request.url()).pathname}`);
      await route.fulfill({
        status: 501,
        contentType: "application/json",
        body: JSON.stringify({ error: "This API request has no Playwright fixture." }),
      });
    });

    page.on("console", (message) => {
      if (message.type() === "error") diagnostics.push(`console error: ${message.text()}`);
    });
    page.on("pageerror", (error) => diagnostics.push(`uncaught browser error: ${error.message}`));
    page.on("requestfailed", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/") &&
        request.failure()?.errorText !== "net::ERR_ABORTED") {
        diagnostics.push(`API request failed: ${request.method()} ${request.url()} (${request.failure()?.errorText ?? "unknown error"})`);
      }
    });
    page.on("response", (response) => {
      if (new URL(response.url()).pathname.startsWith("/api/") && response.status() >= 400) {
        diagnostics.push(`API response ${response.status()}: ${response.request().method()} ${response.url()}`);
      }
    });

    await run(page);

    if (diagnostics.length) {
      await testInfo.attach("browser-diagnostics.txt", {
        body: diagnostics.join("\n"),
        contentType: "text/plain",
      });
      const expectedApiFailures = new Set(testInfo.annotations
        .filter((annotation) => annotation.type === "expected-api-failure")
        .map((annotation) => annotation.description));
      const unexpected = diagnostics.filter((entry) => {
        const apiResponse = entry.match(/^API response (\d+): ([A-Z]+) (https?:\/\/\S+)/);
        if (apiResponse) {
          const requestPath = new URL(apiResponse[3]).pathname;
          return !expectedApiFailures.has(`${apiResponse[2]} ${requestPath} ${apiResponse[1]}`);
        }
        if (entry.includes("status of 401 (Unauthorized)") &&
          [...expectedApiFailures].some((failure) => failure?.endsWith(" 401") ?? false)) {
          return false;
        }
        const expectedConsoleStatus = entry.match(/^console error: Failed to load resource: the server responded with a status of (\d+)/)?.[1];
        if (expectedConsoleStatus &&
          [...expectedApiFailures].some((failure) => failure?.endsWith(` ${expectedConsoleStatus}`) ?? false)) {
          return false;
        }
        return true;
      });
      if (unexpected.length) {
        throw new Error(`Unexpected browser/API failure:\n${unexpected.join("\n")}`);
      }
    }
  },
});

export { expect };
