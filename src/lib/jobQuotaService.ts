import { supabase } from './supabase'

export const FREE_PLAN_COOLDOWN_DAYS = 30
const FREE_PLAN_COOLDOWN_MS = FREE_PLAN_COOLDOWN_DAYS * 24 * 60 * 60 * 1000

export interface CompanyJobQuota {
  companyId: string
  planId: string
  planName: string
  jobPostLimit: number | null // null = unlimited
  totalJobsCount: number
  lifetimeNonDraftJobsCount: number
  activeJobsCount: number
  remainingJobs: number | null // null = unlimited
  isLimitReached: boolean
  lastJobCreatedAt: string | null
  nextEligiblePostAt: string | null
  cooldownDaysRemaining: number
}

export const PLAN_JOB_LIMITS: Record<string, number | null> = {
  free: 1,
  essential: 2,
  starter: 2,
  professional: 5,
  unlimited: null,
  starter_cv: 1,
  professional_cv: 1,
}

export const PLAN_DISPLAY_NAMES: Record<string, string> = {
  free: 'Free Plan',
  essential: 'Essential Plan',
  starter: 'Starter Plan',
  professional: 'Professional Plan',
  unlimited: 'Unlimited Enterprise Plan',
  starter_cv: 'Starter + CV Addon',
  professional_cv: 'Professional + CV Addon',
}

/**
 * Formats an ISO timestamp into a clean Indian locale date (e.g. "07 Jan 2027").
 */
