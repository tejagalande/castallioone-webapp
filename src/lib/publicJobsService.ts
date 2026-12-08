import { supabase } from './supabase'
import {
  normalizeJobRecord,
  type NormalizedJobRecord,
  type RawJobInput,
} from './normalization'

export interface JobReportInput {
  jobId: string
  reasonCode:
    | 'expired_or_filled'
    | 'inaccurate_salary'
    | 'wrong_location'
    | 'spam_or_fake'
    | 'duplicate_listing'
    | 'other'
  details?: string
}

export interface EmployerEnquiryInput {
  companyName: string
  contactName: string
  workEmail: string
  phone?: string
  targetDisciplines: string[]
  targetCities: string[]
  hiringVolume: string
  notes?: string
  sourcePage: string
}

/**
 * Fetches active public jobs using the safe SECURITY DEFINER RPC (which joins real
 * employer identity without weakening companies RLS), falling back gracefully to
 * direct `create_job_post` reads if the migration has not yet been applied remotely.
 */
export async function fetchPublicJobs(options?: {
  limit?: number
  includeClosed?: boolean
}): Promise<NormalizedJobRecord[]> {
  const limit = options?.limit ?? 200
  const includeClosed = options?.includeClosed ?? false

  // 1. Try new safe public catalog RPC first
  const rpcRes = await supabase.rpc('get_public_jobs_catalog', {
    p_limit: limit,
    p_offset: 0,
    p_include_closed: includeClosed,
  })

  if (!rpcRes.error && Array.isArray(rpcRes.data)) {
    return (rpcRes.data as RawJobInput[]).map((row) => normalizeJobRecord(row))
  }

  // 2. Fallback to direct table query (works before migration is applied)
  const JOB_COLS =
    'id, company_id, title, category, project_type, project_types, experience, work_type, location, locations, employment_type, salary_min, salary_max, salary_period, number_of_openings, job_description, technical_requirements, responsibilities, about_us, status, expires_at, created_at, updated_at'

  let query = supabase
    .from('create_job_post')
    .select(JOB_COLS)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (!includeClosed) {
    query = query.eq('status', 'active')
  }

  const { data, error } = await query
  if (error) {
    throw new Error(error.message)
  }

  return ((data ?? []) as RawJobInput[]).map((row) => normalizeJobRecord(row))
}

/**
 * Fetches a single public job detail (active, closed, or expired) by ID.
 */
export async function fetchPublicJobById(jobId: string): Promise<NormalizedJobRecord | null> {
  if (!jobId) return null

  const rpcRes = await supabase.rpc('get_public_job_detail', { p_job_id: jobId })
  if (!rpcRes.error && Array.isArray(rpcRes.data) && rpcRes.data.length > 0) {
    return normalizeJobRecord(rpcRes.data[0] as RawJobInput)
  }

  const JOB_COLS =
    'id, company_id, title, category, project_type, project_types, experience, work_type, location, locations, employment_type, salary_min, salary_max, salary_period, number_of_openings, job_description, technical_requirements, responsibilities, about_us, status, expires_at, created_at, updated_at'

  const { data, error } = await supabase
    .from('create_job_post')
    .select(JOB_COLS)
    .eq('id', jobId)
    .maybeSingle()

  if (error || !data) {
    return null
  }

  return normalizeJobRecord(data as RawJobInput)
}

/**
 * Extracts a UUID prefix from a slugged job path like `{uuid}-{title}-{city}`.
 */
export function extractJobIdFromSlug(slugOrId: string): string {
  const uuidMatch = slugOrId.match(
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  )
  return uuidMatch ? uuidMatch[1] : slugOrId
}

/**
 * Submits a user job report to `public.job_reports`.
 */
export async function submitJobReport(input: JobReportInput): Promise<{ ok: boolean; error?: string }> {
  const { data: userData } = await supabase.auth.getUser()
  const { error } = await supabase.from('job_reports').insert({
    job_id: input.jobId,
    reporter_user_id: userData?.user?.id ?? null,
    reason_code: input.reasonCode,
    details: input.details?.trim().slice(0, 1500) || null,
  })

  if (error) {
    return { ok: false, error: error.message }
  }
  return { ok: true }
}

/**
 * Submits an employer hiring enquiry (separate from candidate applications).
 */
export async function submitEmployerEnquiry(
  input: EmployerEnquiryInput
): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabase.from('employer_enquiries').insert({
    company_name: input.companyName.trim(),
    contact_name: input.contactName.trim(),
    work_email: input.workEmail.trim(),
    phone: input.phone?.trim() || null,
    target_disciplines: input.targetDisciplines,
    target_cities: input.targetCities,
    hiring_volume: input.hiringVolume.trim(),
    notes: input.notes?.trim() || null,
    source_page: input.sourcePage,
  })

  if (error) {
    return { ok: false, error: error.message }
  }
  return { ok: true }
}
