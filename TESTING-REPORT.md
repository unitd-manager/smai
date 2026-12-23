# SMAI Local Testing Report — Initial Harness

**Date:** 2026-12-21  
**Scope:** Read-only audit followed by approved testing setup phases 1–3. This is an interim report, not a full application acceptance report.

## Follow-up — 2026-12-24: Autopilot schedule resolution

- Corrected weekday allocation in `createInstagramAutopilotSchedule`; posts no longer fall on weekends when weekdays are available in the configured batch window.
- Preserved the `days` batch-window setting, recurring generation weekday/time semantics, and IANA brand-timezone conversion.
- Added a custom-window weekend-boundary test. Focused scheduling tests: 3 passed. Full API suite: 209 passed, 0 failed. API typecheck and lint passed.
- Changed files: `apps/api/src/services/instagram-autopilot-schedule.ts`, `apps/api/tests/instagram-autopilot-schedule.test.ts`, and this report.
- Validation used `npm run test --workspace=@united-technologies/api --ignore-scripts` to bypass the Prisma-generation lifecycle hook. No production service, database, migrations, or seeds were accessed.

## Results

| Category | Result |
|---|---|
| Frontend | Partial: 2 Chromium E2E tests passed. Login/signup/onboarding interactions ran against mocked API responses; other pages and features were not covered. |
| Backend APIs | Pass for the existing API unit suite: 209/209 tests passed after resolving the Autopilot scheduling defect. No live HTTP/API integration suite was run. |
| Database | Not run: no test database was configured or contacted; no migrations or seeds were run. |
| Integration workflows | Partial: mocked signup → onboarding → logo upload → Brand Kit save passed. No database state was verified. |
| Authentication | Partial: mocked login rejection and signup UI flow passed. Live authentication and persisted accounts were not tested. |
| Tenant isolation | Partial: existing in-memory tenant-scope tests ran as part of the API unit suite; cross-workspace isolation against MySQL records was not tested. |
| Performance | Not run: no load or concurrency testing was performed. |

### Test counts

| Suite | Executed | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| Existing API `node:test` suite (latest full rerun) | 209 | 209 | 0 | 0 |
| API Vitest safety tests (previous run; not rerun during API triage) | 3 | 3 | 0 | 0 |
| Playwright Chromium E2E (previous run; not rerun during API triage) | 2 | 2 | 0 | 0 |
| **Combined recorded results** | **214** | **214** | **0** | **0** |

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

- Both API and web TypeScript checks passed. API lint passed. Targeted lint on the new Playwright/API test files passed. After the schedule fix, the API typecheck and lint passed again, and the complete 209-test API suite passed.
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
