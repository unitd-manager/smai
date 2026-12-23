# United Technologies

United Technologies is a multi-tenant social content workspace. Authentication, accounts, memberships, and workspace-to-shard mappings live in a central database; workspaces are assigned to shared tenant databases with a configurable capacity (five by default). Existing per-workspace databases remain available through the controlled cutover process. Local development is restricted to loopback databases. Production configuration is restricted to the configured aaPanel MySQL host.

The logged-in app includes Overview, Create, Content Plans, Content Sets, Content, Designs, Videos, Media Library, Gallery, Import files, Templates, Calendar, Posts and Queue, Social Accounts, Approvals, Inbox, Analytics, Listening, Brand Profile and Brand Kit, Team, Billing and Plan, and Settings. Workspace owners and admins also see System Status; configured super-admin accounts see administrative pages. New and returning users must complete the required brand foundation before workspace tools and creation APIs become available. The dashboard surfaces live publishing counts, a week-by-week post calendar, account connection status, and brand-aware recommendations; it does not invent performance metrics. Gallery is a separate collection: assets can be moved from Media Library to Gallery and moved back without duplication. The top bar includes a Gallery shortcut, active-page label, tool search, and account menu. Settings includes appearance preferences, account details, password changes, and self-service account deletion. Account deletion verifies the current password and explicit confirmation, preserves workspace data, and requires transferring workspace ownership first; reseller owners must contact support. Appearance settings include light/dark/system modes, multiple color palettes, custom colors, and workspace-default or user-specific preferences. Each sidebar route has its own screen or tailored workflow guidance, with unconfigured integrations identified rather than presented as working. The starter library provides 60 named template variants for each of 14 formats, with original compositions, palette variations, format shelves, and search/filter browsing. Instagram Autopilot includes a one-time test action in the Library and an optional recurring mode in the brand profile. It can generate 13 posts per batch (11 static-format creatives and two rendered Reels), schedule three posts each Monday through Wednesday and two each Thursday and Friday using the brand time zone, and send one approval batch to the workspace owner grouped by day. It does not publish until the batch is approved. During the 14-day trial, app-level monthly AI generation quotas do not apply; the trial still expires at its configured end, and AI provider, platform, setup, and security limits still apply. Autopilot also requires an Instagram Professional account, email delivery configuration, and public HTTPS media hosting. Video rendering uses temporary local working files; completed videos are uploaded to S3-compatible storage when configured. See [PROGRESS.md](./PROGRESS.md) for verified features and remaining work.

Campaigns is a dedicated workspace tool. It generates multi-format, multi-platform drafts with Cloudflare Workers AI, then falls back to configured Groq and OpenAI providers. It saves the goal, date range, channels, and suggested post dates in Content Plans. All providers validate output before saving; generation errors never save fallback copy. Plans can be activated or archived, but their suggested dates do not create scheduled posts. Create includes per-platform feed previews for review; these are illustrative previews rather than pixel-accurate platform replicas. See [PROGRESS.md](./PROGRESS.md) for the batch-level limitations and remaining work.

## Multi-provider text generation