export function formatQuotaDate(isoDate?: string | null): string {
  if (!isoDate) return ''
  const parsed = new Date(isoDate)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

/**
 * Calculates and returns the live job posting quota for a company.
 * - Free Plan: allows 1 new job post at a time, and the next free job can only be posted
 *   after completing 30 full days from the previous published job's created_at date.
 * - Paid Plans: compares non-draft jobs created since subscription started_at against plan tier limit
 *   (automatically falling back to Free Plan if expires_at has passed).
 */
export async function getCompanyJobQuota(
  companyId: string,
  ownerUserId?: string
): Promise<CompanyJobQuota> {
  let planId = 'free'
  let planName = 'Free Plan'
  let jobPostLimit: number | null = 1
  let trackedJobsPosted = 0
  let subStartedAt: string | null = null
  let subExpiresAt: string | null = null
  let resolvedUserId = ownerUserId || null
  let resolvedCompanyId = companyId || ''

  try {
    if (!resolvedUserId || !resolvedCompanyId) {
      const { data: authData } = await supabase.auth.getUser()
      if (authData?.user?.id) {
        resolvedUserId = resolvedUserId || authData.user.id
        if (!resolvedCompanyId) {
          const { data: comp } = await supabase
            .from('companies')
            .select('id')
            .eq('owner_id', authData.user.id)
            .maybeSingle()
          if (comp?.id) {
            resolvedCompanyId = comp.id
          }
        }
      }
    }
  } catch (authErr) {
    console.warn('Error resolving user/company for quota check:', authErr)
  }

  try {
    // 1. Try backend RPC first (returns company & subscription overview)
    const { data: rpcData, error: rpcErr } = await supabase.rpc('web_get_company_subscription_billing')
    if (!rpcErr && rpcData?.has_company && rpcData?.subscription) {
      const sub = rpcData.subscription
      if (!resolvedCompanyId && rpcData.company?.id) {
        resolvedCompanyId = rpcData.company.id
      }
      planId = (sub.plan_id || 'free').toLowerCase()
      planName = sub.plan_name || PLAN_DISPLAY_NAMES[planId] || 'Free Plan'
      trackedJobsPosted = typeof sub.jobs_posted === 'number' ? sub.jobs_posted : 0
      subStartedAt = sub.started_at || null
      subExpiresAt = sub.expires_at || null

      if (planId === 'unlimited') {
        jobPostLimit = null
      } else if (typeof sub.job_post_limit === 'number') {
        jobPostLimit = sub.job_post_limit
      } else {
        jobPostLimit = PLAN_JOB_LIMITS[planId] ?? 1
      }
    } else if (resolvedCompanyId) {
      // 2. Fallback: Query company_subscriptions directly
      const { data: sub } = await supabase
        .from('company_subscriptions')
        .select('plan_id, jobs_posted, is_active, started_at, expires_at')
        .eq('company_id', resolvedCompanyId)
        .eq('is_active', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()

      if (sub?.plan_id) {
        planId = sub.plan_id.toLowerCase()
        planName = PLAN_DISPLAY_NAMES[planId] || `${planId.toUpperCase()} Plan`
        trackedJobsPosted = typeof sub.jobs_posted === 'number' ? sub.jobs_posted : 0
        subStartedAt = sub.started_at || null
        subExpiresAt = sub.expires_at || null
        jobPostLimit = PLAN_JOB_LIMITS[planId] !== undefined ? PLAN_JOB_LIMITS[planId] : 1
      }
    }
  } catch (err) {
    console.warn('Failed to load subscription quota from RPC, falling back to defaults:', err)
  }

  // Ensure expired paid plans fall back cleanly to Free Plan rules
  if (planId !== 'free' && subExpiresAt) {
    const expMs = new Date(subExpiresAt).getTime()
    if (!Number.isNaN(expMs) && expMs <= Date.now()) {
      planId = 'free'
      planName = PLAN_DISPLAY_NAMES.free
      jobPostLimit = 1
      subStartedAt = null
    }
  }

  // 3. Evaluate published (non-draft) jobs in create_job_post
  let publishedCount = 0
  let lifetimeNonDraftJobsCount = 0
  let activeJobsCount = 0
  let lastJobCreatedAt: string | null = null
  let nextEligiblePostAt: string | null = null
  let cooldownDaysRemaining = 0

  try {
    let jobsQuery = supabase
      .from('create_job_post')
      .select('id, status, created_at')

    if (resolvedCompanyId && resolvedUserId) {
      jobsQuery = jobsQuery.or(`company_id.eq.${resolvedCompanyId},posted_by.eq.${resolvedUserId}`)
    } else if (resolvedCompanyId) {
      jobsQuery = jobsQuery.eq('company_id', resolvedCompanyId)
    } else if (resolvedUserId) {
      jobsQuery = jobsQuery.eq('posted_by', resolvedUserId)
    }

    const { data: jobRows, error: jobsErr } = await jobsQuery

    if (!jobsErr && Array.isArray(jobRows)) {
      const nonDraftRows = jobRows.filter((row) => {
        const normalizedStatus = (row.status || 'active').trim().toLowerCase()
        return normalizedStatus !== 'draft'
      })

      lifetimeNonDraftJobsCount = nonDraftRows.length

      activeJobsCount = nonDraftRows.filter((row) => {
        const normalizedStatus = (row.status || 'active').trim().toLowerCase()
        return normalizedStatus === 'active'
      }).length

      // Find the most recent published job's created_at timestamp
      let latestCreatedMs = -1
      for (const row of nonDraftRows) {
        if (row.created_at) {
          const ts = new Date(row.created_at).getTime()
          if (!Number.isNaN(ts) && ts > latestCreatedMs) {
            latestCreatedMs = ts
            lastJobCreatedAt = new Date(ts).toISOString()
          }
        }
      }

      if (planId === 'free') {
        // Strict rolling 30-day rule: user can post a new job ONLY after completing
        // 30 full days from the previous published job's date of creation.
        const nowMs = Date.now()
        const rollingWindowStartMs = nowMs - FREE_PLAN_COOLDOWN_MS

        const recent30DayRows = nonDraftRows.filter((row) => {
          if (!row.created_at) return false
          const createdMs = new Date(row.created_at).getTime()
          return !Number.isNaN(createdMs) && createdMs > rollingWindowStartMs
        })

        publishedCount = recent30DayRows.length

        if (latestCreatedMs > 0) {
          const unlockMs = latestCreatedMs + FREE_PLAN_COOLDOWN_MS
          if (nowMs < unlockMs) {
            nextEligiblePostAt = new Date(unlockMs).toISOString()
            cooldownDaysRemaining = Math.max(1, Math.ceil((unlockMs - nowMs) / (24 * 60 * 60 * 1000)))
            // Guarantee publishedCount reflects the active cooldown block
            if (publishedCount < 1) {
              publishedCount = 1
            }
          }
        }
      } else if (subStartedAt) {
        const subStartMs = new Date(subStartedAt).getTime()
        if (!Number.isNaN(subStartMs)) {
          const cycleRows = nonDraftRows.filter((row) => {
            if (!row.created_at) return true
            const createdMs = new Date(row.created_at).getTime()
            return Number.isNaN(createdMs) || createdMs >= subStartMs
          })
          publishedCount = cycleRows.length
        } else {
          publishedCount = nonDraftRows.length
        }
      } else {
        publishedCount = nonDraftRows.length
      }
    }
  } catch (err) {
    console.warn('Failed to count jobs in create_job_post:', err)
  }

  const totalJobsCount = publishedCount

  // Synchronize company_subscriptions.jobs_posted if drifted
  if (resolvedCompanyId && typeof trackedJobsPosted === 'number' && trackedJobsPosted !== publishedCount) {
    void Promise.resolve(
      supabase
        .from('company_subscriptions')
        .update({
          jobs_posted: publishedCount,
          updated_at: new Date().toISOString(),
        })
        .eq('company_id', resolvedCompanyId)
    ).catch((syncErr: unknown) => {
      console.warn('Note synchronizing company_subscriptions jobs_posted:', syncErr)
    })
  }

  const isFreeCooldownActive = planId === 'free' && nextEligiblePostAt !== null
  const isLimitReached =
    isFreeCooldownActive || (jobPostLimit !== null && totalJobsCount >= jobPostLimit)
  const remainingJobs =
    jobPostLimit !== null
      ? isFreeCooldownActive
        ? 0
        : Math.max(0, jobPostLimit - totalJobsCount)
      : null

  return {
    companyId: resolvedCompanyId,
    planId,
    planName,
    jobPostLimit,
    totalJobsCount,
    lifetimeNonDraftJobsCount,
    activeJobsCount,
    remainingJobs,
    isLimitReached,
    lastJobCreatedAt,
    nextEligiblePostAt,
    cooldownDaysRemaining,
  }
}
