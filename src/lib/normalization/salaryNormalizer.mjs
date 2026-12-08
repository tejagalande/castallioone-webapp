/**
 * Strict Salary Validation & Safe Data Correction Layer
 * -----------------------------------------------------
 * Core safety guarantees:
 * 1. Preserves original employer input (rawMin, rawMax, rawPeriod, rawUnit, currency).
 * 2. NEVER infers that bare small numbers like "4–5" or "8–13" mean annual lakhs (LPA).
 * 3. Flags ambiguous salary inputs for administrator review and OMITS unverified numeric
 *    claims from public metadata, summaries, and JobPosting JSON-LD structured data.
 */

const CURRENCY_CODE_MAP = {
  inr: 'INR',
  '₹': 'INR',
  '₹ (inr)': 'INR',
  rs: 'INR',
  'rs.': 'INR',
  usd: 'USD',
  '$': 'USD',
  aed: 'AED',
  gbp: 'GBP',
  eur: 'EUR',
}

function parseNumeric(val) {
  if (val === null || val === undefined || val === '') return null
  const cleaned = String(val).replace(/[₹$,\s]/g, '').trim()
  if (!cleaned) return null
  const num = Number(cleaned)
  return Number.isFinite(num) ? num : null
}

function normalizeCurrency(rawCurrency) {
  if (!rawCurrency) return 'INR'
  const key = String(rawCurrency).toLowerCase().trim()
  return CURRENCY_CODE_MAP[key] || (key.length === 3 ? key.toUpperCase() : 'INR')
}

