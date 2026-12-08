-- ==============================================================================
-- Migration: Event-Driven Job Lifecycle Outbox & Google Indexing API Queue
-- Guarantees:
--   1. Transactional outbox emitted on job INSERT / UPDATE / DELETE.
--   2. Drafts never emit public publication events.
--   3. Preserves original created_at (datePosted) on updates.
--   4. Indexing queue strictly enforces entity_type = 'job_posting' so blogs and
--      directory pages can NEVER be submitted to Google's Indexing API.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.job_lifecycle_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL,
  event_type text NOT NULL CHECK (
    event_type IN ('job.created', 'job.published', 'job.updated', 'job.closed', 'job.expired', 'job.deleted')
  ),
  idempotency_key text NOT NULL UNIQUE,
  old_snapshot jsonb,
  new_snapshot jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter')
  ),
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_job_lifecycle_pending
  ON public.job_lifecycle_events (status, next_retry_at)
  WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_job_lifecycle_job_id
  ON public.job_lifecycle_events (job_id, created_at DESC);

ALTER TABLE public.job_lifecycle_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admins_read_job_lifecycle_events" ON public.job_lifecycle_events;
CREATE POLICY "admins_read_job_lifecycle_events" ON public.job_lifecycle_events
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())));

-- Indexing API Notification Queue (STRICTLY JobPosting URLs only!)
CREATE TABLE IF NOT EXISTS public.indexing_notifications_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL,
  entity_type text NOT NULL DEFAULT 'job_posting' CHECK (entity_type = 'job_posting'),
  target_url text NOT NULL CHECK (target_url ~ '^https://(www\.)?castallioone\.com/jobs/job/'),
  notification_type text NOT NULL CHECK (notification_type IN ('URL_UPDATED', 'URL_DELETED')),
  dedup_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'processing', 'accepted', 'skipped_unconfigured', 'rate_limited', 'failed_retryable', 'failed_permanent')
  ),
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  http_status integer,
  response_payload jsonb,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_indexing_queue_ready
  ON public.indexing_notifications_queue (status, next_retry_at)
  WHERE status IN ('queued', 'rate_limited', 'failed_retryable');

ALTER TABLE public.indexing_notifications_queue ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admins_manage_indexing_queue" ON public.indexing_notifications_queue;
CREATE POLICY "admins_manage_indexing_queue" ON public.indexing_notifications_queue
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = (SELECT auth.uid())));

