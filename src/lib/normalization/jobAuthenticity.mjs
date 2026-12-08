/**
 * Job Authenticity, Test-Data Filtering, Freshness & Duplicate Detection
 * ----------------------------------------------------------------------
 * - Rejects test/fabricated/gibberish listings before public publication.
 * - Detects likely duplicates via source IDs and meaningful job attributes
 *   WITHOUT merging separate requisitions solely because employer + title + city match.
 * - Separates employer-supplied deadlines from platform freshness expiration.
 * - Counts unique active listings separately from total openings.
 */

const TEST_TITLE_PATTERNS = [
  /\btest\s*job\b/i,
  /\bdummy\s*job\b/i,
  /\bsample\s*job\b/i,
  /\blorem\s+ipsum\b/i,
  /\basdf+\b/i,
  /\bqwerty+\b/i,
]

function isKeyboardMash(text) {
  const cleaned = String(text || '').trim()
  if (!cleaned) return true
  const tokens = cleaned.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true

  // Detect very long unspaced gibberish strings (e.g. "isfhlsdjfasldjfbaslidfncasldjcnasdlkjcsadljffbaslbdjb")
  const longNonUrlTokens = tokens.filter(
    (t) => t.length >= 26 && !/^https?:\/\//i.test(t) && !t.includes('/') && !t.includes('@')
  )
  if (longNonUrlTokens.length > 0) {
    for (const tok of longNonUrlTokens) {
      const lettersOnly = tok.replace(/[^a-zA-Z]/g, '').toLowerCase()
      const vowels = (lettersOnly.match(/[aeiou]/g) || []).length
      if (lettersOnly.length >= 24 && vowels / lettersOnly.length < 0.22) {
        return true
      }
    }
  }

  // Detect low vowel ratio across short descriptions
  if (tokens.length < 8) {
    const letters = cleaned.replace(/[^a-zA-Z]/g, '').toLowerCase()
    const vowels = (letters.match(/[aeiou]/g) || []).length
    if (letters.length >= 15 && vowels / letters.length < 0.2) {
      return true
    }
  }

  return false
}

/**
 * Evaluates whether a job record is authentic and eligible for public indexing.
 */
export function evaluateJobAuthenticity(job, referenceNow = new Date()) {
  const reasons = []
  const title = String(job.title || '').trim()
  const desc = String(job.description || job.job_description || '').trim()
  const status = String(job.status || 'active').toLowerCase().trim()

  if (!title || title.length < 3) {
    reasons.push('missing_or_short_title')
  }
  if (TEST_TITLE_PATTERNS.some((p) => p.test(title))) {
    reasons.push('test_or_placeholder_title')
  }
  if (!desc || desc.length < 40) {
    reasons.push('insufficient_description')
  }
  if (isKeyboardMash(desc) || isKeyboardMash(title)) {
    reasons.push('gibberish_or_test_content')
  }

  // Status check: drafts, closed, expired, deleted are NOT active public inventory
  const isActiveStatus = status === 'active'
  if (!isActiveStatus) {
    reasons.push(`non_active_status_${status}`)
  }

  // Freshness vs employer deadline distinction
  const nowIso = referenceNow.toISOString()
  const employerDeadline = job.employer_deadline || job.application_deadline || null
  const freshnessExpiresAt = job.expires_at || job.freshness_expires_at || job.validThrough || null

  const isPastEmployerDeadline = Boolean(employerDeadline && new Date(employerDeadline).toISOString() < nowIso)
  const isPastFreshnessWindow = Boolean(freshnessExpiresAt && new Date(freshnessExpiresAt).toISOString() < nowIso)

  if (isPastEmployerDeadline) {
    reasons.push('past_employer_deadline')
  }
  if (isPastFreshnessWindow) {
    reasons.push('past_platform_freshness_window')
  }

  const isFlaggedTest = reasons.some((r) =>
    ['test_or_placeholder_title', 'gibberish_or_test_content', 'insufficient_description'].includes(r)
  )

  return {
    isEligibleForPublicListing: reasons.length === 0,
    isActive: isActiveStatus && !isPastEmployerDeadline && !isPastFreshnessWindow,
    isExpired: isPastEmployerDeadline || isPastFreshnessWindow || status === 'expired',
    isClosed: status === 'closed',
    isDraft: status === 'draft',
    isFlaggedTest,
    employerDeadline,
    freshnessExpiresAt,
    reasons,
  }
}

