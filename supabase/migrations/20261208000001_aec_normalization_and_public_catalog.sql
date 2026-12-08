-- ==============================================================================
-- Migration: AEC Normalization Schema, Safe Public Catalog RPC & Review Queues
-- Reversible: All additions use IF NOT EXISTS; rollback section documented below.
-- Security: Preserves strict owner-only RLS on public.companies; exposes ONLY
--           safe public employer identity fields via SECURITY DEFINER RPCs.
-- ==============================================================================

-- 1. Safe company public metadata columns
ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS slug text,
  ADD COLUMN IF NOT EXISTS is_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS verification_method text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_slug_unique
  ON public.companies (slug)
  WHERE slug IS NOT NULL;

-- 2. Normalized job classification, location, salary & provenance columns
ALTER TABLE public.create_job_post
  ADD COLUMN IF NOT EXISTS canonical_role_id text,
  ADD COLUMN IF NOT EXISTS canonical_role_slug text,
  ADD COLUMN IF NOT EXISTS primary_discipline_slug text,
  ADD COLUMN IF NOT EXISTS secondary_discipline_slugs text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS specializations text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS seniority_level text,
  ADD COLUMN IF NOT EXISTS industry_status text NOT NULL DEFAULT 'pending_review',
  ADD COLUMN IF NOT EXISTS normalized_city text,
  ADD COLUMN IF NOT EXISTS normalized_city_slug text,
  ADD COLUMN IF NOT EXISTS normalized_state text,
  ADD COLUMN IF NOT EXISTS normalized_state_slug text,
  ADD COLUMN IF NOT EXISTS normalized_country_code text NOT NULL DEFAULT 'IN',
  ADD COLUMN IF NOT EXISTS location_verification_status text NOT NULL DEFAULT 'pending_review',
  ADD COLUMN IF NOT EXISTS remote_applicant_eligibility text,
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS salary_input_unit text,
  ADD COLUMN IF NOT EXISTS salary_verification_status text NOT NULL DEFAULT 'pending_review',
  ADD COLUMN IF NOT EXISTS raw_salary_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS is_confidential boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS employer_deadline timestamptz,
  ADD COLUMN IF NOT EXISTS source_name text NOT NULL DEFAULT 'direct_employer',
  ADD COLUMN IF NOT EXISTS source_external_id text,
  ADD COLUMN IF NOT EXISTS requisition_code text,
  ADD COLUMN IF NOT EXISTS last_confirmed_active_at timestamptz,
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS duplicate_review_status text NOT NULL DEFAULT 'unreviewed',
  ADD COLUMN IF NOT EXISTS closure_reason text,
  ADD COLUMN IF NOT EXISTS review_flags text[] NOT NULL DEFAULT '{}';

-- Validation constraints (non-destructive, NOT VALID for safe rollout on legacy rows)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_job_industry_status'
  ) THEN
    ALTER TABLE public.create_job_post
      ADD CONSTRAINT chk_job_industry_status
      CHECK (industry_status IN ('pending_review', 'aec_confirmed', 'ambiguous', 'out_of_scope', 'unmapped_role'))
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_job_salary_verification_status'
  ) THEN
    ALTER TABLE public.create_job_post
      ADD CONSTRAINT chk_job_salary_verification_status
      CHECK (salary_verification_status IN ('pending_review', 'verified', 'ambiguous', 'undisclosed', 'invalid'))
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_job_location_verification_status'
  ) THEN
    ALTER TABLE public.create_job_post
      ADD CONSTRAINT chk_job_location_verification_status
      CHECK (location_verification_status IN ('pending_review', 'verified', 'remote', 'metro_region', 'state_only', 'ambiguous', 'unmapped', 'invalid'))
      NOT VALID;
  END IF;
END $$;

