-- ==============================================================================
-- Migration: 20261208000004_enforce_free_plan_30day_job_cooldown.sql
-- Description:
--   1. Replaces calendar-month reset (date_trunc('month', now())) on the Free Plan
--      with a strict rolling 30-day cooldown measured from the previous published
--      job's created_at timestamp (previous_job.created_at + interval '30 days').
--   2. Falls back to Free Plan automatically if a paid subscription's expires_at
--      has passed.
--   3. Enforces the 30-day Free Plan cooldown (and paid plan cycle limits) at the
--      PostgreSQL level via a BEFORE INSERT OR UPDATE trigger on create_job_post,
--      including stamping created_at = now() when a draft transitions to active.
--   4. Adds partial composite indexes for O(log N) latest-job lookup.
-- ==============================================================================

-- 1. Partial composite indexes for fast latest non-draft job lookup
CREATE INDEX IF NOT EXISTS idx_create_job_post_company_nondraft_created
  ON public.create_job_post (company_id, created_at DESC)
  WHERE COALESCE(lower(trim(status)), 'active') != 'draft';

CREATE INDEX IF NOT EXISTS idx_create_job_post_postedby_nondraft_created
  ON public.create_job_post (posted_by, created_at DESC)
  WHERE COALESCE(lower(trim(status)), 'active') != 'draft';


-- 2. Update web_get_company_subscription_billing to use rolling 30-day window on Free Plan
CREATE OR REPLACE FUNCTION public.web_get_company_subscription_billing()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
    v_company_id uuid;
    v_company record;
    v_sub record;
    v_free_plan record;
    v_effective_plan_id text := 'free';
    v_effective_plan_name text := 'Free Plan';
    v_effective_price numeric := 0;
    v_effective_cv_limit integer := 3;
    v_actual_jobs_count integer := 0;
    v_effective_jobs_posted integer := 0;
    v_effective_limit integer := 1;
    v_last_job_created_at timestamptz := NULL;
    v_next_eligible_post_at timestamptz := NULL;
    v_cooldown_days_remaining integer := 0;
    v_txns jsonb;
    v_result jsonb;
