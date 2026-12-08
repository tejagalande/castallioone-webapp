# Castallio One — Administrator Operations, Deployment & Rollback Guide

## 1. Architecture Summary

- **Web App & SPA:** Vite 8 + React 19 + TypeScript deployed as static bundle (`dist/`) to **Hostinger (Apache/LiteSpeed)** via `.github/workflows/deploy.yml`.
- **Database & Auth:** Supabase PostgreSQL (`pmqtsplqnwexxnojeezg`) with Row Level Security (RLS), `public.create_job_post`, `public.companies`, `public.blogs`, and `public.admin_users`.
- **Pre-rendered Discovery Layer:** `scripts/seo-generator/` reads normalized jobs and published blogs from Supabase and generates crawlable static HTML pages under `public/jobs/` and `public/blog/` plus sitemaps (`sitemap-index.xml`, `sitemap-1.xml`, `sitemap-blogs.xml`).
- **Event-Driven Lifecycle:** Postgres trigger `trg_create_job_post_lifecycle` writes transactional outbox events to `public.job_lifecycle_events`. A Supabase Database Webhook notifies `supabase/functions/job-lifecycle-webhook`, which triggers GitHub Actions (`repository_dispatch: job_lifecycle_changed`) to refresh static directories, sitemaps, and eligible individual `JobPosting` Google Indexing API notifications.

---

## 2. Missing Credentials & Administrator Prerequisites

Do **not** expect production automation, Google Indexing API calls, or verified Android App Links to operate until the following credentials/actions are completed:

| Dependency | Where to Configure | Required For | Current Status |
|---|---|---|---|
| **Supabase Migrations (`20261208000001`–`000003`)** | Supabase SQL Editor / `supabase db push` | Safe `get_public_jobs_catalog` RPC (fixes "Castallio Enterprise Partner"), lifecycle outbox, review queues, admin controls | Ready locally; awaiting authorized DB deployment |
| **`SUPABASE_SERVICE_ROLE_KEY`** | GitHub Secrets & Supabase Edge Function env | Server-side export, lifecycle worker, and audit logging | Missing in local `.env` |
| **`GOOGLE_INDEXING_CLIENT_EMAIL` & `GOOGLE_INDEXING_PRIVATE_KEY`** | GitHub Secrets / Edge Function env + GSC Owner grant | Google Indexing API (`URL_UPDATED` / `URL_DELETED` for individual `JobPosting` pages ONLY) | Missing; client reports `skipped_unconfigured` honestly |
| **`GITHUB_DISPATCH_TOKEN` & `GITHUB_REPO` & `JOB_LIFECYCLE_WEBHOOK_SECRET`** | Supabase Edge Function Secrets + Database Webhook | Real-time rebuild trigger when jobs change | Missing |
| **Google Search Console Verification** | DNS TXT record for `castallioone.com` | Submitting `https://www.castallioone.com/sitemap-index.xml`, inspecting URLs, and pulling real query data | Needs domain owner access |
| **Google Play App Signing SHA-256** | `public/.well-known/assetlinks.json` | Verified Android App Links for `com.castallioone.app` | Placeholder present; awaiting Play Console fingerprint |
| **Android Repo Data Safety Audit** | `com.castallioone.app` Android repo + Play Console | Investigating & accurately updating `"Data isn't encrypted"` declaration | Needs Android repo & Play Console access |

---

## 3. Staged Production Rollout Procedure

1. **Apply Database Migrations (Non-Destructive):**
   - Run `supabase/migrations/20261208000001_aec_normalization_and_public_catalog.sql`, `20261208000002_job_lifecycle_outbox_and_indexing.sql`, and `20261208000003_blog_automation_and_admin_controls.sql`.
   - Verify `SELECT count(*) FROM public.get_public_jobs_catalog(10, 0, false);` returns real employer names.
2. **Review Dry-Run Data Backfill Before Any Data Updates:**
   - Review `docs/seo/data-correction-dry-run-report.md`.
   - Inspect `docs/seo/backfill-preview-up.sql` and confirm each deterministic location update (Kochi -> Kerala, Amritsar -> Punjab, Ahmedabad -> Gujarat, Bangalore -> Bengaluru).
   - Confirm ambiguous salaries (`8–13`, missing periods) stay in `pending_review` and omitted from public display/schema.
   - Manually delete or archive gibberish test record `645709ce-07f0-44e3-8a96-72cd09926f66`.
3. **Deploy Web Build & Pruned Static Pages:**
   - Merge to `master` to run `.github/workflows/deploy.yml` (`npm run seo:generate` -> `npm run build` -> Hostinger FTP deploy).
   - Verify live URLs: `/`, `/jobs/`, `/jobs/kerala/kochi/bim-modeler/`, `/jobs/punjab/amritsar/revit-modeler/`, `/hire/`, `/blog`, `/.well-known/assetlinks.json`, and 301 redirect `/jobs/maharashtra/kochi/` -> `/jobs/kerala/kochi/`.
4. **Review 3 Pilot Articles Before Enabling Blog Autopublishing:**
   - Open previews in `docs/seo/pilots/` and review `docs/seo/pilots/pilot-validation-summary.md`.
   - Autopublishing remains **OFF (`autopublish_enabled = false`)** until an authorized administrator opens `/admin/operations`, marks the 3 pilots reviewed, and explicitly enables autopublishing.

---

## 4. Administrator Guide (`/admin/operations`)

- **Emergency Pause:** Click **Pause Automation** in `/admin/operations` (sets `automation_config.emergency_pause = true`) to immediately halt lifecycle dispatches and blog scheduling.
- **Moderation & Reports:** Review user-submitted issues in **User Job Reports & Moderation Queue** and mark resolved/dismissed after verifying the underlying job.
- **Indexing API Health:** Monitor `indexing_notifications_queue` for `rate_limited`, `skipped_unconfigured`, or `failed_permanent` rows. Never submit blogs or directory URLs to the Indexing API.
- **Blog Rollback:** Any published article can be unpublished or restored to its prior snapshot via `BlogPublishingPipeline.rollback(slug)` or updating `blogs.is_published = false`.
- **Adding New AEC Roles Without Code Changes:** Insert a row into `public.aec_taxonomy_roles` (or append to `src/data/aec-taxonomy.json`) with canonical `id`, `slug`, `name`, `primary_discipline_slug`, and `aliases`.

---

## 5. Rollback Instructions

- **Backfill Data Rollback:** Run `docs/seo/backfill-preview-rollback.sql` in a single transaction to revert deterministic location updates and restore `job_data_correction_audit` status to `reverted`.
- **Application Rollback:** Revert the git commit on `master` and re-run `.github/workflows/deploy.yml` (Hostinger FTP deploys the previous clean `dist/`).
- **Trigger Disable (if needed):** `DROP TRIGGER IF EXISTS trg_create_job_post_lifecycle ON public.create_job_post;` stops outbox event emission immediately without affecting employer job posting.