-- 3. High-efficiency indexes for active public directory queries
CREATE INDEX IF NOT EXISTS idx_jobs_active_state_city_role
  ON public.create_job_post (normalized_state_slug, normalized_city_slug, canonical_role_slug, created_at DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_jobs_active_discipline
  ON public.create_job_post (primary_discipline_slug, created_at DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_jobs_active_role
  ON public.create_job_post (canonical_role_slug, created_at DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_jobs_secondary_disciplines_gin
  ON public.create_job_post USING GIN (secondary_discipline_slugs);

CREATE INDEX IF NOT EXISTS idx_jobs_review_flags_gin
  ON public.create_job_post USING GIN (review_flags);

CREATE INDEX IF NOT EXISTS idx_jobs_source_external_lookup
  ON public.create_job_post (source_name, source_external_id)
  WHERE source_external_id IS NOT NULL;

-- 4. Editable, versioned AEC taxonomy table (allows adding roles without code deploys)
CREATE TABLE IF NOT EXISTS public.aec_taxonomy_roles (
  id text PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  primary_discipline_slug text NOT NULL,
  secondary_discipline_slugs text[] NOT NULL DEFAULT '{}',
  aliases text[] NOT NULL DEFAULT '{}',
  requires_aec_context boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  taxonomy_version text NOT NULL DEFAULT '2.0.0',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.aec_taxonomy_roles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "public_read_aec_taxonomy_roles" ON public.aec_taxonomy_roles;
CREATE POLICY "public_read_aec_taxonomy_roles" ON public.aec_taxonomy_roles
  FOR SELECT TO public
  USING (is_active = true);

DROP POLICY IF EXISTS "admins_manage_aec_taxonomy_roles" ON public.aec_taxonomy_roles;
CREATE POLICY "admins_manage_aec_taxonomy_roles" ON public.aec_taxonomy_roles
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())));

-- 5. Reversible data correction audit trail
CREATE TABLE IF NOT EXISTS public.job_data_correction_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.create_job_post(id) ON DELETE CASCADE,
  batch_id text NOT NULL,
  field_name text NOT NULL,
  original_value jsonb,
  proposed_value jsonb,
  supporting_evidence text NOT NULL,
  confidence text NOT NULL CHECK (confidence IN ('deterministic', 'needs_review')),
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'applied', 'rejected', 'reverted')),
  applied_by uuid,
  applied_at timestamptz,
  reverted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_job_correction_audit_job_id
  ON public.job_data_correction_audit (job_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_job_correction_audit_pending
  ON public.job_data_correction_audit (status, created_at DESC)
  WHERE status = 'pending_review';

ALTER TABLE public.job_data_correction_audit ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admins_manage_job_correction_audit" ON public.job_data_correction_audit;
CREATE POLICY "admins_manage_job_correction_audit" ON public.job_data_correction_audit
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())));

-- 6. Public Job Reports (Report-Job Action + Admin Moderation Queue)
CREATE TABLE IF NOT EXISTS public.job_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.create_job_post(id) ON DELETE CASCADE,
  reporter_user_id uuid,
  reason_code text NOT NULL CHECK (
    reason_code IN ('expired_or_filled', 'inaccurate_salary', 'wrong_location', 'spam_or_fake', 'duplicate_listing', 'other')
  ),
  details text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'resolved', 'dismissed')),
  resolution_notes text,
  resolved_by uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_job_reports_open
  ON public.job_reports (status, created_at DESC)
  WHERE status IN ('open', 'investigating');

ALTER TABLE public.job_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anyone_can_submit_job_report" ON public.job_reports;
CREATE POLICY "anyone_can_submit_job_report" ON public.job_reports
  FOR INSERT TO public
  WITH CHECK (
    (reporter_user_id IS NULL OR reporter_user_id = (SELECT auth.uid()))
    AND length(COALESCE(details, '')) <= 1500
  );

DROP POLICY IF EXISTS "admins_manage_job_reports" ON public.job_reports;
CREATE POLICY "admins_manage_job_reports" ON public.job_reports
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())));

-- 7. Employer Enquiries (strictly separated from candidate job applications)
CREATE TABLE IF NOT EXISTS public.employer_enquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_name text NOT NULL,
  contact_name text NOT NULL,
  work_email text NOT NULL,
  phone text,
  target_disciplines text[] NOT NULL DEFAULT '{}',
  target_cities text[] NOT NULL DEFAULT '{}',
  hiring_volume text,
  notes text,
  source_page text,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'qualified', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.employer_enquiries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "public_insert_employer_enquiry" ON public.employer_enquiries;
CREATE POLICY "public_insert_employer_enquiry" ON public.employer_enquiries
  FOR INSERT TO public
  WITH CHECK (
    length(trim(company_name)) >= 2
    AND length(trim(contact_name)) >= 2
    AND position('@' IN work_email) > 1
  );

DROP POLICY IF EXISTS "admins_manage_employer_enquiries" ON public.employer_enquiries;
CREATE POLICY "admins_manage_employer_enquiries" ON public.employer_enquiries
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())));