BEGIN
    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('error', 'Not authenticated');
    END IF;

    -- 1. Resolve Company
    SELECT id, name, gst_number, office_address, email, hr_contact_email
    INTO v_company
    FROM public.companies
    WHERE owner_id = v_user_id
    LIMIT 1;

    IF v_company.id IS NULL THEN
        RETURN jsonb_build_object(
            'has_company', false,
            'message', 'No company profile found for user'
        );
    END IF;

    v_company_id := v_company.id;

    -- 2. Fetch Active, Non-Expired Subscription
    SELECT
        cs.*,
        sp.name AS plan_name,
        sp.price_inr,
        sp.job_post_limit AS plan_job_limit,
        sp.cv_unlock_limit AS plan_cv_limit
    INTO v_sub
    FROM public.company_subscriptions cs
    LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id
    WHERE cs.company_id = v_company_id
      AND cs.is_active = true
    ORDER BY cs.created_at DESC
    LIMIT 1;

    SELECT * INTO v_free_plan FROM public.subscription_plans WHERE id = 'free' LIMIT 1;

    -- Determine effective plan (fall back to 'free' if no active sub or paid sub has expired)
    IF v_sub.id IS NOT NULL
       AND lower(COALESCE(v_sub.plan_id, 'free')) != 'free'
       AND (v_sub.expires_at IS NULL OR v_sub.expires_at > now()) THEN
        v_effective_plan_id := lower(v_sub.plan_id);
        v_effective_plan_name := COALESCE(v_sub.plan_name, initcap(v_effective_plan_id) || ' Plan');
        v_effective_price := COALESCE(v_sub.price_inr, 0);
        v_effective_limit := COALESCE(v_sub.plan_job_limit, 1);
        v_effective_cv_limit := COALESCE(v_sub.plan_cv_limit, 3);
    ELSE
        v_effective_plan_id := 'free';
        v_effective_plan_name := COALESCE(v_free_plan.name, 'Free Plan');
        v_effective_price := COALESCE(v_free_plan.price_inr, 0);
        v_effective_limit := COALESCE(v_free_plan.job_post_limit, 1);
        v_effective_cv_limit := COALESCE(v_free_plan.cv_unlock_limit, 3);
    END IF;

    -- Latest non-draft job creation timestamp for this company/owner
    SELECT max(jp.created_at)
    INTO v_last_job_created_at
    FROM public.create_job_post jp
    WHERE (jp.company_id = v_company_id OR jp.posted_by = v_user_id)
      AND COALESCE(lower(trim(jp.status)), 'active') != 'draft';

    -- Count non-draft jobs in the applicable window:
    --   Free Plan: rolling 30 days from previous job's created_at (jp.created_at > now() - interval '30 days')
    --   Paid Plan: current subscription billing cycle (jp.created_at >= v_sub.started_at)
    IF v_effective_plan_id = 'free' THEN
        SELECT count(*)
        INTO v_actual_jobs_count
        FROM public.create_job_post jp
        WHERE (jp.company_id = v_company_id OR jp.posted_by = v_user_id)
          AND COALESCE(lower(trim(jp.status)), 'active') != 'draft'
          AND jp.created_at IS NOT NULL
          AND jp.created_at > (now() - interval '30 days');

        IF v_last_job_created_at IS NOT NULL AND now() < (v_last_job_created_at + interval '30 days') THEN
            v_next_eligible_post_at := v_last_job_created_at + interval '30 days';
            v_cooldown_days_remaining := GREATEST(
                1,
                CEIL(EXTRACT(EPOCH FROM (v_next_eligible_post_at - now())) / 86400.0)
            )::integer;
        END IF;
    ELSE
        SELECT count(*)
        INTO v_actual_jobs_count
        FROM public.create_job_post jp
        WHERE (jp.company_id = v_company_id OR jp.posted_by = v_user_id)
          AND COALESCE(lower(trim(jp.status)), 'active') != 'draft'
          AND (v_sub.started_at IS NULL OR jp.created_at IS NULL OR jp.created_at >= v_sub.started_at);
    END IF;

    v_effective_jobs_posted := v_actual_jobs_count;

    -- Self-heal company_subscriptions.jobs_posted if drifted
    IF v_sub.id IS NOT NULL AND COALESCE(v_sub.jobs_posted, -1) != v_actual_jobs_count THEN
        UPDATE public.company_subscriptions
        SET jobs_posted = v_actual_jobs_count,
            updated_at = now()
        WHERE id = v_sub.id;
    END IF;

    -- 3. Fetch Transaction History
    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', COALESCE(st.transaction_id, 'INV-' || to_char(st.purchased_at, 'YYYY') || '-' || substr(st.id::text, 1, 4)),
                'date', to_char(COALESCE(st.purchased_at, st.created_at), 'DD Mon YYYY'),
                'year', EXTRACT(YEAR FROM COALESCE(st.purchased_at, st.created_at)),
                'plan_id', st.plan_id,
                'product_id', st.product_id,
                'amount', COALESCE((st.raw_event->>'amount')::numeric, 1499.00),
                'gst', round(COALESCE((st.raw_event->>'amount')::numeric, 1499.00) * 0.18, 2),
                'total', round(COALESCE((st.raw_event->>'amount')::numeric, 1499.00) * 1.18, 2),
                'store', st.store,
                'status', 'paid',
                'payment_mode', COALESCE(st.raw_event->>'paymentMode', 'Gateway AutoPay')
            ) ORDER BY COALESCE(st.purchased_at, st.created_at) DESC
        ),
        '[]'::jsonb
    ) INTO v_txns
    FROM public.subscription_transactions st
    WHERE st.company_id = v_company_id;

    -- 4. Construct Result Payload
    v_result := jsonb_build_object(
        'has_company', true,
        'company', jsonb_build_object(
            'id', v_company.id,
            'name', COALESCE(v_company.name, 'Enterprise Studio'),
            'gstin', COALESCE(v_company.gst_number, ''),
            'address', COALESCE(v_company.office_address, ''),
            'email', COALESCE(v_company.email, v_company.hr_contact_email, '')
        ),
        'subscription', jsonb_build_object(
            'plan_id', v_effective_plan_id,
            'plan_name', v_effective_plan_name,
            'price_inr', v_effective_price,
            'job_post_limit', CASE WHEN v_effective_plan_id = 'unlimited' THEN NULL ELSE v_effective_limit END,
            'jobs_posted', v_effective_jobs_posted,
            'cv_unlock_limit', v_effective_cv_limit,
            'cvs_unlocked', COALESCE(v_sub.cvs_unlocked, 0),
            'remaining_jobs', CASE
                WHEN v_effective_plan_id = 'unlimited' THEN 999999
                ELSE GREATEST(0, v_effective_limit - v_effective_jobs_posted)
            END,
            'remaining_cvs', GREATEST(0, v_effective_cv_limit - COALESCE(v_sub.cvs_unlocked, 0)),
            'started_at', CASE WHEN v_effective_plan_id = 'free' THEN NULL ELSE v_sub.started_at END,
            'expires_at', CASE WHEN v_effective_plan_id = 'free' THEN NULL ELSE v_sub.expires_at END,
            'is_active', true,
            'last_job_created_at', v_last_job_created_at,
            'next_eligible_post_at', v_next_eligible_post_at,
            'cooldown_days_remaining', v_cooldown_days_remaining
        ),
        'transactions', v_txns
    );

    RETURN v_result;