-- Trigger Function: Emits transactional lifecycle events on create_job_post changes
CREATE OR REPLACE FUNCTION public.emit_job_lifecycle_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event_type text;
  v_old_snap jsonb := NULL;
  v_new_snap jsonb := NULL;
  v_job_id uuid;
  v_idem_key text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_job_id := OLD.id;
    v_event_type := 'job.deleted';
    v_old_snap := jsonb_build_object(
      'id', OLD.id,
      'title', OLD.title,
      'status', OLD.status,
      'location', OLD.location,
      'normalized_city_slug', OLD.normalized_city_slug,
      'normalized_state_slug', OLD.normalized_state_slug,
      'canonical_role_slug', OLD.canonical_role_slug,
      'primary_discipline_slug', OLD.primary_discipline_slug
    );
    v_idem_key := v_event_type || ':' || v_job_id::text || ':' || extract(epoch FROM now())::bigint::text;
    INSERT INTO public.job_lifecycle_events (job_id, event_type, idempotency_key, old_snapshot, new_snapshot)
    VALUES (v_job_id, v_event_type, v_idem_key, v_old_snap, NULL)
    ON CONFLICT (idempotency_key) DO NOTHING;
    RETURN OLD;
  END IF;

  v_job_id := NEW.id;
  v_new_snap := jsonb_build_object(
    'id', NEW.id,
    'title', NEW.title,
    'status', NEW.status,
    'location', NEW.location,
    'normalized_city_slug', NEW.normalized_city_slug,
    'normalized_state_slug', NEW.normalized_state_slug,
    'canonical_role_slug', NEW.canonical_role_slug,
    'primary_discipline_slug', NEW.primary_discipline_slug,
    'updated_at', NEW.updated_at
  );

  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.status, 'active') = 'active' THEN
      v_event_type := 'job.published';
    ELSE
      v_event_type := 'job.created';
    END IF;
    v_idem_key := v_event_type || ':' || v_job_id::text || ':' || COALESCE(extract(epoch FROM NEW.created_at)::bigint::text, '0');
    INSERT INTO public.job_lifecycle_events (job_id, event_type, idempotency_key, old_snapshot, new_snapshot)
    VALUES (v_job_id, v_event_type, v_idem_key, NULL, v_new_snap)
    ON CONFLICT (idempotency_key) DO NOTHING;
    RETURN NEW;
  END IF;

  -- UPDATE path: preserve original created_at (datePosted)
  v_old_snap := jsonb_build_object(
    'id', OLD.id,
    'title', OLD.title,
    'status', OLD.status,
    'location', OLD.location,
    'normalized_city_slug', OLD.normalized_city_slug,
    'normalized_state_slug', OLD.normalized_state_slug,
    'canonical_role_slug', OLD.canonical_role_slug,
    'primary_discipline_slug', OLD.primary_discipline_slug,
    'updated_at', OLD.updated_at
  );

  IF OLD.status IS DISTINCT FROM NEW.status THEN
    IF NEW.status = 'active' THEN
      v_event_type := 'job.published';
    ELSIF NEW.status = 'closed' THEN
      v_event_type := 'job.closed';
    ELSIF NEW.status = 'expired' THEN
      v_event_type := 'job.expired';
    ELSE
      v_event_type := 'job.updated';
    END IF;
  ELSIF (
    OLD.title IS DISTINCT FROM NEW.title
    OR OLD.location IS DISTINCT FROM NEW.location
    OR OLD.locations IS DISTINCT FROM NEW.locations
    OR OLD.category IS DISTINCT FROM NEW.category
    OR OLD.salary_min IS DISTINCT FROM NEW.salary_min
    OR OLD.salary_max IS DISTINCT FROM NEW.salary_max
    OR OLD.salary_period IS DISTINCT FROM NEW.salary_period
    OR OLD.job_description IS DISTINCT FROM NEW.job_description
    OR OLD.expires_at IS DISTINCT FROM NEW.expires_at
    OR OLD.employer_deadline IS DISTINCT FROM NEW.employer_deadline
    OR OLD.canonical_role_slug IS DISTINCT FROM NEW.canonical_role_slug
    OR OLD.normalized_city_slug IS DISTINCT FROM NEW.normalized_city_slug
  ) THEN
    v_event_type := 'job.updated';
  ELSE
    -- Non-material metadata touch: skip noisy event emission
    RETURN NEW;
  END IF;

  v_idem_key := v_event_type || ':' || v_job_id::text || ':' || md5(COALESCE(v_old_snap::text, '') || '->' || COALESCE(v_new_snap::text, ''));
  INSERT INTO public.job_lifecycle_events (job_id, event_type, idempotency_key, old_snapshot, new_snapshot)
  VALUES (v_job_id, v_event_type, v_idem_key, v_old_snap, v_new_snap)
  ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_create_job_post_lifecycle ON public.create_job_post;
CREATE TRIGGER trg_create_job_post_lifecycle
  AFTER INSERT OR UPDATE OR DELETE ON public.create_job_post
  FOR EACH ROW
  EXECUTE FUNCTION public.emit_job_lifecycle_event();

-- Reconciliation RPC: marks expired jobs cleanly without altering datePosted (created_at)
CREATE OR REPLACE FUNCTION public.reconcile_expired_jobs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.create_job_post
  SET
    status = 'expired',
    closure_reason = CASE
      WHEN employer_deadline IS NOT NULL AND employer_deadline < now() THEN 'employer_deadline_passed'
      ELSE 'platform_freshness_expired'
    END,
    updated_at = now()
  WHERE status = 'active'
    AND (
      (employer_deadline IS NOT NULL AND employer_deadline < now())
      OR (expires_at IS NOT NULL AND expires_at < now())
    );

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
