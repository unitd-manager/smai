# SMAI Local Testing Report — Initial Harness

**Date:** 2026-12-21  
**Scope:** Read-only audit followed by approved testing setup phases 1–3. This is an interim report, not a full application acceptance report.

## Follow-up — 2026-12-24: Autopilot schedule resolution

- Corrected weekday allocation in `createInstagramAutopilotSchedule`; posts no longer fall on weekends when weekdays are available in the configured batch window.
- Preserved the `days` batch-window setting, recurring generation weekday/time semantics, and IANA brand-timezone conversion.
- Added a custom-window weekend-boundary test. Focused scheduling tests: 3 passed. Full API suite: 209 passed, 0 failed. API typecheck and lint passed.
- Changed files: `apps/api/src/services/instagram-autopilot-schedule.ts`, `apps/api/tests/instagram-autopilot-schedule.test.ts`, and this report.
- Validation used `npm run test --workspace=@united-technologies/api --ignore-scripts` to bypass the Prisma-generation lifecycle hook. No production service, database, migrations, or seeds were accessed.

## Follow-up — 2026-12-25: Blocked endpoint resolution and API coverage

- **Endpoint inventory:** 149 declared handlers: 145 router handlers across 27 route modules, plus `GET /health`, `GET /health/ready`, `GET /api/workspaces`, and `GET /api/dashboard` in `app.ts`.
- **Direct HTTP coverage:** all 149 unique method/path handlers received actual HTTP requests against an ephemeral local Express listener; 283 requests were made, including authenticated-owner probes and negative auth/tenant controls.
- **Final per-handler results:** 149 PASS, 0 BLOCKED, 0 FAIL. The original 10 configuration blocks were resolved with test-only settings and synthetic responses. Four additional feature gates became reachable as write permissions were exercised (S3 upload presigning, Facebook/Instagram OAuth connect, and Magic Hour generation); these were also verified. Per-handler statuses and scenarios are in [api-http-endpoint-test-report.md](./apps/api/test-results/api-http-endpoint-test-report.md).
- **Authentication and isolation:** protected routes were checked without a token; owner/write routes were exercised with a signed test user. Invalid-token rejection, viewer write denial, and foreign-workspace membership denial were verified over HTTP using in-memory Prisma/tenant mocks.
- **Mock-only configuration:** Super Admin/JWT, Meta app and webhook, social-token encryption, Facebook/Instagram OAuth, Tavily, Magic Hour, and S3 credentials are synthetic and scoped to the HTTP test process. Tavily and Magic Hour calls return fixtures; upload signing targets `127.0.0.1`; all other outbound `fetch` calls are blocked. No `.env` or environment file was changed.
- **Database and production safety:** Prisma and tenant services were replaced before importing Express. No database connection, production access, migration, seed, or database write occurred.
- **Remaining unverified behavior:** real database persistence/transactions and cross-tenant isolation, actual Meta/Tavily/Magic Hour services and OAuth exchanges, S3 upload completion or retrieval, provider-backed website verification, rate-limit exhaustion, and concurrency/load behavior remain unverified.
- **Confirmed application bugs found in this run:** none. No application implementation changed; the test harness now configures and asserts the previously blocked scenarios instead of treating a missing integration setting as a pass.

## Results

| Category | Result |
|---|---|
| Frontend | Partial: 2 Chromium E2E tests passed. Login/signup/onboarding interactions ran against mocked API responses; other pages and features were not covered. |
| Backend APIs | 209/209 node tests and 288/288 Vitest tests pass; 149/149 handlers exercised over HTTP: 149 PASS, 0 BLOCKED, 0 FAIL. Persistence is not verified. |
| Database | Not run: no test database was configured or contacted; no migrations or seeds were run. |
| Integration workflows | Partial: mocked signup → onboarding → logo upload → Brand Kit save passed. No database state was verified. |
| Authentication | Partial: mocked login rejection and signup UI flow passed. Live authentication and persisted accounts were not tested. |
| Tenant isolation | Partial: existing in-memory tenant-scope tests ran as part of the API unit suite; cross-workspace isolation against MySQL records was not tested. |
| Performance | Not run: no load or concurrency testing was performed. |

### Test counts

| Suite | Executed | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| Existing API `node:test` suite (2026-12-25 full rerun) | 209 | 209 | 0 | 0 |
| API Vitest safety and HTTP tests (2026-12-25 full rerun) | 288 | 288 | 0 | 0 |
| Playwright Chromium E2E (previous run; not rerun during API triage) | 2 | 2 | 0 | 0 |
| **Combined recorded results** | **499** | **499** | **0** | **0** |

