export interface CountryRef {
  id: string
  code: string
  name: string
  slug: string
}

export interface StateRef {
  id: string
  code: string
  name: string
  slug: string
}

export interface CityRef {
  id: string
  name: string
  slug: string
}

export interface MetroRegionRef {
  id: string
  name: string
  slug: string
  scopeLabel: string
  stateIds: string[]
  citySlugs: string[]
  aliases: string[]
}

export interface LocationCandidate {
  city: string
  citySlug: string
  state: string
  stateSlug: string
}

export interface NormalizedLocationResult {
  status: 'verified' | 'remote' | 'metro_region' | 'state_only' | 'ambiguous' | 'unmapped' | 'invalid'
  needsReview: boolean
  reason: string | null
  rawInput: string
  isRemote: boolean
  isMetroRegion: boolean
  country: CountryRef
  state: StateRef | null
  city: CityRef | null
  metroRegion: MetroRegionRef | null
  candidates: LocationCandidate[]
}

export interface VerifiedCityEntry {
  cityId: string
  city: string
  citySlug: string
  stateId: string
  state: string
  stateSlug: string
  countryCode: string
}

export interface NormalizedJobLocations {
  primary: NormalizedLocationResult
  all: NormalizedLocationResult[]
  verifiedCities: VerifiedCityEntry[]
  needsReview: boolean
  reviewReasons: string[]
}

export interface DisciplineRef {
  id: string
  slug: string
  name: string
  shortName: string
  navGroup?: boolean
  description?: string
}

export interface RoleRef {
  id: string
  slug: string
  name: string
  primaryDiscipline?: string
  secondaryDisciplines?: string[]
  aliases?: string[]
  requiresAecContext?: boolean
}

export interface SeniorityRef {
  id: string
  name: string
  slug: string
}

export interface SpecializationRef {
  id: string
  name: string
  slug: string
}

export interface ProjectContextRef {
  id: string
  name: string
}

export interface WorkArrangementRef {
  id: string
  label: string
  isFullyRemote: boolean
}

export interface EmploymentTypeRef {
  id: string
  label: string
  schemaValue: string
}

export interface JobClassificationResult {
  taxonomyVersion: string
  industryStatus: 'aec_confirmed' | 'out_of_scope' | 'ambiguous' | 'unmapped_role'
  needsReview: boolean
  reviewReason: string | null
  confidence: number
  originalTitle: string
  primaryRole: RoleRef | null
  secondaryRoles: RoleRef[]
  primaryDiscipline: DisciplineRef | null
  disciplines: DisciplineRef[]
  specializations: SpecializationRef[]
  seniority: SeniorityRef | null
  projectContexts: ProjectContextRef[]
  workArrangement: WorkArrangementRef
  employmentTypes: EmploymentTypeRef[]
}

export interface SchemaBaseSalary {
  '@type': 'MonetaryAmount'
  currency: string
  value: {
    '@type': 'QuantitativeValue'
    minValue?: number
    maxValue?: number
    unitText: 'YEAR' | 'MONTH'
  }
}

export interface NormalizedSalaryResult {
  status: 'verified' | 'ambiguous' | 'undisclosed' | 'invalid'
  needsReview: boolean
  reason: string | null
  rawMin: string | number | null
  rawMax: string | number | null
  rawPeriod: string | null
  rawUnit: string | null
  currency: string
  verifiedMin: number | null
  verifiedMax: number | null
  payPeriod: 'YEAR' | 'MONTH' | null
  inputUnit: string | null
  publicDisplay: string | null
  includeInSchema: boolean
  schemaBaseSalary: SchemaBaseSalary | null
}

export interface JobAuthenticityResult {
  isEligibleForPublicListing: boolean
  isActive: boolean
  isExpired: boolean
  isClosed: boolean
  isDraft: boolean
  isFlaggedTest: boolean
  employerDeadline: string | null
  freshnessExpiresAt: string | null
  reasons: string[]
}

