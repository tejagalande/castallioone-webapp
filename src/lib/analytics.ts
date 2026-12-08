/**
 * PII-Free Analytics Instrumentation Layer
 * ----------------------------------------
 * Dispatches standardized discovery & conversion events to Google Tag Manager
 * (`window.dataLayer`) with built-in deduplication and strict PII stripping.
 *
 * NEVER sends CVs, candidate names, emails, phone numbers, messages, or application text.
 */

export type AnalyticsEventName =
  | 'job_directory_view'
  | 'job_detail_view'
  | 'apply_start'
  | 'apply_complete'
  | 'job_alert_created'
  | 'employer_lead_created'
  | 'blog_view'
  | 'blog_to_jobs_click'
  | 'app_store_click'

const FORBIDDEN_PII_KEYS = new Set([
  'email',
  'work_email',
  'phone',
  'mobile',
  'name',
  'full_name',
  'contact_name',
  'candidate_name',
  'cv',
  'resume',
  'resume_url',
  'message',
  'notes',
  'cover_letter',
  'application_text',
  'password',
])

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/
const PHONE_REGEX = /(?:\+?\d[\s-]?){9,14}/

declare global {
  interface Window {
    dataLayer?: Array<Record<string, unknown>>
  }
}

const recentEventKeys = new Map<string, number>()
const DEDUP_WINDOW_MS = 10_000

export function sanitizeAnalyticsPayload(
  params?: Record<string, unknown>
): Record<string, string | number | boolean> {
  if (!params) return {}
  const clean: Record<string, string | number | boolean> = {}

  for (const [key, value] of Object.entries(params)) {
    const normalizedKey = key.toLowerCase().trim()
    if (FORBIDDEN_PII_KEYS.has(normalizedKey)) continue
    if (value === null || value === undefined) continue

    if (typeof value === 'boolean' || typeof value === 'number') {
      if (typeof value === 'number' && !Number.isFinite(value)) continue
      clean[key] = value
      continue
    }

    if (typeof value === 'string') {
      const trimmed = value.trim().slice(0, 120)
      if (!trimmed) continue
      if (EMAIL_REGEX.test(trimmed) || PHONE_REGEX.test(trimmed)) continue
      clean[key] = trimmed
    }
  }

  return clean
}

/**
 * Fires a deduplicated, PII-free analytics event to GTM dataLayer.
 */
export function trackAnalyticsEvent(
  eventName: AnalyticsEventName,
  params?: Record<string, unknown>,
  dedupKey?: string
): boolean {
  if (typeof window === 'undefined') return false

  const sanitized = sanitizeAnalyticsPayload(params)
  const effectiveKey = dedupKey || `${eventName}:${JSON.stringify(sanitized)}`
  const now = Date.now()
  const lastFired = recentEventKeys.get(effectiveKey)

  if (lastFired && now - lastFired < DEDUP_WINDOW_MS) {
    return false
  }

  recentEventKeys.set(effectiveKey, now)

  // Bound memory of dedup map
  if (recentEventKeys.size > 200) {
    for (const [k, ts] of recentEventKeys.entries()) {
      if (now - ts > DEDUP_WINDOW_MS * 2) {
        recentEventKeys.delete(k)
      }
    }
  }

  window.dataLayer = window.dataLayer || []
  window.dataLayer.push({
    event: eventName,
    event_timestamp: new Date(now).toISOString(),
    ...sanitized,
  })

  return true
}

/**
 * Validates that a returnTo redirect path is strictly an internal relative URL.
 */
export function sanitizeReturnToPath(path: string | null | undefined): string | null {
  if (!path) return null
  const trimmed = path.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return null
  }
  if (trimmed === '/signin' || trimmed === '/signup') {
    return null
  }
  return trimmed
}
