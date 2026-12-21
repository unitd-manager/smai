# SMAI Local Testing Report — Initial Harness

**Date:** 2026-12-21  
**Scope:** Read-only audit followed by approved testing setup phases 1–3. This is an interim report, not a full application acceptance report.

## Results

| Category | Result |
|---|---|
| Frontend | Partial: 2 Chromium E2E tests passed. Login/signup/onboarding interactions ran against mocked API responses; other pages and features were not covered. |
| Backend APIs | Partial: 206 of 208 existing API unit tests passed; 2 Autopilot schedule expectations remain unresolved. No live HTTP/API integration suite was run. |
| Database | Not run: no test database was configured or contacted; no migrations or seeds were run. |
| Integration workflows | Partial: mocked signup → onboarding → logo upload → Brand Kit save passed. No database state was verified. |
| Authentication | Partial: mocked login rejection and signup UI flow passed. Live authentication and persisted accounts were not tested. |
| Tenant isolation | Partial: existing in-memory tenant-scope tests ran as part of the API unit suite; cross-workspace isolation against MySQL records was not tested. |
| Performance | Not run: no load or concurrency testing was performed. |

### Test counts

| Suite | Executed | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| Existing API `node:test` suite (latest full rerun) | 208 | 206 | 2 | 0 |
| API Vitest safety tests (previous run; not rerun during API triage) | 3 | 3 | 0 | 0 |
| Playwright Chromium E2E (previous run; not rerun during API triage) | 2 | 2 | 0 | 0 |
| **Combined recorded results** | **213** | **211** | **2** | **0** |

Database and performance checks were blocked/not run; they are not included in the skipped-test count.

## API failure investigation and retest

The original 12 failures were reproduced in focused runs. Ten are fixed or corrected as stale test expectations; the two schedule failures remain open pending confirmation of the intended schedule contract. The complete API suite was rerun with the existing Prisma-generation hook bypassed; 206 of 208 tests passed. No database or external provider was contacted.

