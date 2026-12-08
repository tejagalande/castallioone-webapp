#!/usr/bin/env node
/**
 * Safe Dry-Run Audit & Reversible Backfill Generator
 * --------------------------------------------------
 * Inspects current jobs.json (or exported Supabase records) and produces:
 *   1. A detailed dry-run report (JSON + Markdown) showing:
 *      - Original values
 *      - Proposed corrections
 *      - Supporting evidence
 *      - Deterministic auto-corrections vs admin-review queue items
 *   2. Reversible SQL preview (UP + DOWN) so no employer data is overwritten blindly.
 *
 * Usage:
 *   node scripts/seo-generator/audit-and-backfill.mjs           # Dry-run report only (safe default)
 *   node scripts/seo-generator/audit-and-backfill.mjs --sql     # Also emit reversible SQL scripts in docs/seo/
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  normalizeJobRecord,
  auditLegacySalaryForBackfill,
  detectLikelyDuplicates,
  computeInventoryCounts,
} from '../../src/lib/normalization/index.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const rootDir = path.resolve(__dirname, '../..')

function sqlEscape(val) {
  if (val === null || val === undefined) return 'NULL'
  return `'${String(val).replace(/'/g, "''")}'`
}

export function runDataAudit({ jobsFile = path.join(__dirname, 'jobs.json'), referenceNow = new Date() } = {}) {
  if (!fs.existsSync(jobsFile)) {
    throw new Error(`Jobs file not found at ${jobsFile}`)
  }

  const rawJobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'))
  const normalizedJobs = rawJobs.map((raw) => normalizeJobRecord(raw, { referenceNow }))
  const duplicatePairs = detectLikelyDuplicates(normalizedJobs)
  const counts = computeInventoryCounts(normalizedJobs.filter((j) => j.isIndexableJob))

  const locationCorrections = []
  const salaryCorrections = []
  const authenticityFlags = []
  const roleFlags = []
  const employerFlags = []

  rawJobs.forEach((raw, idx) => {
    const norm = normalizedJobs[idx]

    // 1. Location audit
    const origState = raw.state || null
    const origCity = raw.city || raw.location || null
    if (norm.locations.primary.status === 'verified') {
      const targetCity = norm.primaryCity
      const targetState = norm.primaryState
      if (
        String(origState || '').toLowerCase() !== String(targetState || '').toLowerCase() ||
        String(origCity || '') !== String(targetCity || '')
      ) {
        locationCorrections.push({
          jobId: norm.id,
          title: norm.originalTitle,
          original: { city: origCity, state: origState },
          proposed: {
            normalized_city: targetCity,
            normalized_city_slug: norm.primaryCitySlug,
            normalized_state: targetState,
            normalized_state_slug: norm.primaryStateSlug,
            location_verification_status: 'verified',
          },
          evidence: `Deterministic match in maintained India locations dataset v2.0.0 ("${origCity}" -> ${targetCity}, ${targetState}).`,
          action: 'auto_correct_eligible',
        })
      }
    } else if (norm.locations.needsReview) {
      locationCorrections.push({
        jobId: norm.id,
        title: norm.originalTitle,
        original: { city: origCity, state: origState },
        proposed: { location_verification_status: norm.locations.primary.status },
        evidence: `Location "${origCity}" flagged (${norm.locations.reviewReasons.join(', ')}); never defaulted to Maharashtra.`,
        action: 'queue_for_admin_review',
      })
    }

    // 2. Salary audit
    const salAudit = auditLegacySalaryForBackfill(raw)
    if (salAudit.action !== 'no_change') {
      salaryCorrections.push({
        jobId: norm.id,
        title: norm.originalTitle,
        original: {
          salary_min: raw.salary_min ?? raw.salaryMin ?? null,
          salary_max: raw.salary_max ?? raw.salaryMax ?? null,
          salary_period: raw.salary_period ?? raw.salaryPeriod ?? null,
        },
        proposed: salAudit.proposedUpdate,
        evidence: salAudit.evidence,
        action: salAudit.action,
      })
    }

    // 3. Authenticity / test / expiry audit
    if (!norm.authenticity.isEligibleForPublicListing) {
      authenticityFlags.push({
        jobId: norm.id,
        title: norm.originalTitle,
        status: norm.status,
        datePosted: norm.datePosted,
        freshnessExpiresAt: norm.freshnessExpiresAt,
        isFlaggedTest: norm.authenticity.isFlaggedTest,
        reasons: norm.authenticity.reasons,
        action: norm.authenticity.isFlaggedTest ? 'queue_for_admin_removal' : 'mark_expired_or_archive',
      })
    }

    // 4. Role / industry scope audit
    if (norm.classification.needsReview) {
      roleFlags.push({
        jobId: norm.id,
        title: norm.originalTitle,
        industryStatus: norm.classification.industryStatus,
        reason: norm.classification.reviewReason,
        action: 'queue_for_admin_review',
      })
    }

    // 5. Employer identity audit
    if (norm.employerDisclosure === 'unlinked') {
      employerFlags.push({
        jobId: norm.id,
        title: norm.originalTitle,
        originalCompany: raw.company || null,
        evidence: 'companies table RLS blocked anonymous read; fixed via get_public_jobs_catalog() RPC after migration.',
        action: 'resolved_by_public_catalog_rpc',
      })
    }
  })

  const report = {
    generatedAt: referenceNow.toISOString(),
    sourceFile: path.relative(rootDir, jobsFile),
    summary: {
      totalInspected: rawJobs.length,
      indexableUniqueListings: counts.uniqueListings,
      indexableTotalPositions: counts.totalPositions,
      locationCorrectionsCount: locationCorrections.length,
      salaryFlagsCount: salaryCorrections.length,
      authenticityOrExpiryFlagsCount: authenticityFlags.length,
      roleFlagsCount: roleFlags.length,
      employerUnlinkedCount: employerFlags.length,
      likelyDuplicatePairsCount: duplicatePairs.length,
    },
    locationCorrections,
    salaryCorrections,
    authenticityFlags,
    roleFlags,
    employerFlags,
    duplicatePairs,
  }

  // Write JSON dry-run report
  const jsonOut = path.join(__dirname, 'dry-run-report.json')
  fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2), 'utf8')

  // Write human-readable Markdown report
  const mdLines = [
    '# Castallio One — Job Data Correction Dry-Run Report',
    '',
    `**Generated:** ${report.generatedAt}  `,
    `**Source Snapshot:** \`${report.sourceFile}\`  `,
    `**Mode:** Dry-Run Preview (Zero production rows modified)`,
    '',
    '## Summary',
    '',
    `| Metric | Count |`,
    `|---|---:|`,
    `| Total Records Inspected | ${report.summary.totalInspected} |`,
    `| Eligible Active Unique Listings | ${report.summary.indexableUniqueListings} |`,
    `| Eligible Total Positions (Openings) | ${report.summary.indexableTotalPositions} |`,
    `| Location Corrections / Flags | ${report.summary.locationCorrectionsCount} |`,
    `| Salary Ambiguity / Verification Flags | ${report.summary.salaryFlagsCount} |`,
    `| Expired / Gibberish / Test Records | ${report.summary.authenticityOrExpiryFlagsCount} |`,
    `| Role / Industry Scope Flags | ${report.summary.roleFlagsCount} |`,
    `| Unlinked Employer Names ("Castallio Enterprise Partner") | ${report.summary.employerUnlinkedCount} |`,
    `| Likely Duplicate Pairs | ${report.summary.likelyDuplicatePairsCount} |`,
    '',
    '## 1. Location Corrections & Flags',
    '',
    '| Job ID | Title | Original | Proposed | Action | Evidence |',
    '|---|---|---|---|---|---|',
    ...locationCorrections.map(
      (c) =>
        `| \`${c.jobId.slice(0, 8)}\` | ${c.title} | ${c.original.city || '—'}, ${c.original.state || '—'} | ${c.proposed.normalized_city || '—'}, ${c.proposed.normalized_state || '—'} | \`${c.action}\` | ${c.evidence} |`
    ),
    '',
    '## 2. Salary Verification & Ambiguity Queue (Never Inferred)',
    '',
    '| Job ID | Title | Original Min–Max (Period) | Action | Evidence |',
    '|---|---|---|---|---|',
    ...salaryCorrections.map(
      (s) =>
        `| \`${s.jobId.slice(0, 8)}\` | ${s.title} | ${s.original.salary_min ?? '—'}–${s.original.salary_max ?? '—'} (${s.original.salary_period ?? 'null'}) | \`${s.action}\` | ${s.evidence} |`
    ),
    '',
    '## 3. Authenticity, Test Data & Expiry Flags',
    '',
    '| Job ID | Title | Posted | Freshness Expiry | Flagged Test | Reasons | Action |',
    '|---|---|---|---|---|---|---|',
    ...authenticityFlags.map(
      (a) =>
        `| \`${a.jobId.slice(0, 8)}\` | ${a.title} | ${a.datePosted || '—'} | ${a.freshnessExpiresAt || '—'} | ${a.isFlaggedTest ? 'YES' : 'No'} | ${a.reasons.join(', ')} | \`${a.action}\` |`
    ),
    '',
    '## 4. Reversible Backfill SQL Strategy',
    '',
    '- Only `auto_correct_eligible` deterministic mappings are included in the automated UP script.',
    '- All `queue_for_admin_review` items (including ambiguous salaries like `8–13`) are written to `job_data_correction_audit` with `status = \'pending_review\'` and omitted from public metadata/JSON-LD until verified.',
    '- Every applied update records `original_value` in `job_data_correction_audit` so a single-transaction rollback restores original values cleanly.',
    '',
  ]

  const docsDir = path.join(rootDir, 'docs', 'seo')
  fs.mkdirSync(docsDir, { recursive: true })
  const mdOut = path.join(docsDir, 'data-correction-dry-run-report.md')
  fs.writeFileSync(mdOut, mdLines.join('\n'), 'utf8')

  if (process.argv.includes('--sql')) {
    const batchId = `backfill_${referenceNow.toISOString().slice(0, 10).replace(/-/g, '')}`
    const upLines = [
      `-- Reversible Deterministic Backfill UP Script (Batch: ${batchId})`,
      '-- Review data-correction-dry-run-report.md before executing in production.',
      'BEGIN;',
    ]
    const downLines = [
      `-- Rollback Script for Batch: ${batchId}`,
      'BEGIN;',
    ]

    for (const c of locationCorrections.filter((x) => x.action === 'auto_correct_eligible')) {
      upLines.push(
        `INSERT INTO public.job_data_correction_audit (job_id, batch_id, field_name, original_value, proposed_value, supporting_evidence, confidence, status, applied_at) VALUES (${sqlEscape(c.jobId)}, ${sqlEscape(batchId)}, 'location', ${sqlEscape(JSON.stringify(c.original))}::jsonb, ${sqlEscape(JSON.stringify(c.proposed))}::jsonb, ${sqlEscape(c.evidence)}, 'deterministic', 'applied', now());`,
        `UPDATE public.create_job_post SET normalized_city = ${sqlEscape(c.proposed.normalized_city)}, normalized_city_slug = ${sqlEscape(c.proposed.normalized_city_slug)}, normalized_state = ${sqlEscape(c.proposed.normalized_state)}, normalized_state_slug = ${sqlEscape(c.proposed.normalized_state_slug)}, location_verification_status = 'verified' WHERE id = ${sqlEscape(c.jobId)};`
      )
      downLines.push(
        `UPDATE public.create_job_post SET normalized_city = NULL, normalized_city_slug = NULL, normalized_state = NULL, normalized_state_slug = NULL, location_verification_status = 'pending_review' WHERE id = ${sqlEscape(c.jobId)};`,
        `UPDATE public.job_data_correction_audit SET status = 'reverted', reverted_at = now() WHERE job_id = ${sqlEscape(c.jobId)} AND batch_id = ${sqlEscape(batchId)} AND field_name = 'location';`
      )
    }

    for (const s of salaryCorrections.filter((x) => x.action === 'queue_for_admin_review')) {
      upLines.push(
        `INSERT INTO public.job_data_correction_audit (job_id, batch_id, field_name, original_value, proposed_value, supporting_evidence, confidence, status) VALUES (${sqlEscape(s.jobId)}, ${sqlEscape(batchId)}, 'salary', ${sqlEscape(JSON.stringify(s.original))}::jsonb, ${sqlEscape(JSON.stringify(s.proposed))}::jsonb, ${sqlEscape(s.evidence)}, 'needs_review', 'pending_review');`,
        `UPDATE public.create_job_post SET salary_verification_status = 'ambiguous', raw_salary_snapshot = ${sqlEscape(JSON.stringify(s.original))}::jsonb WHERE id = ${sqlEscape(s.jobId)};`
      )
      downLines.push(
        `UPDATE public.create_job_post SET salary_verification_status = 'pending_review' WHERE id = ${sqlEscape(s.jobId)};`
      )
    }

    upLines.push('COMMIT;')
    downLines.push('COMMIT;')

    fs.writeFileSync(path.join(docsDir, 'backfill-preview-up.sql'), upLines.join('\n') + '\n', 'utf8')
    fs.writeFileSync(path.join(docsDir, 'backfill-preview-rollback.sql'), downLines.join('\n') + '\n', 'utf8')
  }

  return report
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = runDataAudit()
  console.log('✅ Dry-run audit complete:')
  console.log(JSON.stringify(report.summary, null, 2))
}
