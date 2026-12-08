-- ==============================================================================
-- Migration: Blog Publishing Pipeline, Automation Config & Audit Controls
-- Initial Release Gate: autopublish_enabled defaults to FALSE until 3 pilot
-- drafts are reviewed and explicitly enabled by an authorized administrator.
-- ==============================================================================

-- 1. Automation Config & Kill Switches
CREATE TABLE IF NOT EXISTS public.automation_config (
  id text PRIMARY KEY DEFAULT 'default',
  autopublish_enabled boolean NOT NULL DEFAULT false,
  autopublish_enabled_by uuid,
  autopublish_enabled_at timestamptz,
  emergency_pause boolean NOT NULL DEFAULT false,
  monthly_budget_usd numeric(10, 2) NOT NULL DEFAULT 50.00,
  monthly_spend_usd numeric(10, 2) NOT NULL DEFAULT 0.00,
  max_publications_per_week integer NOT NULL DEFAULT 3,
  max_concurrency integer NOT NULL DEFAULT 2,
  indexing_daily_quota integer NOT NULL DEFAULT 200,
  stale_job_reconfirm_days integer NOT NULL DEFAULT 30,
  pilot_articles_reviewed boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.automation_config (id, autopublish_enabled, emergency_pause, pilot_articles_reviewed)
VALUES ('default', false, false, false)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.automation_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admins_manage_automation_config" ON public.automation_config;
CREATE POLICY "admins_manage_automation_config" ON public.automation_config
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())));

-- 2. Integrated Blog Automation Pipeline (publishes into existing public.blogs)
CREATE TABLE IF NOT EXISTS public.blog_pipeline_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  topic text NOT NULL,
  primary_keyword text NOT NULL,
  keyword_cluster text[] NOT NULL DEFAULT '{}',
  intent text NOT NULL CHECK (
    intent IN ('career_guidance', 'technical_preparation', 'portfolio_interview', 'employer_hiring', 'market_information')
  ),
  discipline_slug text NOT NULL,
  related_taxonomy_ids text[] NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'idea' CHECK (
    state IN ('idea', 'researched', 'draft', 'validated', 'scheduled', 'published', 'needs_review')
  ),
  publish_mode text NOT NULL DEFAULT 'draft_only' CHECK (
    publish_mode IN ('draft_only', 'auto_when_eligible', 'manual_review')
  ),
  is_pilot boolean NOT NULL DEFAULT false,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  research_date date,
  claim_evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  draft_title text,
  draft_seo_title text,
  draft_meta_description text,
  draft_excerpt text,
  draft_content text,
  draft_faq jsonb NOT NULL DEFAULT '[]'::jsonb,
  draft_internal_links jsonb NOT NULL DEFAULT '[]'::jsonb,
  draft_versions jsonb NOT NULL DEFAULT '[]'::jsonb,
  validation_result jsonb,
  blocking_reasons text[] NOT NULL DEFAULT '{}',
  author_name text NOT NULL DEFAULT 'Castallio One Editorial Team',
  reviewer_name text,
  reviewed_at timestamptz,
  scheduled_for timestamptz,
  published_blog_id uuid REFERENCES public.blogs(id) ON DELETE SET NULL,
  published_at timestamptz,
  last_factual_review_at timestamptz,
  idempotency_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_blog_pipeline_state
  ON public.blog_pipeline_items (state, scheduled_for);

CREATE INDEX IF NOT EXISTS idx_blog_pipeline_discipline
  ON public.blog_pipeline_items (discipline_slug, state);

ALTER TABLE public.blog_pipeline_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admins_manage_blog_pipeline_items" ON public.blog_pipeline_items;
CREATE POLICY "admins_manage_blog_pipeline_items" ON public.blog_pipeline_items
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())));

-- 3. Automation Audit Logs & Operational Alerts
CREATE TABLE IF NOT EXISTS public.automation_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subsystem text NOT NULL CHECK (
    subsystem IN ('job_lifecycle', 'indexing_api', 'blog_pipeline', 'data_backfill', 'admin_control', 'sitemap_reconcile')
  ),
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'error', 'critical')),
  action text NOT NULL,
  entity_id text,
  actor_user_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_automation_audit_logs_recent
  ON public.automation_audit_logs (subsystem, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_automation_audit_logs_alerts
  ON public.automation_audit_logs (severity, created_at DESC)
  WHERE severity IN ('error', 'critical');

ALTER TABLE public.automation_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admins_read_automation_audit_logs" ON public.automation_audit_logs;
CREATE POLICY "admins_read_automation_audit_logs" ON public.automation_audit_logs
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())));