| Original failure | Root cause and classification | Fix, files changed, and retest |
|---|---|---|
| Competitor parser: expected exception for score `6` / extra field, got “Missing expected exception” ([test](./apps/api/tests/competitor-intelligence.test.ts#L49)) | **Application validation bug.** `fillAnalysisShape` clamped scores and discarded unrecognized fields before the strict Zod schema saw them. | Validate unsupported fields and out-of-range scores before normalization in [competitor-intelligence.ts](./apps/api/src/services/competitor-intelligence.ts#L112). Focused test passed; the complete suite has only the two schedule failures. |
| Website normalization: expected no `description`; got “Search snippet should not be returned.” ([test](./apps/api/tests/competitor-intelligence.test.ts#L96)) | **Application response bug.** Tavily `content` was returned as a public description, despite the no-snippet contract. | Omit snippets from normalized results and stop using them as fallback competitor overviews in [competitor-web-search.ts](./apps/api/src/services/competitor-web-search.ts), [competitors.ts](./apps/api/src/routes/competitors.ts), and [competitor-research-worker.ts](./apps/api/src/services/competitor-research-worker.ts). Focused test passed; the complete suite has only the two schedule failures. |
| Tavily response: expected no description; got “Private search snippet.” ([test](./apps/api/tests/competitor-intelligence.test.ts#L112)) | **Same application bug** as the preceding row; the mocked provider response confirmed its `content` field was exposed. | Same fix and files as above. Focused test passed; the complete suite has only the two schedule failures. |
| Flyer/brochure: expected 3/6 `group` layers, got 0 ([test](./apps/api/tests/design-document.test.ts#L151)) | **Stale test shape expectation plus application content bug.** The document uses text and shape layers across one flyer page and two brochure sides, not `group` layers. Inspection also found brochure section 4 was never rendered. | Test now checks actual details/panel/text output; brochure cover now renders section 4 in [design-document.ts](./packages/shared/src/design-document.ts) and [design-document.test.ts](./apps/api/tests/design-document.test.ts). Focused test passed; the complete suite has only the two schedule failures. |
| Image preview: expected WebP data URL, got a non-WebP result ([test](./apps/api/tests/image-preview.test.ts#L6)) | **Application bug.** SVG inputs bypassed conversion even when over the preview-size threshold; the conversion also used 1600px dimensions rather than the test’s 480px thumbnail bound. | Large SVGs now pass through Sharp and are resized within 480×480 in [image-preview.ts](./apps/api/src/services/image-preview.ts). Focused test passed; the complete suite has only the two schedule failures. |
| Schedule: expected Mon–Fri at 10:00/13:00/16:00 and 10:00/15:00; got weekend slots and 10:00/20:00 ([test](./apps/api/tests/instagram-autopilot-schedule.test.ts#L5)) | **Schedule contract conflict; likely stale expectation, not environment/dependency.** The implementation spreads a batch across the configured number of consecutive calendar days. Settings default to seven days and support 1–30 days; the test expects weekdays and a different cadence. No repository specification establishes which contract should win. | No business logic or test changed. The failure remains in the focused run and full suite pending confirmation of intended weekday/time behavior. |
| Timezone: expected `2026-05-11T07:30:00.000Z`, got `2026-05-11T14:30:00.000Z` ([test](./apps/api/tests/instagram-autopilot-schedule.test.ts#L24)) | **Same schedule contract conflict, not a timezone-conversion defect.** `14:30Z` is 20:00 in `Asia/Kolkata`, matching the current scheduler’s second daily slot; the assertion expects 13:00 local as part of the unconfirmed weekday cadence. | No business logic or test changed. The failure remains in the focused run and full suite pending schedule-contract confirmation. |
| Facebook OAuth: expected configured `config_id`, got `null` ([test](./apps/api/tests/instagram.test.ts#L19)) | **Application bug.** `FACEBOOK_LOGIN_CONFIG_ID` is documented and configured but was ignored when building the authorization URL. | When a Login for Business ID is configured, URL generation now sends `config_id` and `override_default_response_type=true`; legacy scope-based flow remains the fallback in [facebook.ts](./apps/api/src/services/facebook.ts). Focused test passed; the complete suite has only the two schedule failures. |
| Instagram OAuth: expected two publishing scopes, got five ([test](./apps/api/tests/instagram.test.ts#L81)) | **Outdated test/documentation expectation.** The app also uses Instagram comment, insight, and Inbox messaging features, which correspond to the additional requested permissions. | Kept supported feature permissions; updated the test and setup instructions in [instagram.test.ts](./apps/api/tests/instagram.test.ts) and [README.md](./README.md). Focused test passed; the complete suite has only the two schedule failures. |
| Templates: expected 14 formats, got 13 ([test](./apps/api/tests/template-library.test.ts#L6)) | **Application inventory bug.** `offer-sale` is supported by content generation and design presets but absent from the starter library. | Added an “Offers and sales” `offer-sale` group in [template-library.ts](./apps/api/src/services/template-library.ts). Each format still has 60 choices; pre-existing format IDs/layouts are preserved. Focused test passed; the complete suite has only the two schedule failures. |
| Templates: expected category “Offers and sales”, absent ([test](./apps/api/tests/template-library.test.ts#L16)) | **Same missing format/category bug** as the preceding row. | Same additive `offer-sale` group fix. Focused test passed; the complete suite has only the two schedule failures. |
| Templates: expected at least 12 layouts, got fewer ([test](./apps/api/tests/template-library.test.ts#L28)) | **Application inventory bug.** Twelve layouts were defined but only ten were generated for existing formats. | Added the two remaining treatments to the new `offer-sale` format while retaining 60 templates and stable existing IDs for the other formats in [template-library.ts](./apps/api/src/services/template-library.ts). Focused test passed; the complete suite has only the two schedule failures. |

## Other validation findings

- Both API and web TypeScript checks passed. API lint passed. Targeted lint on the new Playwright/API test files passed.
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

Before any DB-backed test, copy `apps/api/.env.test.example` to `apps/api/.env.test`, use only a dedicated local test account and `smai_test_*` databases/`smai_test_tenant_` shards, verify those targets, and confirm local MySQL is ready. No migration, seed, reset, production connection, or live social/AI provider call was made.