The API-specific total is 497 tests (209 node tests + 288 Vitest tests). The combined figure also includes the 2 previously run Playwright E2E tests.

Database and performance checks were blocked/not run; they are not included in the skipped-test count.

## API failure investigation and retest

The original 12 failures were reproduced in focused runs. Ten were fixed or corrected as stale test expectations. The two remaining failures came from a scheduling implementation defect and are now fixed. The complete API suite was rerun with the existing Prisma-generation hook bypassed; all 209 tests passed. No database or external provider was contacted.

| Original failure | Root cause and classification | Fix, files changed, and retest |
|---|---|---|
| Competitor parser: expected exception for score `6` / extra field, got “Missing expected exception” ([test](./apps/api/tests/competitor-intelligence.test.ts#L49)) | **Application validation bug.** `fillAnalysisShape` clamped scores and discarded unrecognized fields before the strict Zod schema saw them. | Validate unsupported fields and out-of-range scores before normalization in [competitor-intelligence.ts](./apps/api/src/services/competitor-intelligence.ts#L112). Focused and complete API suite pass. |
| Website normalization: expected no `description`; got “Search snippet should not be returned.” ([test](./apps/api/tests/competitor-intelligence.test.ts#L96)) | **Application response bug.** Tavily `content` was returned as a public description, despite the no-snippet contract. | Omit snippets from normalized results and stop using them as fallback competitor overviews in [competitor-web-search.ts](./apps/api/src/services/competitor-web-search.ts), [competitors.ts](./apps/api/src/routes/competitors.ts), and [competitor-research-worker.ts](./apps/api/src/services/competitor-research-worker.ts). Focused and complete API suite pass. |
| Tavily response: expected no description; got “Private search snippet.” ([test](./apps/api/tests/competitor-intelligence.test.ts#L112)) | **Same application bug** as the preceding row; the mocked provider response confirmed its `content` field was exposed. | Same fix and files as above. Focused and complete API suite pass. |
| Flyer/brochure: expected 3/6 `group` layers, got 0 ([test](./apps/api/tests/design-document.test.ts#L151)) | **Stale test shape expectation plus application content bug.** The document uses text and shape layers across one flyer page and two brochure sides, not `group` layers. Inspection also found brochure section 4 was never rendered. | Test now checks actual details/panel/text output; brochure cover now renders section 4 in [design-document.ts](./packages/shared/src/design-document.ts) and [design-document.test.ts](./apps/api/tests/design-document.test.ts). Focused and complete API suite pass. |
| Image preview: expected WebP data URL, got a non-WebP result ([test](./apps/api/tests/image-preview.test.ts#L6)) | **Application bug.** SVG inputs bypassed conversion even when over the preview-size threshold; the conversion also used 1600px dimensions rather than the test’s 480px thumbnail bound. | Large SVGs now pass through Sharp and are resized within 480×480 in [image-preview.ts](./apps/api/src/services/image-preview.ts). Focused and complete API suite pass. |
| Schedule: expected Mon–Fri at 10:00/13:00/16:00 and 10:00/15:00; got weekend slots and 10:00/20:00 ([test](./apps/api/tests/instagram-autopilot-schedule.test.ts#L5)) | **Application scheduling defect.** `createInstagramAutopilotSchedule` spread posts across all calendar dates in the batch window, including Saturday/Sunday. It also chose hours by spacing the day’s posts from 10:00 to 20:00, instead of the tested weekday cadence. The saved `days` setting is the batch window; the saved weekly `weekday` and `time` determine when recurring generation runs, not each post’s schedule. | Updated [instagram-autopilot-schedule.ts](./apps/api/src/services/instagram-autopilot-schedule.ts) to allocate posts evenly across weekdays inside the configured calendar window and use the expected local 10:00/13:00/16:00 or 10:00/15:00 slots. Existing brand-timezone conversion is retained. The test passes; a further test verifies a custom window crossing a weekend. |
| Timezone: expected `2026-05-11T07:30:00.000Z`, got `2026-05-11T14:30:00.000Z` ([test](./apps/api/tests/instagram-autopilot-schedule.test.ts#L24)) | **Same scheduling defect, not an offset-conversion defect.** `14:30Z` is 20:00 in `Asia/Kolkata`; the scheduler had selected the wrong local hour before converting it. There are no per-post slot fields in the saved Autopilot or Brand Kit configuration; the brand’s IANA timezone is used for conversion. | The schedule helper now selects the required 13:00 local slot and converts it using the existing `Intl` timezone logic (04:30Z, 07:30Z, 10:30Z for 10:00, 13:00, 16:00 IST). Focused timezone test passes. |
| Facebook OAuth: expected configured `config_id`, got `null` ([test](./apps/api/tests/instagram.test.ts#L19)) | **Application bug.** `FACEBOOK_LOGIN_CONFIG_ID` is documented and configured but was ignored when building the authorization URL. | When a Login for Business ID is configured, URL generation now sends `config_id` and `override_default_response_type=true`; legacy scope-based flow remains the fallback in [facebook.ts](./apps/api/src/services/facebook.ts). Focused and complete API suite pass. |
| Instagram OAuth: expected two publishing scopes, got five ([test](./apps/api/tests/instagram.test.ts#L81)) | **Outdated test/documentation expectation.** The app also uses Instagram comment, insight, and Inbox messaging features, which correspond to the additional requested permissions. | Kept supported feature permissions; updated the test and setup instructions in [instagram.test.ts](./apps/api/tests/instagram.test.ts) and [README.md](./README.md). Focused and complete API suite pass. |
| Templates: expected 14 formats, got 13 ([test](./apps/api/tests/template-library.test.ts#L6)) | **Application inventory bug.** `offer-sale` is supported by content generation and design presets but absent from the starter library. | Added an “Offers and sales” `offer-sale` group in [template-library.ts](./apps/api/src/services/template-library.ts). Each format still has 60 choices; pre-existing format IDs/layouts are preserved. Focused and complete API suite pass. |
| Templates: expected category “Offers and sales”, absent ([test](./apps/api/tests/template-library.test.ts#L16)) | **Same missing format/category bug** as the preceding row. | Same additive `offer-sale` group fix. Focused and complete API suite pass. |
| Templates: expected at least 12 layouts, got fewer ([test](./apps/api/tests/template-library.test.ts#L28)) | **Application inventory bug.** Twelve layouts were defined but only ten were generated for existing formats. | Added the two remaining treatments to the new `offer-sale` format while retaining 60 templates and stable existing IDs for the other formats in [template-library.ts](./apps/api/src/services/template-library.ts). Focused and complete API suite pass. |

## Other validation findings

- API typecheck and lint passed. After resolving the configuration-gated scenarios, API node tests passed 209/209 and the full Vitest suite passed 288/288, including 149 unique HTTP handlers.
- Full web lint still exits non-zero on three existing unescaped-apostrophe errors in [workspace-shell.tsx](./apps/web/src/components/workspace-shell.tsx#L745) and [workspace-shell.tsx](./apps/web/src/components/workspace-shell.tsx#L752); it also reports 43 warnings. These application issues were not changed.
- Playwright generated the HTML report at `playwright-report/index.html`. Its two workflows are mocked and must not be interpreted as live API/database integration.
- WAMP MySQL services were reported stopped, although a local `mysqld` process was observed listening on port 3306. Neither that process nor any database was contacted. `apps/api/.env.test` is absent, so its target and privileges are unverified.
- `npm install` reported 28 dependency advisories, including 3 critical. They were not audited or remediated as part of this test-harness change.
- Existing uncommitted changes to the root `package.json` and `package-lock.json` (including Playwright) were present before implementation and were preserved.

## Safe commands and remaining gate

- `npm run test:api:vitest`
- `npm run test:e2e`
- `npm run test:e2e:report`
- Existing API suite (the command used for these counts): `npm run test --workspace=@united-technologies/api --ignore-scripts`. This bypasses the `pretest` Prisma-generation hook; a normal API test run invokes that hook, so stop a running API first on Windows.
- Database-free HTTP handler suite: `npm run test:api:vitest`. It uses an ephemeral listener, in-memory Prisma/tenant mocks, fake integration credentials, provider fixtures, and blocks all other outbound `fetch` requests. Detailed handler outcomes: [api-http-endpoint-test-report.md](./apps/api/test-results/api-http-endpoint-test-report.md).

Before any DB-backed test, copy `apps/api/.env.test.example` to `apps/api/.env.test`, use only a dedicated local test account and `smai_test_*` databases/`smai_test_tenant_` shards, verify those targets, and confirm local MySQL is ready. No migration, seed, reset, production connection, or live social/AI provider call was made.

## Follow-up — 2026-12-25: Browser workflow testing

- **Full Playwright result:** 18 Chromium tests passed, 0 failed, 0 skipped. Tests ran with one worker against the local Next.js server. The test server's API target is forced to `127.0.0.1:3101`; every browser API request is handled by stateful fixtures, and non-local browser requests are blocked. No Express server, database, production host, AI provider, email provider, or social platform was contacted.
- **Coverage:** 18 end-to-end test cases exercised 21 distinct route URLs across login, signup, onboarding, dashboard, content creation, templates, content library, content plans, media library, calendar, approvals, publishing posts, social-account management, team, competitor intelligence, campaigns, Marketing Brain, Inbox, Listening, Analytics, and Video Studio.
- **Interactions verified:** invalid and successful authentication UI flows; signup and onboarding/Brand Kit save; AI content generation with mock design previews and saving as a Content Set and Posts draft; template preview/edit into Create; content edit; first-week plan generation and approval-queue handoff; local media import; calendar view/date-range changes; approval action; social-account disconnect; team invite backup link without email; competitor creation with website-research mock; campaign brief validation and schedule-step editing; Marketing Brain strategy request; Inbox reply; Listening comment filter; Analytics reporting-period selection; and description-based video generation with a Magic Hour mock.
- **Report files:** Playwright's HTML report is at `playwright-report/index.html`. The final run passed without failure screenshots; no `test-failed-*.png` files remain. Earlier targeted runs exposed only test fixture/locator issues (ambiguous headings/status text, a missing website-research mock, transient status assertion, and treating the custom duration control as a native `<select>`); those were corrected and the complete suite passed. No confirmed product bug was found or changed in this frontend phase.
- **Campaign scope limitation:** the campaign wizard was validated through schedule settings, including invalid/valid brief entry and duration selection. The final campaign submission and generated assets were intentionally not run; those actions would initiate campaign writes/generation beyond this fixture-only UI workflow.
- **External-service/image/video scope:** image/design previews and Magic Hour generation are simulated by fixtures. The test verifies the browser request payload and resulting UI state, not provider image quality, real provider response, or saved database state. Social OAuth, real publishing, email delivery, Inbox automation, and real uploaded-media retrieval were not exercised.
- **Uncovered frontend areas:** agency/client management, the saved-design editor, Content Set reopen/edit/delete, settings changes, Inbox automation rules, social-account OAuth connection, approval rejection/comment variants, and end-to-end campaign submission remain untested. No responsive-device matrix, concurrency, or performance/load test was run.

### Final verification counts

| Suite | Executed | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| Playwright Chromium E2E | 18 | 18 | 0 | 0 |
| API `node:test` (with Prisma lifecycle hooks disabled) | 209 | 209 | 0 | 0 |
| API Vitest, including HTTP handler tests | 288 | 288 | 0 | 0 |
| **Combined final test cases** | **515** | **515** | **0** | **0** |

The API Vitest suite had one 5-second timeout in `/api/system/status` when first run concurrently with the other validation commands; an isolated rerun passed all 288 tests. No test was skipped.

| Category | Result |
|---|---|
| Frontend | Pass for the 18 mock-backed Chromium E2E cases; not a full audit of every route or responsive state. |
| Backend APIs | Pass: 149/149 handlers previously exercised over HTTP; current API Node and Vitest suites pass 209/209 and 288/288. |
| Database | Not run in this phase; no database was contacted and no migrations or seeds were run. |
| Integration workflows | Pass for the listed browser/API fixture workflows; live Express persistence and external integrations remain unverified. |
| Authentication | Pass for mocked browser form validation/login/signup/onboarding; persisted authentication was not tested. |
| Tenant isolation | Not verified from the browser; database-backed cross-workspace isolation was not run. |
| Performance | Not run. |

### Validation notes

- `npm run typecheck` passed for both API and web workspaces.
- API lint passed. At that browser-test validation point, root lint reported three `react/no-unescaped-entities` errors in [workspace-shell.tsx](./apps/web/src/components/workspace-shell.tsx#L745) and [workspace-shell.tsx](./apps/web/src/components/workspace-shell.tsx#L752), plus 43 warnings; these were subsequently fixed in the follow-up below.
- Changes for this phase are limited to the fail-closed Playwright fixtures, deterministic mock API data, and browser workflow tests. No production application logic, database configuration, or environment secrets were changed.

## Follow-up — 2026-12-25: ESLint JSX escaping

- **Errors found:** three `react/no-unescaped-entities` errors in `apps/web/src/components/workspace-shell.tsx`: the apostrophe in “couldn't” at line 745, and the apostrophes in “We're” and “it's” at line 752.
- **Fix:** escaped those three JSX apostrophes as `&apos;`. Browser-rendered wording is unchanged; no UI, state, handler, navigation, or business behavior changed.
- **Warnings:** all 43 existing warnings remain; none were modified.

| Verification command | Result |
|---|---|
| `npm run lint` | Pass; 0 errors, 43 warnings |
| `npm run typecheck` | Pass for API and web |
| `npm run test:e2e` | Pass; 18/18 |
| `npm run test --workspace=@united-technologies/api --ignore-scripts` | Pass; 209/209 |
| `npm run test:api:vitest` | Pass; 288/288 |
| `git diff --check` | Pass |

Only `apps/web/src/components/workspace-shell.tsx` was changed for this lint fix; prior uncommitted worktree changes were preserved.

## Follow-up — 2026-12-26: Browser-to-Express integration

- **Architecture exercised:** Playwright Chromium → local Next.js API proxy at `127.0.0.1:3100` → actual Express app at `127.0.0.1:3101`. The API server binds only to IPv4 loopback; Playwright blocks non-local browser requests and uses one worker.
- **Integration workflows:** 4 browser tests made actual HTTP requests through the proxy. They verified login cookies and workspace data; anonymous `401`, invalid content `400`, and viewer write `403`; AI-generated content (`201`) and Posts draft save (`201`) using synthetic provider output; saved content/design/version/media-reference records in in-memory Prisma; calendar and approvals responses/navigation; media upload (`201`), list retrieval and stored image retrieval; campaign list/summary and invalid campaign validation (`400`).
- **Other browser coverage:** The complete suite ran 22 tests: the 4 Express integration tests above plus 18 existing UI tests that use fixture-backed API responses. The latter are not counted as Express integrations.
- **Harness issues resolved:** Missing `instagramAutopilotRuns` in the brand fixture caused the Autopilot status route to return `500`; missing ContentVersion, media-object, media-reference and stream behavior caused generated content/media requests to fail in the in-memory adapter. These were test-double gaps, not confirmed application defects. The approvals workflow renders the Publishing hub with a Team approvals tab, not a “Post Approvals” heading; the assertion now checks the actual UI state. No production business logic or UI was changed for these findings.
- **Safety:** The dedicated launcher replaces Prisma and tenant persistence with in-memory adapters before importing Express and overrides database target variables with test-only `smai_test_*` localhost URLs. No Prisma client connects to MySQL; no migrations or seeds ran. AI text and external provider responses are synthetic; artwork deliberately returns a synthetic `503` to verify the app's fallback. Unexpected outbound requests are denied and counted. No `.env` file was modified, and no production or social provider was contacted.
- **Database state verification:** Integration assertions inspect the in-memory generated-content, version, design, post, media-object, reference and upload records, including listing and retrieving the uploaded test image through Express. This does not verify real Prisma/MySQL persistence or transactions.

### Final verification for this phase

| Command / suite | Result |
|---|---|
| `npm run test:e2e` | Pass: 22/22 Chromium tests (4 through actual Express; 18 fixture-backed UI tests) |
| `npm run test --workspace=@united-technologies/api --ignore-scripts` | Pass: 209/209 |
| `npm run test:api:vitest` | Pass: 288/288, including 149-handler HTTP coverage |
| `npm run typecheck` | Pass: API and web |
| `npm run lint` | Pass: 0 errors; 43 existing warnings |
| `git diff --check` | Pass |
| **Combined executed test cases** | **519 passed, 0 failed, 0 skipped** |

No application bug was confirmed. Expected negative-response cases (`400`, `401`, `403`) passed their assertions. The E2E servers stopped after the run; only closed-connection `TIME_WAIT` entries remained on the dedicated ports.

### Remaining limits

- Only the four workflows listed above were tested from the browser against Express; the other 18 browser cases remain fixture-backed. This is not a full browser-level exercise of all 149 handlers.
- MySQL/Prisma-backed state, migrations, transaction rollback, true cross-workspace database isolation, real S3 upload completion, social OAuth/publishing, real AI output, email, concurrency and load/performance were not tested.
- The full API HTTP handler report remains [api-http-endpoint-test-report.md](./apps/api/test-results/api-http-endpoint-test-report.md); its in-memory HTTP results do not establish real database persistence.

### Integration harness files

- `playwright.config.ts`
- `apps/api/package.json`
- `apps/api/src/db.ts`
- `apps/api/src/services/tenant-db.ts`
- `apps/api/src/services/object-storage.ts`
- `apps/api/src/test-support/e2e-mocks.ts`
- `apps/api/tests/e2e-api-server.ts`
- `apps/api/tests/vitest/http-endpoints.test.ts` (keeps the API Vitest harness ephemeral and separate from the Playwright server)
- `apps/web/e2e/express-integration.spec.ts`
- `apps/web/e2e/fixtures.ts`
- `TESTING-REPORT.md`