Social drafts, campaigns, platform-specific caption regeneration, competitor analysis, layout planning, and Idea to MP4 scripts use Cloudflare Workers AI first, then optional Groq and OpenAI fallbacks. Configure `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with Workers AI permissions in `apps/api/.env`. The default text model is `@cf/meta/llama-3.3-70b-instruct-fp8-fast`; image generation uses `@cf/black-forest-labs/flux-1-schnell`, and reference-image generation uses `@cf/runwayml/stable-diffusion-v1-5-img2img`. Model IDs can be overridden with the corresponding `CLOUDFLARE_*_MODEL` variables. Add `GROQ_API_KEY` and/or `OPENAI_API_KEY` to enable text fallbacks. OpenAI API usage may incur charges and is not guaranteed to have a free tier. Provider tokens stay server-side and are never returned to the browser or logged. Transient 429/503 errors are retried with bounded backoff for content generation; invalid JSON/schema output is retried before switching providers. If every configured provider fails, generation returns an actionable error and saves no draft. Active trial workspaces have no app-level monthly AI generation quota during the 14-day trial; this does not remove provider limits or extend the trial. Every generated draft remains editable and requires an explicit user action before scheduling or publishing.

## Campaign intelligence and integration limits

Campaigns can generate and persist a goal-led strategy, three scored creative concepts, audience hypotheses, positioning and CTAs, channel/funnel recommendations, a day-by-day content sequence, execution tasks assigned to workspace members, optional paid-media advice, experiments, and readiness checks. The strategy is saved as a workspace-scoped Content Plan before content production; daily drafts and dates are attached as they are generated, so partial work can be reopened and continued. Campaigns can be reviewed, edited, approved, duplicated, and exported. Approval does not publish: approved drafts must still pass through the existing Content Plans/approvals workflow.

The campaign strategist uses the submitted brief, saved brand profile, existing generated content/media inventory, active Marketing Brain recommendations, and prior campaign plans. There is no external trend, keyword-volume, or competitor research connector. Generated audience insights, concept scores, paid-media advice, and timing guidance are recommendations or hypotheses, not verified market research. Instagram is the only live social publisher in this project; other selected channels receive drafts only. Campaign-attributed reach, engagement, leads, conversions, and return are not inferred from unrelated analytics and remain unavailable until a source can reliably associate those measurements with a campaign.

Historical content already stored in a workspace is not deleted by this update. Imported media records and visual layout templates are not generated copy; starter templates supply composition metadata only. The existing deterministic Marketing Brain rules and local seasonal calendar provide planning metadata, not generated captions or scripts. Non-Instagram publishing simulations remain clearly labeled as simulations.

## Deployment status and data safety

The prior Render/shared-database deployment instructions are obsolete for the database-per-workspace architecture. Production deployment and migration must use the staged aaPanel workflow below; do not run it directly on live until the same release has passed against a restored staging copy and the source, central, tenant, and S3 backups are verified.

Prisma clients are generated for both schemas during build. To create a schema change locally, use `npm run prisma:migrate:dev --workspace=@united-technologies/api -- central --name <migration_name>` or `npm run prisma:migrate:dev --workspace=@united-technologies/api -- tenant --name <migration_name>`. Tenant migration development uses a dedicated local `smai_tenant_migrations` database; it does not migrate any customer's tenant. Migration creation skips client regeneration to avoid Windows DLL locks; regenerate clients with `npm run prisma:generate:tenants --workspace=@united-technologies/api` after stopping a running API, or let the build generate them. Commit the generated migration files. Apply central migrations in production with `npm run prisma:migrate:central:deploy --workspace=@united-technologies/api -- --apply --confirm-database <central_database_name>`. That command is production-only, requires all database URLs to match `AAPANEL_MYSQL_HOST` (treating `localhost` and `127.0.0.1` as equivalent; ports may differ), and refuses to target the legacy source or provisioner database. Production tenant migrations are applied by the provisioning worker, which retries and updates `schemaVersion` for existing ready tenants.

For a test-only reset where tenant content may be discarded, `npm run tenant:rebuild-existing-test-workspaces --workspace=@united-technologies/api -- --check` reports the number of workspaces to re-home and required shard groups without changing data. After applying central migrations and stopping the API, the explicitly confirmed apply command is `npm run tenant:rebuild-existing-test-workspaces --workspace=@united-technologies/api -- --apply --confirm-central-db <central_database_name> --confirm-test-tenant-reset YES --confirm-api-stopped YES`. It keeps central users/workspaces and the old tenant databases untouched, but queues each legacy workspace against a fresh grouped shard; tenant content in the new shards starts empty. Restart the API to let its provisioning worker create each shard, apply tenant migrations, and initialize each workspace. Affected workspaces return a temporary unavailable response until their mappings are READY. Do not remove the old tenant databases until the new shards have been verified.

The legacy `prisma:migrate:existing-local-data` importer is restricted to local development and provisions per-workspace databases; it is not the grouped-shard production cutover. For an existing installation, use the test-only reset procedure above only when tenant content is explicitly disposable. For a preservation migration, a grouped, dry-run-first importer still needs to be designed and rehearsed; do not use the legacy importer for that purpose. Keep the application unavailable/read-only for any central mapping cutover. The migration commands do not transform design JSON or preview URLs that already inline base64 artwork; see the storage limitation below.

Development uploads and generated artwork up to 100 MB use the local filesystem (`MEDIA_STORAGE_DIR`, default `apps/api/uploads`) when S3-compatible storage is not configured; when it is configured, these files are stored there instead. Set `MEDIA_STORAGE_PROVIDER=local` to force local storage for isolated development or migration tests even if S3 credentials are present; production rejects this setting. New uploaded and generated originals are not written as `MediaAsset.fileData` blobs in tenant MySQL. The legacy schema also retains large JSON/text payloads in fields such as `Design.designJson`, `ContentVersion.snapshot`, and `PostTarget.media`; moving `MediaAsset.fileData` alone therefore does not eliminate tenant-database growth. Those payloads require a separate, format-aware S3 externalization before the no-growth goal is met. Larger direct-to-browser uploads require private S3-compatible storage. Production requires S3-compatible storage for media. Configure `S3_BUCKET`, `S3_REGION`, and provider credentials (plus `S3_ENDPOINT` when required). Configure bucket CORS to allow `PUT` from the web app origin and the signed `Content-Type`, `x-amz-meta-workspaceid`, and `x-amz-meta-ownerid` headers. For Cloudflare R2, use the account endpoint, region `auto`, and path-style addressing as required by the provider. Keep the bucket private and never commit credentials.

Existing database-backed uploads and locally rendered videos remain readable. The controlled importer verifies and puts legacy `MediaAsset.fileData` into S3 before clearing those blobs from tenant rows. For an already-migrated installation, preview the backfill with `npm run media:backfill:s3` from `apps/api`; run `npm run media:backfill:s3 -- --apply` to copy and verify each object before clearing a database blob or removing a local video. This command is opt-in and should be run with a current database backup and the existing rendered-video directory available. There is no application-wide storage quota; object storage is billed and capacity-limited by the provider. Existing AI generation controls remain in place, including applicable plan allowances and provider credits/costs.

The web app forwards browser `/api/*` requests through a same-origin runtime proxy, including authentication cookies and streamed media. This is important on Render because the web and API `onrender.com` subdomains are separate browser sites; direct cross-site API cookies can be blocked and cause a successful sign-in to bounce back to the sign-in page. Keep `NEXT_PUBLIC_API_BASE_URL` set to the API origin in the web service and `WEB_ORIGIN` set to the exact web origin in the API service. While a signed-in dashboard is open, it checks connected Instagram media every five minutes and marks locally published Instagram targets that no longer appear in the account's media list; it preserves local history and other platform targets. Newly published posts are allowed ten minutes to appear in Instagram's media list before a deletion check applies. Instagram does not provide this integration with a media-deletion webhook, so this check does not run while the app is closed and may be delayed if Instagram is unavailable. This is a test deployment, not a production hosting setup. Free Render services can sleep, have limited CPU and memory, and do not provide durable local disk. Configure S3-compatible storage for durable uploaded and generated media; always-on background processing still requires suitable hosting. Real Instagram publishing also depends on Meta app roles, permissions, account eligibility, and access review; a successful deploy alone does not guarantee posts or analytics access.

Historical single-database migration note: do not execute the following SQL or `prisma migrate resolve` against the tenant architecture or production. Production rollout and any existing-workspace data migration are deferred for separate review. Use only the guarded local migration commands in the Windows setup section.

<details>
<summary>Retired single-database migration reference — do not run</summary>

```sql
SELECT TABLE_NAME, COLUMN_NAME
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND ((TABLE_NAME = 'MediaAsset' AND COLUMN_NAME = 'fileData')
    OR (TABLE_NAME = 'PostTarget' AND COLUMN_NAME = 'mediaAssetId'));

SELECT INDEX_NAME
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'PostTarget'
  AND INDEX_NAME = 'PostTarget_mediaAssetId_idx';

SELECT CONSTRAINT_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'PostTarget'
  AND CONSTRAINT_NAME = 'PostTarget_mediaAssetId_fkey'
  AND REFERENCED_TABLE_NAME = 'MediaAsset';
```

Apply only the missing statements, individually:

```sql
ALTER TABLE `MediaAsset` ADD COLUMN `fileData` LONGBLOB NULL;
ALTER TABLE `PostTarget` ADD COLUMN `mediaAssetId` VARCHAR(191) NULL;
ALTER TABLE `PostTarget` ADD INDEX `PostTarget_mediaAssetId_idx` (`mediaAssetId`);
ALTER TABLE `PostTarget`
  ADD CONSTRAINT `PostTarget_mediaAssetId_fkey`
  FOREIGN KEY (`mediaAssetId`) REFERENCES `MediaAsset`(`id`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
```

This historical procedure is not valid for the tenant architecture. Do not run these SQL statements or resolve the migration.

</details>

## Design document foundation

The shared `DesignDocument` version 1 type stores a palette and ordered pages with physical pixel dimensions, backgrounds, and typed layers. The current SVG renderer validates input, encodes user text safely, and handles the core generated layout, text, shapes, images, frames, groups, tables, and chart primitives. Carousel pages share one document and can be paged through and exported individually or together as a multi-page PDF. Flyer copy is arranged in three columns, while brochure copy fills six panels across both sides. Legacy saved design records are converted in API responses and kept intact in MySQL. The full editor, locally bundled font kit, advanced image/text effects, QR generation, and complete print/export parity are not implemented yet; see the Batch A status in [PROGRESS.md](./PROGRESS.md).

## Windows development setup

Requirements: Node.js 20 or newer, npm, and MySQL 8 or a compatible XAMPP MariaDB service running locally. Local API database URLs must use loopback hosts.

1. Create the local central database in MySQL:

   ```sql
   CREATE DATABASE united_technologies_central CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   ```

   The tenant provisioning worker creates a shared tenant shard database when capacity is needed (five workspaces per shard by default). Do not pre-create tenant databases.

2. From PowerShell in the repository root, install packages and configure the API:

   ```powershell
   npm install
   Copy-Item apps\api\.env.example apps\api\.env
   Copy-Item apps\web\.env.example apps\web\.env.local
   ```

3. Edit `apps\api\.env` and set explicit local values for `CENTRAL_DATABASE_URL` and `TENANT_DATABASE_ADMIN_URL` (the local MySQL `mysql` system database), `TENANT_DATABASE_TARGET=local`, and a fresh 64-character hexadecimal `TENANT_DB_ENCRYPTION_KEY`. Keep `DATABASE_URL` local as well. Set `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` to different random secrets of at least 32 characters. Keep `COOKIE_SECURE=false` for local HTTP. Never point development configuration at aaPanel or another remote host.

   To enable real Magic Hour generation in Video Studio, set `MAGIC_HOUR_API_KEY` in `apps\api\.env` to your [Magic Hour API key](https://magichour.ai/developer?tab=api-keys), then restart the API. The key is read only by the backend and must never be added to the web app environment or committed. Magic Hour calls can use account credits. Product image, text-to-video, Talking Photo, and Lip Sync jobs are asynchronous and their finished files are copied into the app's Gallery.

4. To test Meta OAuth while developing locally, expose the local API through a public HTTPS tunnel and configure a Meta Business app with Instagram Login. This does not connect the app to a production database. Add this exact redirect URI in Meta's Instagram business login settings:

   ```text
   https://YOUR_API_HOST/api/social-accounts/instagram/callback
   ```

   In `apps\api\.env`, set `PUBLIC_API_URL` to that HTTPS API origin, `INSTAGRAM_REDIRECT_URI` to the callback above, `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` from Meta, and `SOCIAL_TOKEN_ENCRYPTION_KEY` to a new random 32-byte key encoded as 64 hexadecimal characters. For example, generate the encryption key in PowerShell with:

   If your web app is hosted on a stable custom domain and proxies `/api/*` to the API, you can use the web domain as the public API origin instead. Set `PUBLIC_API_URL` to the web origin and `INSTAGRAM_REDIRECT_URI` to `https://YOUR_WEB_DOMAIN/api/social-accounts/instagram/callback`. The web deployment must proxy both `/api/*` and `/health` to the API; this project provides the `/health` proxy route for that setup.

   ```powershell
   $bytes = New-Object byte[] 32
   $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
   $rng.GetBytes($bytes)
   [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
   ```

   Add Instagram Login to the Meta app and request `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`, `instagram_business_manage_insights`, and `instagram_business_manage_messages`. The app uses these for account/media access, publishing, post comments and insights, and Inbox messaging. Use an Instagram Professional (Business or Creator) account and grant your Meta app user/tester access while the app is in Development mode. Use Meta's App Review and Advanced Access for accounts outside the app's roles. Never commit or share the app secret or encryption key.

5. To connect Facebook Pages during local testing, configure the same Meta app with Facebook Login and register this exact callback URL:

   ```text
   https://YOUR_API_HOST/api/social-accounts/facebook/callback
   ```

   Set `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `FACEBOOK_LOGIN_CONFIG_ID`, and `FACEBOOK_REDIRECT_URI` in `apps\api\.env`; use the Facebook callback above for `FACEBOOK_REDIRECT_URI`. Keep the same `SOCIAL_TOKEN_ENCRYPTION_KEY` used by Instagram, and use `FACEBOOK_GRAPH_API_VERSION` only when intentionally selecting a different supported Graph API version. The Login for Business configuration controls the requested permissions; user and Page access tokens are stored encrypted. Instagram competitor Business Discovery still requires its own eligible linked professional account and Meta app permissions.

   **Competitor analytics setup:** Competitor Intelligence automatically searches for up to six competitors when the page is opened and an industry, product, or business description is saved in Brand Profile. Configure `TAVILY_API_KEY` for discovery, `YOUTUBE_DATA_API_KEY` for public YouTube channel/video statistics, and `X_API_BEARER_TOKEN` for public X posts. Instagram competitor posts use Facebook Login Business Discovery as described above. Facebook, LinkedIn, TikTok, and Pinterest profile links are saved, but this app does not have approved competitor-data API connectors for them. API coverage and visible counts vary by account and platform.

   For local API development, `PUBLIC_API_URL` must be an active public HTTPS tunnel that forwards to the local API. Temporary tunnel URLs expire; update this setting and restart the API whenever the tunnel URL changes. Instagram cannot fetch media from `localhost`.

6. Generate the central and tenant Prisma clients, apply only the guarded local central migrations, and seed the local administrator. Tenant schemas and starter templates are applied automatically by the provisioning worker for each workspace.

   ```powershell
   npm run prisma:generate:tenants --workspace=@united-technologies/api
   npm run prisma:migrate:central --workspace=@united-technologies/api
   npm run prisma:seed --workspace=@united-technologies/api
   ```

   The central migration script refuses production and non-loopback databases. For schema edits, create committed central or tenant migrations using `npm run prisma:migrate:dev --workspace=@united-technologies/api -- central --name <migration_name>` or `... -- tenant --name <migration_name>`; tenant migration development creates and uses the disposable local `smai_tenant_migrations` database. Direct production tenant migrations are disabled; the provisioning worker migrates new tenants and upgrades existing tenant schemas.

   To preserve accounts and workspace data from an existing local single-database setup, stop the API and keep `DATABASE_URL` pointed at that local source database. First create a non-empty SQL backup, then run a read-only dry run:

   ```powershell
   $env:LOCAL_MIGRATION_BACKUP = "C:\path\to\local-database-backup.sql"
   npm run prisma:migrate:existing-local-data --workspace=@united-technologies/api
   ```

   Review the source record counts. Only after confirming the backup and counts, apply the migration:

   ```powershell
   npm run prisma:migrate:existing-local-data --workspace=@united-technologies/api -- --apply
   ```

   This guarded command requires the API to be stopped, verifies that source and central databases are distinct local MySQL databases, provisions one tenant database per existing workspace, and moves database-backed media into local storage or configured S3. It never writes to the source database. For production, use only the explicit staging-first aaPanel workflow documented above.

7. Install FFmpeg and configure offline Piper narration for Video Studio:

   ```powershell
   winget install Gyan.FFmpeg
   winget install Python.Python.3.12
   py -3.12 -m pip install piper-tts
   New-Item -ItemType Directory -Force apps\api\assets\voices
   Push-Location apps\api\assets\voices
   py -3.12 -m piper.download_voices en_US-libritts_r-medium
   Pop-Location
   ```

   Restart PowerShell and the API after installing FFmpeg so `ffmpeg` and `ffprobe` are on `PATH`. Set `PIPER_EXECUTABLE` to the installed `piper.exe` path. `PIPER_MULTISPEAKER_VOICE_MODEL` may point to the downloaded `.onnx` file; when unset, the API uses `apps\api\assets\voices\en_US-libritts_r-medium.onnx` if present. Keep the matching `.onnx.json` beside the model. Video narration uses free, local Piper inference only; there are no paid text-to-speech API integrations. The bundled LibriTTS-R medium model exposes five different US English speakers. The LibriTTS-R dataset is licensed CC BY 4.0 (see [its Piper model card](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/libritts_r/medium) and [CC BY 4.0 terms](https://creativecommons.org/licenses/by/4.0/)); retain attribution and review the license before commercial distribution.

   Add a Pexels API key to enable stock photos and clips in the existing guided video flow; the Idea to MP4 workflow always uses locally drawn scenes and never inserts stock footage. Remotion renders H.264 MP4 files through the system FFmpeg binaries. Each render bundles to its own local per-job directory, which the renderer uses directly rather than the web application's origin; the first render may automatically download Remotion's Chrome Headless Shell. The music manifest is `apps\api\assets\music\manifest.json`; add only royalty-free tracks you are licensed to use and record the title, mood, duration, and license note for every file. The included background tracks are original synthesized compositions, each with a distinct arrangement.

8. In two PowerShell windows at the repository root, start the services:

   ```powershell
   npm run dev --workspace=@united-technologies/api
   ```

   ```powershell
   npm run dev --workspace=@united-technologies/web
   ```

   Open `http://localhost:3000`. The API listens at `http://localhost:4000`.

## Environment variables

| App | Variable | Purpose |
|---|---|---|
| API | `NODE_ENV` | Runtime mode (`development`, `test`, or `production`) |
| API | `API_PORT` | HTTP port (default 4000) |
| API | `WEB_ORIGIN` | Exact frontend origin allowed by CORS |
| API | `PUBLIC_API_URL` | Public HTTPS API origin Instagram can fetch post images from; defaults to Render's `RENDER_EXTERNAL_URL` when present |
| API | `FFMPEG_PATH` / `FFPROBE_PATH` | Optional full executable paths when FFmpeg is not on `PATH` |
| API | `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET` | Instagram Login credentials from the Meta Business app |
| API | `INSTAGRAM_REDIRECT_URI` | Exact callback URL registered in Meta |
| API | `FACEBOOK_APP_ID` / `FACEBOOK_APP_SECRET` | Facebook Login credentials from the Meta app |
| API | `FACEBOOK_LOGIN_CONFIG_ID` | Facebook Login for Business configuration ID (`3792260950911586`) |
| API | `FACEBOOK_REDIRECT_URI` | Exact Facebook callback URL registered in Meta |
| API | `FACEBOOK_GRAPH_API_VERSION` | Facebook Graph API version (default `v26.0`) |
| API | `TAVILY_API_KEY` | Search provider key for automatic competitor website discovery |
| API | `YOUTUBE_DATA_API_KEY` | YouTube Data API key for public channel/video statistics |
| API | `X_API_BEARER_TOKEN` | X API bearer token for recent public account posts and metrics |
| API | `SOCIAL_TOKEN_ENCRYPTION_KEY` | 32-byte hex key used to encrypt connected social tokens at rest |
| API | `INSTAGRAM_GRAPH_API_VERSION` | Instagram Graph API version (default `v26.0`) |
| API | `PRODUCT_NAME` | API log and seeded-admin product label |
| API | `SUPER_ADMIN_EMAIL` | Product super-admin email; enables manual customer plan activation and exempts its owner root workspace from trial expiry |
| API | `CREATOR_WORKSPACE_ID` | Exact root workspace ID to exempt from trial expiry when the creator login differs from its stored owner email |
| API | `DATABASE_URL` | Local-only Prisma compatibility URL; runtime database clients use explicit central and tenant settings |
| API | `CENTRAL_DATABASE_URL` | Central local MySQL database in development; must use the configured aaPanel MySQL host in production |
| API | `TENANT_DATABASE_ADMIN_URL` | Local MySQL provisioner URL in development; aaPanel MySQL administrative URL in production |
| API | `TENANT_DATABASE_TARGET` | Must be `local` outside production and `aapanel` in production |
| API | `TENANT_DB_ENCRYPTION_KEY` | 32-byte hexadecimal key for encrypting tenant connection details and provisioning bootstrap data |
| API | `TENANT_DB_MAX_CLIENTS` / `TENANT_DB_CONNECTION_LIMIT` | Bounds the tenant Prisma client cache and per-tenant pool |
| API | `MEDIA_STORAGE_DIR` | Local filesystem root for development uploads; production uses required object storage |
| API | `JWT_ACCESS_SECRET` | Access-cookie JWT signing secret, at least 32 characters |
| API | `JWT_REFRESH_SECRET` | Refresh-token signing secret, at least 32 characters |
| API | `COOKIE_SECURE` | Set `true` behind HTTPS; use `false` for local HTTP |
| API | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID used by Workers AI |
| API | `CLOUDFLARE_API_TOKEN` | Server-side API token with Workers AI permissions |
| API | `CLOUDFLARE_TEXT_MODEL` | Text model (default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`) |
| API | `CLOUDFLARE_IMAGE_MODEL` | Text-to-image model (default `@cf/black-forest-labs/flux-1-schnell`) |
| API | `CLOUDFLARE_REFERENCE_IMAGE_MODEL` | Image-to-image model for reference artwork |
| API | `GROQ_API_KEY` | Optional server-side fallback for text generation |
| API | `GROQ_MODEL` | Groq fallback model (default `llama-3.3-70b-versatile`) |
| API | `OPENAI_API_KEY` | Optional final fallback for text and video-script generation; API usage may be billable |
| API | `OPENAI_MODEL` | OpenAI fallback model (default `gpt-4o-mini`) |
| API | `PIPER_EXECUTABLE` | Piper command or executable path (default `piper`) |
| API | `PIPER_VOICE_MODEL` | Local Piper `.onnx` model path for offline narration |
| API | `PIPER_MULTISPEAKER_VOICE_MODEL` | Optional path to the Piper multi-speaker `.onnx` model |
| API | `RHUBARB_EXECUTABLE` | Optional Rhubarb Lip Sync command or full path (default `rhubarb`; checked on System Status) |
| API | `PEXELS_API_KEY` | Optional Pexels API key for stock photos and video clips in the guided video flow; Idea to MP4 uses local illustrations |
| API | `SEED_ADMIN_EMAIL` | Email for the local seeded workspace administrator |
| API | `SEED_ADMIN_PASSWORD` | Local seed password (12–72 UTF-8 bytes) |
| Web | `NEXT_PUBLIC_API_BASE_URL` | API origin used by browser requests |

`supportEmail` and `websiteUrl` in the shared brand configuration are placeholders (`example.com`) and must be replaced with United Technologies' real contact details before launch. The supplied United Technologies logo mark is installed in `apps/web/public/brand/logo.png` and is shown with a readable company and product wordmark.

The public pricing page does not invent subscription rates: it explains that rates are not yet published and that billing is still in development. Configured super-admins can manually activate a customer plan after confirming payment, but this does not process or verify payment. The Contact page likewise does not link to the placeholder support address.

Expired app sessions attempt one shared refresh request before protected API calls are retried; if the session cannot be refreshed, the user is returned to sign-in. Appearance preferences are stored per user, with an optional owner-managed workspace default. Midnight blue and violet is the default dark palette; users can select other palettes or customize colors. The dashboard uses shared semantic theme tokens, inline tool search, and supports light, dark, or system color mode.

## Local automated testing

The repository includes three separate test entry points:

- `npm test` runs the existing API `node:test` suite. Its API pretest hook splits schemas and generates Prisma clients; it does not apply database migrations.
- `npm run test:api:vitest` runs the new Vitest unit tests. Test mode loads only `apps/api/.env.test`, never `apps/api/.env`; absent test settings use loopback-only, test-named database URLs. The test process refuses non-loopback DB hosts, central/admin DB names other than `smai_test` or the `smai_test_` prefix, and tenant prefixes other than `smai_test_tenant_`.
- `npm run test:e2e` runs the Chromium Playwright suite with one worker, screenshots/traces on failure, API and browser diagnostics, and an HTML report at `playwright-report/index.html`. It starts an isolated local Next.js frontend on port 3100 with a separate `.next-playwright` build directory; the starter login/signup/onboarding tests mock API responses and do not write to MySQL or call external providers. `npm run test:e2e:report` opens the report.

Playwright is restricted to `http://localhost`, `http://127.0.0.1`, or IPv6 loopback through `PLAYWRIGHT_BASE_URL`. Do not point it at a deployed host. To prepare test-only API settings, copy `apps\api\.env.test.example` to `apps\api\.env.test` (without overwriting an existing file) and use credentials restricted to the test databases. Do not copy production credentials. The example uses `smai_test_central` and the `smai_test_tenant_` shard prefix; create and verify these local databases explicitly before adding DB-backed tests. No test command creates databases, runs migrations, seeds accounts, or resets data automatically.

DB-backed CRUD, migrations, tenant isolation against real records, and full publishing workflows were not run during this setup. No `apps/api/.env.test` was created and the test database was not contacted, so those areas remain unverified. Frontend API calls in the initial browser tests are intentionally mocked and must not be reported as live integrations.

## Implemented screens and runtime behavior

- **Agency and individual accounts:** Individual signup creates one independent workspace. Agency signup creates an agency workspace and reseller record; agency owners can create separate client workspaces and switch between them. Client workspaces isolate brands, content, social accounts, media, and team memberships. Each client workspace inherits the agency workspace subscription status and plan instead of creating another billing subscription. Agency owners can invite client members to a selected client workspace through the existing Team flow.
- **Trials and manual activation:** Signup starts a 14-day trial. Expired trial workspaces remain available in read-only mode with their data intact. A configured `SUPER_ADMIN_EMAIL` can activate Starter, Pro, Agency, or Enterprise for a selected customer workspace after confirming payment outside the app. The configured super-admin's own root workspace is exempt from trial expiry; `CREATOR_WORKSPACE_ID` can instead scope the exemption to one exact creator root workspace when its stored owner email differs. Customer workspaces remain subject to their own trials.

## Reliability and diagnostics (Batch 0 in progress)

- Video renders use persisted attempts, worker heartbeats, a 30-minute deadline, two automatic retries with backoff, cooperative cancellation, and cleanup of temporary or partial output after normal worker failures. The open render streams stage and percentage updates over server-sent events; queue polling remains active as a fallback.
- Publishing jobs use the existing MySQL queue, refresh their lock heartbeat while a provider call is active, recover stale jobs, and stop after the initial attempt plus two retries. Provider-side outcomes can still be ambiguous if an external platform accepts a request but the network response is lost.
- Workspace owners and admins can open **System Status** to check the database, disk space, FFmpeg/FFprobe, Remotion Chromium, Piper and its configured model, the optional Rhubarb executable, music assets, configured providers, and connected Instagram token validity. The first render may download Remotion's Chrome Headless Shell, and API startup checks do not prevent the server from starting when an optional dependency is missing.
- Browser API calls time out after two minutes by default (five minutes for binary uploads). Only safe reads are automatically retried; writes are not retried automatically to avoid duplicate posts or uploads. A connection banner, route error boundary, and explicit retry actions provide recovery paths. Provider error details are logged server-side and replaced with actionable customer-facing messages for social publishing and account sync.
- Reliability is still being validated. The full database restart/failure-injection tests, resource-pressure safeguards, design/import/analytics background queues, navigation smoke suite, and 20-video/50-design soak test have not been completed. Do not treat this implementation as a production uptime guarantee; see [PROGRESS.md](./PROGRESS.md) for the current gate status.

- **Overview, Create, Content, Designs, and Templates:** working database-backed or navigation flows. Create supports platform previews, first comments, poster copy, and exact template application. Flexible generation offers three distinct style directions; template-driven generation saves one corresponding design. Carousel artwork is a navigable 5–6-page design with an arrow-operated large preview, individual slide downloads, and multi-page PDF export. Brochures and flyers lay out content panels in designed formats. Generated artwork uses the built-in SVG renderer; image-generation providers remain unconfigured.
- **Calendar and Posts and Queue:** create scheduled posts, view status/target results, cancel scheduled posts, retry failed targets, and remove post records from the app. A published post stays on its social platform when its record is removed here; active publishing is protected. The calendar has a styled day-details dialog and date-prefilled create actions. Instagram publishes images, carousels, and Reels to a connected Professional account when OAuth and public media hosting are configured; other platform integrations remain simulated.
- **Social Accounts:** branded platform icons are shown. Instagram Login supports OAuth, encrypted token storage, token refresh, single-image publishing, multi-slide carousel publishing as one swipeable Instagram post, and Instagram Reels publishing. The remaining platform integrations are not enabled.
- **Brand Profile and Brand Kit:** existing onboarding/profile flow.
- **Video Studio:** The Idea to MP4 workflow accepts a short business brief, 1-5 minute duration, language, vertical/horizontal format, conversation tone, three local Piper voices, and a choice of procedural 3D or illustrated characters. Users do not need to create characters: Cloudflare Workers AI casts two or three distinct, editable cartoon personas for each story, with Groq/OpenAI as configured fallbacks. The script, character names and looks, dialogue, and scenes can be reviewed and edited before a background render; progress, preview, and download are available, and nothing posts automatically. The final MP4 is checked for silent gaps and duration drift. The 3D characters are drawn from original procedural geometry; no third-party character models or assets are bundled.
- **Video screenplay limitations:** The local Idea to MP4 voice provider is Piper; OpenAI and ElevenLabs speech generation, per-character tone previews, and cost estimates are not implemented. Dialogue timing is aligned to measured speech turns, while mouth movement is an animated talking cue rather than phoneme-accurate lip sync. The procedural characters are not photorealistic and the product does not generate realistic human footage. The Avatar Studio, saved custom characters, artwork import, and user-authored model editing are not implemented. Existing characters or studio designs are not recreated. There is no live interactive conversation: output is a reviewed, queued MP4. The HASNA example and six-industry visual/audio acceptance suite remain outstanding quality gates.
- **3D rendering licenses:** `@remotion/three` (MIT), `@react-three/fiber` (MIT), and Three.js (MIT) provide rendering infrastructure. Characters are original geometry authored in this repository; no external model license or paid avatar service is required. The Remotion core/renderer dependency is under Remotion's separate custom license: its current free tier covers individuals, organizations with up to three employees, and specified nonprofit/evaluation use; other for-profit companies require a company license. Verify eligibility and licensing before selling or deploying the product. Headless rendering requests Chromium's ANGLE WebGL backend; the illustrated style remains selectable as a compatibility fallback.
- **Media Library, Gallery, and Import files:** rendered MP4 playback and downloads are available alongside generated content and design assets. Media Library and Gallery are separate workspace collections; move items between them from the asset details. Gallery includes actions to prepare supported content for posting or download files. The dedicated **Import files** sidebar item opens a focused uploader and imported-file list; the full Media Library also includes the same importer. Import JPEG, PNG, WebP, MP4, PDF, MP3, or WAV files up to 5 GB each; files over 100 MB require configured S3-compatible storage. When S3 is configured, new uploads and generated videos are stored in the private bucket, with metadata in MySQL. Existing database-stored files remain supported and can be copied with the opt-in backfill command above. Imported images and MP4s can be prepared with a caption and scheduled for Instagram; PDFs are reference files only, and other social-platform integrations remain simulated. Browser downloads remain in the browser's configured download location.
- **Analytics:** dedicated dashboard with verified live publishing counts and publishing activity; views, reach, likes, comments, shares, and clicks are clearly marked unavailable until a platform grants the required insights permissions and endpoints are integrated. Demo-publisher statuses are excluded from live results.
- **Approvals, Content Plans, Inbox, Listening, Team, Billing and Plan, Settings, and super-admin pages:** navigation is present, with feature depth varying by screen.
- To use Cloudflare Workers AI locally, add your account ID and API token to `apps/api/.env` as `CLOUDFLARE_ACCOUNT_ID=...` and `CLOUDFLARE_API_TOKEN=...`. Give the token Workers AI permissions (Read and Edit). The supplied user-token verification endpoint validates a token but does not confirm Workers AI access; test a model through the account-scoped Workers AI API. Optionally add `GROQ_API_KEY` and `GROQ_MODEL`, then `OPENAI_API_KEY` and `OPENAI_MODEL`, for a Cloudflare Workers AI → Groq → OpenAI fallback chain. OpenAI API usage may be billable; check the provider's current pricing and project limits before adding a key. Keep all credentials on the API server; never add them to web environment variables, client code, or source control. Transient 429/503 errors are retried with bounded backoff for content generation; invalid responses are validated and retried before fallback. If all configured providers fail, the app returns an error instead of demo or template copy. Active trials have no app-level monthly AI generation cap; provider limits and the 14-day trial expiry still apply. See Cloudflare's [Workers AI OpenAI-compatible endpoints](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/), [JSON mode](https://developers.cloudflare.com/workers-ai/features/json-mode/), and [image generation](https://developers.cloudflare.com/workers-ai/models/flux-1-schnell/) documentation.
- Scheduled post approvals are platform-neutral: the Post Approvals page and grouped email review show each selected channel. Configure the workspace recipient under Settings → Publishing; it defaults to the signed-in account email. When Gmail or Resend is configured in `apps/api/.env`, the recipient receives a grouped preview email as posts enter the next seven-day window. The secure batch link previews every post and allows approving or requesting changes for the whole batch. Unanswered posts remain on hold and receive reminders every 12 hours until their scheduled time; they are never auto-published without approval. Approval links expire after 14 days. Live publishing currently supports Instagram only, and still requires a connected eligible account and supported media.
- Live Instagram publishing uses short-lived signed public-media URLs and converts generated SVG design pages to JPEG for Meta. Carousel pages are uploaded as child media containers and published together as one Instagram carousel with a single caption and hashtag list. Reel videos are served through signed HTTPS URLs and published after Instagram finishes processing their media containers. The API must be reachable over HTTPS from Meta; local `localhost` URLs cannot be fetched by Instagram. OAuth app review, permissions, and account eligibility remain subject to Meta's requirements.
- Video Studio's **Post now** and **Schedule** actions publish videos as Instagram Reels to a connected Instagram Professional account. Before creating a video post, the API checks that `PUBLIC_API_URL` resolves to public IP addresses and its `/health` endpoint responds over HTTPS. Immediate posts begin publishing in the background so the page does not wait through Instagram's media-processing period; check Posts and Queue for the confirmed result or a provider error. Other social-platform video integrations remain simulated and are rejected by the live video publishing flow.
- Piper runs locally without a speech API key. Video Studio includes seven original synthesized music tracks, including two new gentle ambient choices; no third-party samples are used. Pexels stock use is subject to Pexels API terms. Add only music whose license permits your intended use.
- The database and authenticated API flows require a running local MySQL/XAMPP service.
- The local seed creates a workspace administrator and 84 visual composition templates; it does not add a sample company profile or generated sample posts. Keep seed credentials private and replace the documented support/domain placeholders before launch.
- See [PROGRESS.md](./PROGRESS.md) for exact completed work, validation, and remaining batches.
- Current `npm audit` output reports three high-severity issues in Prisma 6's development-only config dependency (`deepmerge-ts`). The suggested automatic fix requires a breaking Prisma upgrade; no unsafe override is applied.