export interface RawJobInput {
  id?: string
  title?: string | null
  company_id?: string | null
  companyId?: string | null
  company_name?: string | null
  companyName?: string | null
  company?: string | null
  company_logo_url?: string | null
  companyLogoUrl?: string | null
  company_logo?: string | null
  company_website?: string | null
  companyWebsite?: string | null
  is_confidential?: boolean | null
  isConfidential?: boolean | null
  is_employer_verified?: boolean | null
  isEmployerVerified?: boolean | null
  category?: string | null
  project_type?: string | null
  projectType?: string | null
  project_types?: string[] | null
  projectTypes?: string[] | null
  experience?: string | null
  work_type?: string | null
  workType?: string | null
  location?: string | null
  locations?: string[] | null
  employment_type?: string[] | string | null
  employmentTypes?: string[] | string | null
  salary_min?: string | number | null
  salaryMin?: string | number | null
  salary_max?: string | number | null
  salaryMax?: string | number | null
  salary_period?: string | null
  salaryPeriod?: string | null
  salary_input_unit?: string | null
  salaryUnit?: string | null
  salary_verification_status?: string | null
  currency?: string | null
  number_of_openings?: number | null
  numberOfOpenings?: number | null
  job_description?: string | null
  description?: string | null
  technical_requirements?: string | null
  technicalRequirements?: string | null
  responsibilities?: string | null
  about_us?: string | null
  aboutUs?: string | null
  skills?: string[] | null
  status?: string | null
  source_name?: string | null
  sourceName?: string | null
  source_external_id?: string | null
  sourceExternalId?: string | null
  requisition_code?: string | null
  requisitionCode?: string | null
  created_at?: string | null
  datePosted?: string | null
  updated_at?: string | null
  updatedAt?: string | null
  expires_at?: string | null
  freshness_expires_at?: string | null
  employer_deadline?: string | null
  application_deadline?: string | null
  last_confirmed_active_at?: string | null
}

export interface NormalizedJobRecord {
  id: string
  originalTitle: string
  canonicalJobPath: string
  shortJobPath: string
  companyId: string | null
  companyName: string
  companyLogoUrl: string | null
  companyWebsite: string | null
  isConfidential: boolean
  employerDisclosure: 'named' | 'confidential' | 'unlinked'
  isEmployerVerified: boolean
  description: string
  responsibilities: string
  technicalRequirements: string
  aboutUs: string
  skills: string[]
  experience: string | null
  numberOfOpenings: number
  status: string
  sourceName: string
  sourceExternalId: string | null
  requisitionCode: string | null
  datePosted: string | null
  lastModified: string | null
  lastConfirmedActiveAt: string | null
  employerDeadline: string | null
  freshnessExpiresAt: string | null
  locations: NormalizedJobLocations
  primaryCity: string | null
  primaryCitySlug: string | null
  primaryState: string | null
  primaryStateSlug: string | null
  classification: JobClassificationResult
  salary: NormalizedSalaryResult
  authenticity: JobAuthenticityResult
  isIndexableJob: boolean
  needsReview: boolean
  reviewFlags: string[]
}

export interface InventoryCounts {
  uniqueListings: number
  totalPositions: number
}

export interface DuplicatePair {
  jobIdA: string
  jobIdB: string
  confidence: number
  reason: string
  requiresReview: boolean
}

export const SITE_BASE_URL: string

export function toSlug(value: string | null | undefined): string
export function normalizeLocation(rawLocation: string | null | undefined): NormalizedLocationResult
export function normalizeJobLocations(
  rawLocation: string | null | undefined,
  rawLocations?: string[] | null
): NormalizedJobLocations
export function getLocationDataset(): {
  version: string
  updatedAt: string
  country: CountryRef
  metroRegions: MetroRegionRef[]
  states: Array<StateRef & { aliases: string[]; cities: Array<CityRef & { aliases: string[] }> }>
}
export function getMetroRegionBySlug(metroSlug: string): MetroRegionRef | null
export function getStateBySlug(stateSlug: string): (StateRef & { cities: CityRef[] }) | null
export function getCityBySlugs(stateSlug: string, citySlug: string): (CityRef & { stateName: string; stateSlug: string }) | null
export function isValidStateCityPair(stateSlug: string, citySlug: string): boolean

export function classifyJob(job: RawJobInput): JobClassificationResult
export function getTaxonomy(): {
  version: string
  updatedAt: string
  disciplines: DisciplineRef[]
  roles: RoleRef[]
}
export function getDisciplineBySlug(slug: string): DisciplineRef | null
export function getRoleBySlug(slug: string): RoleRef | null

export function normalizeSalary(params: {
  salaryMin?: string | number | null
  salaryMax?: string | number | null
  salaryPeriod?: string | null
  salaryUnit?: string | null
  currency?: string | null
  isSalaryVerified?: boolean
}): NormalizedSalaryResult

export function evaluateJobAuthenticity(job: RawJobInput, referenceNow?: Date): JobAuthenticityResult
export function detectLikelyDuplicates(jobs: NormalizedJobRecord[]): DuplicatePair[]
export function computeInventoryCounts(jobs: Array<{ id?: string; numberOfOpenings?: number; number_of_openings?: number }>): InventoryCounts
export function normalizeJobRecord(raw: RawJobInput, options?: { referenceNow?: Date }): NormalizedJobRecord