function tokenizeForSimilarity(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4)
  )
}

function jaccardSimilarity(setA, setB) {
  if (setA.size === 0 && setB.size === 0) return 0
  let intersection = 0
  for (const item of setA) {
    if (setB.has(item)) intersection++
  }
  const union = setA.size + setB.size - intersection
  return union === 0 ? 0 : intersection / union
}

/**
 * Detects likely duplicates across a list of normalized jobs.
 * Never merges separate requisitions solely because employer, title, and city match:
 * requires either identical source external ID OR high attribute + description similarity.
 */
export function detectLikelyDuplicates(jobs) {
  const flaggedPairs = []

  for (let i = 0; i < jobs.length; i++) {
    for (let j = i + 1; j < jobs.length; j++) {
      const a = jobs[i]
      const b = jobs[j]
      if (a.id === b.id) continue

      // 1. Exact external source match
      if (a.sourceName && b.sourceName && a.sourceExternalId && b.sourceExternalId) {
        if (a.sourceName === b.sourceName && a.sourceExternalId === b.sourceExternalId) {
          flaggedPairs.push({
            jobIdA: a.id,
            jobIdB: b.id,
            confidence: 1.0,
            reason: 'identical_source_external_id',
            requiresReview: true,
          })
          continue
        }
      }

      // 2. If distinct employer requisition codes exist, treat as separate requisitions
      if (a.requisitionCode && b.requisitionCode && a.requisitionCode !== b.requisitionCode) {
        continue
      }

      const sameEmployer =
        (a.companyId && b.companyId && a.companyId === b.companyId) ||
        (a.companyName && b.companyName && a.companyName.toLowerCase() === b.companyName.toLowerCase() && !a.isConfidential)
      const sameTitle = String(a.title || '').toLowerCase().trim() === String(b.title || '').toLowerCase().trim()
      const sameCity = a.primaryCitySlug && b.primaryCitySlug && a.primaryCitySlug === b.primaryCitySlug

      if (!sameEmployer || !sameTitle || !sameCity) {
        continue
      }

      // Employer + title + city match is NOT enough by itself! Check meaningful attributes:
      const tokensA = tokenizeForSimilarity(a.description || a.job_description)
      const tokensB = tokenizeForSimilarity(b.description || b.job_description)
      const descSim = jaccardSimilarity(tokensA, tokensB)

      const sameExperience =
        !a.experience ||
        !b.experience ||
        String(a.experience).toLowerCase().trim() === String(b.experience).toLowerCase().trim()
      const sameWorkType =
        !a.workType ||
        !b.workType ||
        String(a.workType).toLowerCase().trim() === String(b.workType).toLowerCase().trim()

      if (descSim >= 0.85 && sameExperience && sameWorkType) {
        flaggedPairs.push({
          jobIdA: a.id,
          jobIdB: b.id,
          confidence: Number(descSim.toFixed(2)),
          reason: 'high_attribute_and_description_similarity',
          requiresReview: true,
        })
      }
    }
  }

  return flaggedPairs
}

/**
 * Counts unique active listings separately from total advertised positions (number_of_openings).
 */
export function computeInventoryCounts(jobs) {
  const uniqueById = new Map()
  for (const job of jobs) {
    if (!job?.id) continue
    if (!uniqueById.has(job.id)) {
      uniqueById.set(job.id, job)
    }
  }
  let totalPositions = 0
  for (const job of uniqueById.values()) {
    const openings = Number(job.numberOfOpenings ?? job.number_of_openings ?? 1)
    totalPositions += Number.isFinite(openings) && openings >= 1 ? Math.floor(openings) : 1
  }
  return {
    uniqueListings: uniqueById.size,
    totalPositions,
  }
}