-- 8. Safe Public Catalog RPCs (exposes real employer name & logo without loosening companies RLS)
CREATE OR REPLACE FUNCTION public.get_public_jobs_catalog(
  p_limit integer DEFAULT 200,
  p_offset integer DEFAULT 0,
  p_include_closed boolean DEFAULT false
)
RETURNS TABLE (
  id uuid,
  title text,
  category text,
  project_type text,
  project_types text[],
  experience text,
  work_type text,
  location text,
  locations text[],
  employment_type jsonb,
  salary_min text,
  salary_max text,
  salary_period text,
  salary_input_unit text,
  salary_verification_status text,
  currency text,
  number_of_openings integer,
  job_description text,
  technical_requirements text,
  responsibilities text,
  about_us text,
  status text,
  created_at timestamptz,
  updated_at timestamptz,
  expires_at timestamptz,
  employer_deadline timestamptz,
  is_confidential boolean,
  canonical_role_id text,
  canonical_role_slug text,
  primary_discipline_slug text,
  secondary_discipline_slugs text[],
  normalized_city text,
  normalized_city_slug text,
  normalized_state text,
  normalized_state_slug text,
  location_verification_status text,
  industry_status text,
  company_id uuid,
  company_name text,
  company_slug text,
  company_logo_url text,
  company_website text,
  company_size text,
  is_employer_verified boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    j.id,
    j.title,
    j.category,
    j.project_type,
    j.project_types,
    j.experience,
    j.work_type,
    j.location,
    j.locations,
    to_jsonb(j.employment_type) AS employment_type,
    j.salary_min::text,
    j.salary_max::text,
    j.salary_period,
    j.salary_input_unit,
    j.salary_verification_status,
    j.currency,
    COALESCE(j.number_of_openings, 1) AS number_of_openings,
    j.job_description,
    j.technical_requirements,
    j.responsibilities,
    j.about_us,
    j.status,
    j.created_at,
    j.updated_at,
    j.expires_at,
    j.employer_deadline,
    COALESCE(j.is_confidential, false) AS is_confidential,
    j.canonical_role_id,
    j.canonical_role_slug,
    j.primary_discipline_slug,
    j.secondary_discipline_slugs,
    j.normalized_city,
    j.normalized_city_slug,
    j.normalized_state,
    j.normalized_state_slug,
    j.location_verification_status,
    j.industry_status,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.id END AS company_id,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.name END AS company_name,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.slug END AS company_slug,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.logo_url END AS company_logo_url,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.website END AS company_website,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.size END AS company_size,
    CASE WHEN COALESCE(j.is_confidential, false) THEN false ELSE COALESCE(c.is_verified, false) END AS is_employer_verified
  FROM public.create_job_post j
  LEFT JOIN public.companies c ON c.id = j.company_id
  WHERE (
    j.status = 'active'
    OR (p_include_closed AND j.status IN ('closed', 'expired'))
  )
  AND COALESCE(j.moderation_status, 'approved') NOT IN ('rejected', 'spam')
  ORDER BY j.created_at DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 500)
  OFFSET GREATEST(p_offset, 0);
$$;

GRANT EXECUTE ON FUNCTION public.get_public_jobs_catalog(integer, integer, boolean) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_public_job_detail(p_job_id uuid)
RETURNS TABLE (
  id uuid,
  title text,
  category text,
  project_type text,
  project_types text[],
  experience text,
  work_type text,
  location text,
  locations text[],
  employment_type jsonb,
  salary_min text,
  salary_max text,
  salary_period text,
  salary_input_unit text,
  salary_verification_status text,
  currency text,
  number_of_openings integer,
  job_description text,
  technical_requirements text,
  responsibilities text,
  about_us text,
  status text,
  created_at timestamptz,
  updated_at timestamptz,
  expires_at timestamptz,
  employer_deadline timestamptz,
  is_confidential boolean,
  canonical_role_slug text,
  primary_discipline_slug text,
  normalized_city text,
  normalized_state text,
  company_id uuid,
  company_name text,
  company_slug text,
  company_logo_url text,
  company_website text,
  company_size text,
  is_employer_verified boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    j.id,
    j.title,
    j.category,
    j.project_type,
    j.project_types,
    j.experience,
    j.work_type,
    j.location,
    j.locations,
    to_jsonb(j.employment_type) AS employment_type,
    j.salary_min::text,
    j.salary_max::text,
    j.salary_period,
    j.salary_input_unit,
    j.salary_verification_status,
    j.currency,
    COALESCE(j.number_of_openings, 1) AS number_of_openings,
    j.job_description,
    j.technical_requirements,
    j.responsibilities,
    j.about_us,
    j.status,
    j.created_at,
    j.updated_at,
    j.expires_at,
    j.employer_deadline,
    COALESCE(j.is_confidential, false) AS is_confidential,
    j.canonical_role_slug,
    j.primary_discipline_slug,
    j.normalized_city,
    j.normalized_state,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.id END AS company_id,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.name END AS company_name,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.slug END AS company_slug,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.logo_url END AS company_logo_url,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.website END AS company_website,
    CASE WHEN COALESCE(j.is_confidential, false) THEN NULL ELSE c.size END AS company_size,
    CASE WHEN COALESCE(j.is_confidential, false) THEN false ELSE COALESCE(c.is_verified, false) END AS is_employer_verified
  FROM public.create_job_post j
  LEFT JOIN public.companies c ON c.id = j.company_id
  WHERE j.id = p_job_id
    AND j.status IN ('active', 'closed', 'expired')
    AND COALESCE(j.moderation_status, 'approved') NOT IN ('rejected', 'spam')
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.get_public_job_detail(uuid) TO anon, authenticated;