function formatInr(amount) {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`
}

function formatLpa(value) {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)))
}

/**
 * Normalizes and validates salary fields for public rendering and structured data.
 */
export function normalizeSalary({
  salaryMin,
  salaryMax,
  salaryPeriod,
  salaryUnit,
  currency = 'INR',
  isSalaryVerified = false,
}) {
  const rawMin = salaryMin ?? null
  const rawMax = salaryMax ?? null
  const rawPeriod = salaryPeriod ? String(salaryPeriod).trim().toLowerCase() : null
  const rawUnit = salaryUnit ? String(salaryUnit).trim().toLowerCase() : null
  const isoCurrency = normalizeCurrency(currency)

  const minVal = parseNumeric(salaryMin)
  const maxVal = parseNumeric(salaryMax)

  // Undisclosed
  if (minVal === null && maxVal === null) {
    return {
      status: 'undisclosed',
      needsReview: false,
      reason: null,
      rawMin,
      rawMax,
      rawPeriod,
      rawUnit,
      currency: isoCurrency,
      verifiedMin: null,
      verifiedMax: null,
      payPeriod: null,
      inputUnit: null,
      publicDisplay: null,
      includeInSchema: false,
      schemaBaseSalary: null,
    }
  }

  // Negative or inverted range -> invalid
  if ((minVal !== null && minVal <= 0) || (maxVal !== null && maxVal <= 0)) {
    return {
      status: 'invalid',
      needsReview: true,
      reason: 'non_positive_salary_value',
      rawMin,
      rawMax,
      rawPeriod,
      rawUnit,
      currency: isoCurrency,
      verifiedMin: null,
      verifiedMax: null,
      payPeriod: null,
      inputUnit: null,
      publicDisplay: null,
      includeInSchema: false,
      schemaBaseSalary: null,
    }
  }

  if (minVal !== null && maxVal !== null && minVal > maxVal) {
    return {
      status: 'invalid',
      needsReview: true,
      reason: 'min_exceeds_max',
      rawMin,
      rawMax,
      rawPeriod,
      rawUnit,
      currency: isoCurrency,
      verifiedMin: null,
      verifiedMax: null,
      payPeriod: null,
      inputUnit: null,
      publicDisplay: null,
      includeInSchema: false,
      schemaBaseSalary: null,
    }
  }

  const probe = minVal ?? maxVal

  // Case 1: Explicit annual LPA (`yearly_lpa` or explicit unit `lakhs` with annual period)
  const isExplicitLpa =
    rawPeriod === 'yearly_lpa' ||
    rawPeriod === 'lpa' ||
    (rawUnit === 'lakhs' && (rawPeriod === 'yearly' || rawPeriod === 'annual' || rawPeriod === 'year'))

  if (isExplicitLpa) {
    // Plausible LPA range: 0.6 LPA to 300 LPA
    if (probe >= 0.6 && (maxVal ?? minVal) <= 300) {
      const annualMin = minVal !== null ? Math.round(minVal * 100000) : null
      const annualMax = maxVal !== null ? Math.round(maxVal * 100000) : null
      const display =
        minVal !== null && maxVal !== null && minVal !== maxVal
          ? `₹${formatLpa(minVal)}–${formatLpa(maxVal)} LPA`
          : minVal !== null
          ? `₹${formatLpa(minVal)} LPA`
          : `Up to ₹${formatLpa(maxVal)} LPA`

      return {
        status: 'verified',
        needsReview: false,
        reason: null,
        rawMin,
        rawMax,
        rawPeriod,
        rawUnit: 'lakhs',
        currency: isoCurrency,
        verifiedMin: annualMin,
        verifiedMax: annualMax,
        payPeriod: 'YEAR',
        inputUnit: 'lakhs',
        publicDisplay: display,
        includeInSchema: true,
        schemaBaseSalary: {
          '@type': 'MonetaryAmount',
          currency: isoCurrency,
          value: {
            '@type': 'QuantitativeValue',
            ...(annualMin !== null ? { minValue: annualMin } : {}),
            ...(annualMax !== null ? { maxValue: annualMax } : {}),
            unitText: 'YEAR',
          },
        },
      }
    }

    return {
      status: 'ambiguous',
      needsReview: true,
      reason: 'lpa_value_out_of_plausible_range',
      rawMin,
      rawMax,
      rawPeriod,
      rawUnit: 'lakhs',
      currency: isoCurrency,
      verifiedMin: null,
      verifiedMax: null,
      payPeriod: null,
      inputUnit: 'lakhs',
      publicDisplay: null,
      includeInSchema: false,
      schemaBaseSalary: null,
    }
  }

  // Case 2: Explicit yearly in rupees
  const isExplicitYearlyRupees =
    (rawPeriod === 'yearly' || rawPeriod === 'annual' || rawPeriod === 'year') &&
    (!rawUnit || rawUnit === 'rupees' || rawUnit === 'inr')

  if (isExplicitYearlyRupees) {
    if (probe >= 60000 && (maxVal ?? minVal) <= 50000000) {
      const display =
        minVal !== null && maxVal !== null && minVal !== maxVal
          ? `${formatInr(minVal)}–${formatInr(maxVal)} / year`
          : minVal !== null
          ? `${formatInr(minVal)} / year`
          : `Up to ${formatInr(maxVal)} / year`

      return {
        status: 'verified',
        needsReview: false,
        reason: null,
        rawMin,
        rawMax,
        rawPeriod,
        rawUnit: 'rupees',
        currency: isoCurrency,
        verifiedMin: minVal,
        verifiedMax: maxVal,
        payPeriod: 'YEAR',
        inputUnit: 'rupees',
        publicDisplay: display,
        includeInSchema: true,
        schemaBaseSalary: {
          '@type': 'MonetaryAmount',
          currency: isoCurrency,
          value: {
            '@type': 'QuantitativeValue',
            ...(minVal !== null ? { minValue: minVal } : {}),
            ...(maxVal !== null ? { maxValue: maxVal } : {}),
            unitText: 'YEAR',
          },
        },
      }
    }

    return {
      status: 'ambiguous',
      needsReview: true,
      reason: 'yearly_rupee_value_implausible',
      rawMin,
      rawMax,
      rawPeriod,
      rawUnit: 'rupees',
      currency: isoCurrency,
      verifiedMin: null,
      verifiedMax: null,
      payPeriod: null,
      inputUnit: 'rupees',
      publicDisplay: null,
      includeInSchema: false,
      schemaBaseSalary: null,
    }
  }

  // Case 3: Explicit monthly in rupees
  const isExplicitMonthly = rawPeriod === 'monthly' || rawPeriod === 'month'
  if (isExplicitMonthly) {
    // Reject implausibly low monthly INR values (e.g. 4-5, 8-13, 2000-55000 with suspicious typo)
    if (probe < 5000 || (maxVal ?? minVal) > 2500000) {
      return {
        status: 'ambiguous',
        needsReview: true,
        reason: 'monthly_value_implausibly_low_or_high',
        rawMin,
        rawMax,
        rawPeriod,
        rawUnit: rawUnit || 'rupees',
        currency: isoCurrency,
        verifiedMin: null,
        verifiedMax: null,
        payPeriod: null,
        inputUnit: rawUnit || 'rupees',
        publicDisplay: null,
        includeInSchema: false,
        schemaBaseSalary: null,
      }
    }

    // Suspiciously wide spread (> 5x, e.g. 2000 to 55000)
    if (minVal !== null && maxVal !== null && maxVal / minVal > 5) {
      return {
        status: 'ambiguous',
        needsReview: true,
        reason: 'implausibly_wide_salary_spread',
        rawMin,
        rawMax,
        rawPeriod,
        rawUnit: rawUnit || 'rupees',
        currency: isoCurrency,
        verifiedMin: null,
        verifiedMax: null,
        payPeriod: null,
        inputUnit: rawUnit || 'rupees',
        publicDisplay: null,
        includeInSchema: false,
        schemaBaseSalary: null,
      }
    }

    const display =
      minVal !== null && maxVal !== null && minVal !== maxVal
        ? `${formatInr(minVal)}–${formatInr(maxVal)} / month`
        : minVal !== null
        ? `${formatInr(minVal)} / month`
        : `Up to ${formatInr(maxVal)} / month`

    return {
      status: 'verified',
      needsReview: false,
      reason: null,
      rawMin,
      rawMax,
      rawPeriod,
      rawUnit: 'rupees',
      currency: isoCurrency,
      verifiedMin: minVal,
      verifiedMax: maxVal,
      payPeriod: 'MONTH',
      inputUnit: 'rupees',
      publicDisplay: display,
      includeInSchema: true,
      schemaBaseSalary: {
        '@type': 'MonetaryAmount',
        currency: isoCurrency,
        value: {
          '@type': 'QuantitativeValue',
          ...(minVal !== null ? { minValue: minVal } : {}),
          ...(maxVal !== null ? { maxValue: maxVal } : {}),
          unitText: 'MONTH',
        },
      },
    }
  }

  // Case 4: Missing pay period / unit — NEVER guess LPA for small numbers (e.g. 4-5 or 8-13)!
  if (probe < 1000) {
    return {
      status: 'ambiguous',
      needsReview: true,
      reason: 'missing_unit_small_numeric_salary_never_inferred',
      rawMin,
      rawMax,
      rawPeriod,
      rawUnit,
      currency: isoCurrency,
      verifiedMin: null,
      verifiedMax: null,
      payPeriod: null,
      inputUnit: null,
      publicDisplay: null,
      includeInSchema: false,
      schemaBaseSalary: null,
    }
  }

  // Legacy INR value without explicit salary_period: only trust if explicitly verified flag is set
  if (isSalaryVerified && probe >= 8000 && (maxVal ?? minVal) <= 500000) {
    const display =
      minVal !== null && maxVal !== null && minVal !== maxVal
        ? `${formatInr(minVal)}–${formatInr(maxVal)} / month`
        : `${formatInr(probe)} / month`
    return {
      status: 'verified',
      needsReview: false,
      reason: null,
      rawMin,
      rawMax,
      rawPeriod: 'monthly',
      rawUnit: 'rupees',
      currency: isoCurrency,
      verifiedMin: minVal,
      verifiedMax: maxVal,
      payPeriod: 'MONTH',
      inputUnit: 'rupees',
      publicDisplay: display,
      includeInSchema: true,
      schemaBaseSalary: {
        '@type': 'MonetaryAmount',
        currency: isoCurrency,
        value: {
          '@type': 'QuantitativeValue',
          ...(minVal !== null ? { minValue: minVal } : {}),
          ...(maxVal !== null ? { maxValue: maxVal } : {}),
          unitText: 'MONTH',
        },
      },
    }
  }

  return {
    status: 'ambiguous',
    needsReview: true,
    reason: 'missing_explicit_pay_period',
    rawMin,
    rawMax,
    rawPeriod,
    rawUnit,
    currency: isoCurrency,
    verifiedMin: null,
    verifiedMax: null,
    payPeriod: null,
    inputUnit: null,
    publicDisplay: null,
    includeInSchema: false,
    schemaBaseSalary: null,
  }
}

/**
 * Analyzes a legacy salary record for dry-run backfill reporting.
 * Only proposes automatic correction when deterministic, unambiguous evidence exists.
 */
export function auditLegacySalaryForBackfill(job) {
  const normalized = normalizeSalary({
    salaryMin: job.salary_min ?? job.salaryMin,
    salaryMax: job.salary_max ?? job.salaryMax,
    salaryPeriod: job.salary_period ?? job.salaryPeriod,
    salaryUnit: job.salary_unit ?? job.salaryUnit,
    currency: job.currency || 'INR',
  })

  if (normalized.status === 'verified' || normalized.status === 'undisclosed') {
    return {
      action: 'no_change',
      autoCorrectEligible: false,
      normalized,
      evidence: null,
      proposedUpdate: null,
    }
  }

  const desc = String(job.job_description ?? job.description ?? '')
  const minVal = parseNumeric(job.salary_min ?? job.salaryMin)
  const maxVal = parseNumeric(job.salary_max ?? job.salaryMax)

  // Check if description explicitly quotes the exact same numbers with an explicit unit
  if (minVal !== null && minVal < 100) {
    const lpaPattern = new RegExp(`\\b${minVal}(?:\\s*[-–to]+\\s*${maxVal ?? ''})?\\s*(?:lpa|lakhs?\\s*per\\s*annum|lac\\s*pa)\\b`, 'i')
    if (lpaPattern.test(desc)) {
      return {
        action: 'queue_for_admin_review',
        autoCorrectEligible: false,
        normalized,
        evidence: 'Description mentions LPA matching numeric bounds; requires admin confirmation before updating salary_period to yearly_lpa.',
        proposedUpdate: {
          salary_period: 'yearly_lpa',
          salary_input_unit: 'lakhs',
          salary_verification_status: 'needs_review',
        },
      }
    }
  }

  // Deterministic monthly evidence ONLY if description explicitly states "per month" / "/month" alongside plausible INR range
  if (minVal !== null && minVal >= 10000 && (maxVal ?? minVal) <= 300000) {
    const monthlyPattern = /\b(?:per\s*month|\/\s*month|monthly\s*salary|p\.m\.)\b/i
    if (monthlyPattern.test(desc)) {
      return {
        action: 'auto_correct_eligible',
        autoCorrectEligible: true,
        normalized,
        evidence: `Explicit monthly unit wording found in job description with plausible INR range (${minVal}–${maxVal ?? minVal}).`,
        proposedUpdate: {
          salary_period: 'monthly',
          salary_input_unit: 'rupees',
          salary_verification_status: 'verified',
        },
      }
    }
  }

  return {
    action: 'queue_for_admin_review',
    autoCorrectEligible: false,
    normalized,
    evidence: `Original values (${normalized.rawMin ?? 'null'} - ${normalized.rawMax ?? 'null'}, period=${normalized.rawPeriod ?? 'null'}) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies.`,
    proposedUpdate: {
      salary_verification_status: 'ambiguous',
    },
  }
}