END;
$$;


-- 3. Database Trigger Function: Enforce 30-Day Cooldown on Free Plan & Cycle Quota on Paid Plans
CREATE OR REPLACE FUNCTION public.enforce_company_job_post_quota()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_new_status text := COALESCE(lower(trim(NEW.status)), 'active');
    v_old_status text := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(lower(trim(OLD.status)), 'active') ELSE 'draft' END;
    v_is_new_publication boolean := false;
    v_company_id uuid := NEW.company_id;
    v_owner_id uuid := NEW.posted_by;
    v_sub record;
    v_effective_plan_id text := 'free';
    v_effective_limit integer := 1;
    v_last_created_at timestamptz := NULL;
    v_next_eligible_at timestamptz := NULL;
    v_days_left integer := 0;
    v_cycle_count integer := 0;
BEGIN
    -- Only enforce when a job is newly published (INSERT as non-draft, or UPDATE from 'draft' -> non-draft)
    IF TG_OP = 'INSERT' AND v_new_status != 'draft' THEN
        v_is_new_publication := true;
    ELSIF TG_OP = 'UPDATE' AND v_old_status = 'draft' AND v_new_status != 'draft' THEN
        v_is_new_publication := true;
        -- Stamp created_at to actual publication timestamp so old drafts cannot spoof age > 30 days
        NEW.created_at := now();
        NEW.updated_at := now();
    END IF;

    IF NOT v_is_new_publication THEN
        RETURN NEW;
    END IF;

    -- Ensure created_at is never NULL on a published job
    IF NEW.created_at IS NULL THEN
        NEW.created_at := now();
    END IF;

    -- Resolve missing company_id or owner_id
    IF v_company_id IS NULL AND v_owner_id IS NOT NULL THEN
        SELECT id INTO v_company_id
        FROM public.companies
        WHERE owner_id = v_owner_id
        LIMIT 1;
    ELSIF v_owner_id IS NULL AND v_company_id IS NOT NULL THEN
        SELECT owner_id INTO v_owner_id
        FROM public.companies
        WHERE id = v_company_id
        LIMIT 1;
    END IF;

    -- Transaction-level advisory lock per company/user to prevent concurrent double-submit bypasses
    PERFORM pg_advisory_xact_lock(
        hashtext('castallio_job_quota:' || COALESCE(v_company_id::text, v_owner_id::text, 'anon'))
    );

    -- Fetch active, non-expired subscription
    IF v_company_id IS NOT NULL THEN
        SELECT
            cs.plan_id,
            cs.started_at,
            cs.expires_at,
            sp.job_post_limit
        INTO v_sub
        FROM public.company_subscriptions cs
        LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id
        WHERE cs.company_id = v_company_id
          AND cs.is_active = true
        ORDER BY cs.created_at DESC
        LIMIT 1;
    END IF;

    IF v_sub IS NOT NULL
       AND v_sub.plan_id IS NOT NULL
       AND lower(v_sub.plan_id) != 'free'
       AND (v_sub.expires_at IS NULL OR v_sub.expires_at > now()) THEN
        v_effective_plan_id := lower(v_sub.plan_id);
        v_effective_limit := COALESCE(
            v_sub.job_post_limit,
            CASE v_effective_plan_id
                WHEN 'essential' THEN 2
                WHEN 'starter' THEN 2
                WHEN 'professional' THEN 5
                WHEN 'starter_cv' THEN 1
                WHEN 'professional_cv' THEN 1
                ELSE 1
            END
        );
    ELSE
        v_effective_plan_id := 'free';
        v_effective_limit := 1;
    END IF;

    -- Unlimited tier has no cap
    IF v_effective_plan_id = 'unlimited' THEN
        RETURN NEW;
    END IF;

    -- FREE PLAN: Must complete 30 full days from the previous non-draft job's created_at
    IF v_effective_plan_id = 'free' THEN
        SELECT max(jp.created_at)
        INTO v_last_created_at
        FROM public.create_job_post jp
        WHERE (
            (v_company_id IS NOT NULL AND jp.company_id = v_company_id)
            OR (v_owner_id IS NOT NULL AND jp.posted_by = v_owner_id)
        )
          AND COALESCE(lower(trim(jp.status)), 'active') != 'draft'
          AND jp.id IS DISTINCT FROM NEW.id;

        IF v_last_created_at IS NOT NULL AND now() < (v_last_created_at + interval '30 days') THEN
            v_next_eligible_at := v_last_created_at + interval '30 days';
            v_days_left := GREATEST(
                1,
                CEIL(EXTRACT(EPOCH FROM (v_next_eligible_at - now())) / 86400.0)
            )::integer;

            RAISE EXCEPTION 'Free Plan allows 1 new job post every 30 days after your previous job creation date (%). You can post your next free job on % (% day(s) remaining), or upgrade your subscription plan to post immediately.',
                to_char(v_last_created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY'),
                to_char(v_next_eligible_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY'),
                v_days_left
                USING ERRCODE = 'P0001';
        END IF;

        RETURN NEW;
    END IF;

    -- PAID PLANS (Starter / Essential / Professional): Enforce cycle limit
    SELECT count(*)
    INTO v_cycle_count
    FROM public.create_job_post jp
    WHERE (
        (v_company_id IS NOT NULL AND jp.company_id = v_company_id)
        OR (v_owner_id IS NOT NULL AND jp.posted_by = v_owner_id)
    )
      AND COALESCE(lower(trim(jp.status)), 'active') != 'draft'
      AND (v_sub.started_at IS NULL OR jp.created_at IS NULL OR jp.created_at >= v_sub.started_at)
      AND jp.id IS DISTINCT FROM NEW.id;

    IF v_cycle_count >= v_effective_limit THEN
        RAISE EXCEPTION 'Plan limit reached: You have already used % of % job posts included in your current % billing cycle. Please upgrade your plan to publish additional jobs.',
            v_cycle_count,
            v_effective_limit,
            initcap(v_effective_plan_id) || ' Plan'
            USING ERRCODE = 'P0001';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_company_job_post_quota ON public.create_job_post;
CREATE TRIGGER trg_enforce_company_job_post_quota
  BEFORE INSERT OR UPDATE ON public.create_job_post
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_company_job_post_quota();
