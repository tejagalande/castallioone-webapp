import {
  normalizeLocation,
  normalizeJobLocations,
  toSlug,
  getLocationDataset,
  getMetroRegionBySlug,
  getStateBySlug,
  getCityBySlugs,
  isValidStateCityPair,
} from './locationNormalizer.mjs'
import {
  classifyJob,
  createTaxonomyClassifier,
  addRoleToTaxonomy,
  getTaxonomy,
  getDisciplineBySlug,
  getRoleBySlug,
} from './taxonomyNormalizer.mjs'
import { normalizeSalary, auditLegacySalaryForBackfill } from './salaryNormalizer.mjs'
import {
  evaluateJobAuthenticity,
  detectLikelyDuplicates,
  computeInventoryCounts,
} from './jobAuthenticity.mjs'

export const SITE_BASE_URL = 'https://www.castallioone.com'

/**
 * Produces a complete, normalized, validated canonical job entity from any raw Supabase or fixture record.
 */
export function normalizeJobRecord(raw, options = {}) {
  const referenceNow = options.referenceNow || new Date()
  const classifier = options.classifier || { classifyJob }

  const id = String(raw.id || '').trim()
  const originalTitle = String(raw.title || '').trim()
  const rawLocInput = raw.location ?? raw.city ?? ''
  const locations = normalizeJobLocations(rawLocInput, raw.locations)
  const classification = classifier.classifyJob(raw)
  const salary = normalizeSalary({
    salaryMin: raw.salary_min ?? raw.salaryMin,
    salaryMax: raw.salary_max ?? raw.salaryMax,
    salaryPeriod: raw.salary_period ?? raw.salaryPeriod,
    salaryUnit: raw.salary_input_unit ?? raw.salaryUnit,
    currency: raw.currency || 'INR',
    isSalaryVerified: raw.salary_verification_status === 'verified',
  })
  const authenticity = evaluateJobAuthenticity(raw, referenceNow)

  // Resolve employer display without inventing "Castallio Enterprise Partner"
  const isConfidential = Boolean(raw.is_confidential ?? raw.isConfidential)
  const resolvedCompanyName =
    raw.company_name || raw.companyName || raw.company || null
  const isEmployerVerified = Boolean(raw.is_employer_verified ?? raw.isEmployerVerified)

  let displayCompany = 'Confidential Employer'
  let employerDisclosure = 'confidential'
  if (!isConfidential && resolvedCompanyName && resolvedCompanyName !== 'Castallio Enterprise Partner') {
    displayCompany = String(resolvedCompanyName).trim()
    employerDisclosure = 'named'
  } else if (!isConfidential && (!resolvedCompanyName || resolvedCompanyName === 'Castallio Enterprise Partner')) {
    displayCompany = 'Hiring Employer (Name Pending Sync)'
    employerDisclosure = 'unlinked'
  }

  const primaryCity = locations.verifiedCities[0] || null
  const slugCityPart = primaryCity ? primaryCity.citySlug : locations.primary.isRemote ? 'remote' : 'india'
  const canonicalJobPath = `/jobs/job/${toSlug(id)}-${toSlug(originalTitle || 'aec-role')}-${slugCityPart}/`

  const datePostedRaw = raw.created_at || raw.datePosted || null
  const datePosted = datePostedRaw ? String(datePostedRaw).slice(0, 10) : null
  const updatedAtRaw = raw.updated_at || raw.updatedAt || datePostedRaw
  const lastModified = updatedAtRaw ? String(updatedAtRaw).slice(0, 10) : datePosted

  // Combine review flags
  const reviewFlags = []
  if (locations.needsReview) reviewFlags.push(...locations.reviewReasons)
  if (classification.needsReview && classification.reviewReason) reviewFlags.push(classification.reviewReason)
  if (salary.needsReview && salary.reason) reviewFlags.push(salary.reason)
  if (authenticity.isFlaggedTest) reviewFlags.push('flagged_test_or_gibberish')
  if (employerDisclosure === 'unlinked') reviewFlags.push('employer_name_unlinked')

  const isIndexableJob =
    authenticity.isEligibleForPublicListing &&
    classification.industryStatus === 'aec_confirmed' &&
    Boolean(classification.primaryRole) &&
    (locations.verifiedCities.length > 0 || locations.primary.isRemote || locations.primary.isMetroRegion)

  const openingsRaw = Number(raw.number_of_openings ?? raw.numberOfOpenings ?? 1)
  const numberOfOpenings = Number.isFinite(openingsRaw) && openingsRaw >= 1 ? Math.floor(openingsRaw) : 1

  const skills = Array.isArray(raw.skills)
    ? raw.skills.map((s) => String(s).trim()).filter(Boolean)
    : typeof raw.technical_requirements === 'string' && raw.technical_requirements.trim()
    ? raw.technical_requirements
        .split(/[,;\n•|]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2 && s.length <= 45)
        .slice(0, 12)
    : []

  return {
    id,
    originalTitle,
    canonicalJobPath,
    shortJobPath: `/jobs/${id}`,
    companyId: raw.company_id ?? raw.companyId ?? null,
    companyName: displayCompany,
    companyLogoUrl: raw.company_logo_url ?? raw.companyLogoUrl ?? raw.company_logo ?? null,
    companyWebsite: raw.company_website ?? raw.companyWebsite ?? null,
    isConfidential,
    employerDisclosure,
    isEmployerVerified,
    description: String(raw.job_description ?? raw.description ?? '').trim(),
    responsibilities: String(raw.responsibilities ?? '').trim(),
    technicalRequirements: String(raw.technical_requirements ?? raw.technicalRequirements ?? '').trim(),
    aboutUs: String(raw.about_us ?? raw.aboutUs ?? '').trim(),
    skills,
    experience: String(raw.experience ?? '').trim() || null,
    numberOfOpenings,
    status: String(raw.status || 'active').toLowerCase(),
    sourceName: raw.source_name ?? raw.sourceName ?? 'direct_employer',
    sourceExternalId: raw.source_external_id ?? raw.sourceExternalId ?? null,
    requisitionCode: raw.requisition_code ?? raw.requisitionCode ?? null,
    datePosted,
    lastModified,
    lastConfirmedActiveAt: raw.last_confirmed_active_at ?? raw.updated_at ?? raw.created_at ?? null,
    employerDeadline: authenticity.employerDeadline ? String(authenticity.employerDeadline).slice(0, 10) : null,
    freshnessExpiresAt: authenticity.freshnessExpiresAt ? String(authenticity.freshnessExpiresAt).slice(0, 10) : null,
    locations,
    primaryCity: primaryCity ? primaryCity.city : null,
    primaryCitySlug: primaryCity ? primaryCity.citySlug : null,
    primaryState: primaryCity ? primaryCity.state : locations.primary.state?.name ?? null,
    primaryStateSlug: primaryCity ? primaryCity.stateSlug : locations.primary.state?.slug ?? null,
    classification,
    salary,
    authenticity,
    isIndexableJob,
    needsReview: reviewFlags.length > 0,
    reviewFlags: Array.from(new Set(reviewFlags)),
  }
}

export {
  normalizeLocation,
  normalizeJobLocations,
  toSlug,
  getLocationDataset,
  getMetroRegionBySlug,
  getStateBySlug,
  getCityBySlugs,
  isValidStateCityPair,
  classifyJob,
  createTaxonomyClassifier,
  addRoleToTaxonomy,
  getTaxonomy,
  getDisciplineBySlug,
  getRoleBySlug,
  normalizeSalary,
  auditLegacySalaryForBackfill,
  evaluateJobAuthenticity,
  detectLikelyDuplicates,
  computeInventoryCounts,
}
