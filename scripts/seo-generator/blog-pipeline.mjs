#!/usr/bin/env node
/**
 * Castallio One — Integrated Blog Automation & Validation Pipeline
 * ----------------------------------------------------------------
 * Integrates directly with the EXISTING `blogs` table/export (never a second blog system).
 *
 * Supported states:
 *   idea -> researched -> draft -> validated -> scheduled -> published
 *                                            \-> needs_review
 *
 * Initial Release Gate:
 *   - Autopublishing is DISABLED by default (`autopublishEnabled = false`) until
 *     3 pilot drafts are rendered, validated, reviewed, and explicitly enabled by an admin.
 *   - Combines deterministic checks, source/claim evidence validation, keyword-overlap
 *     deduplication, PII/placeholder/script filtering, and sensitive-topic flagging.
 *   - Idempotent publishing prevents duplicate articles on retries.
 *   - NEVER submits blogs to Google's Indexing API.
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { renderPostHtml } from './generate-blog-pages.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const rootDir = path.resolve(__dirname, '../..')

const PLACEHOLDER_PATTERNS = [
  /\bTBD\b/,
  /\bTODO\b/,
  /\[INSERT[^\]]*\]/i,
  /\bLorem ipsum\b/i,
  /PASTE_[A-Z_]+/,
  /\{\{[^}]+\}\}/,
]

const UNSUPPORTED_VACANCY_CLAIM_PATTERNS = [
  /\b\d{2,5}\+?\s+(?:open|active|live)\s+(?:jobs|vacancies|openings)\s+(?:today|right now|currently)\b/i,
  /\bguaranteed\s+(?:placement|interview|job|hiring|ranking|indexing)\b/i,
  /\b100%\s+placement\b/i,
]

const SENSITIVE_REVIEW_PATTERNS = [
  { code: 'salary_benchmark_claim', re: /\baverage\s+salary\s+(?:is|ranges)\s+₹/i },
  { code: 'legal_employment_advice', re: /\b(?:legal\s+advice|labour\s+law\s+ruling|court\s+precedent)\b/i },
  { code: 'employer_comparison_claim', re: /\b(?:worst\s+employer|best\s+company\s+to\s+work\s+for\s+in\s+india)\b/i },
  { code: 'unverified_firsthand_claim', re: /\b(?:when\s+i\s+interviewed\s+at|in\s+my\s+personal\s+experience\s+at)\b/i },
]

const EMAIL_PII_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/
const PHONE_PII_REGEX = /\+91[\s-]?\d{10}\b/
const UNSAFE_HTML_REGEX = /<script\b|javascript:|onerror\s*=|onload\s*=/i

function tokenizeKeyword(str) {
  return new Set(
    String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'how', 'india', 'jobs'].includes(w))
  )
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  return inter / (a.size + b.size - inter)
}

/**
 * Deterministic + claim/source validation gate for any article draft.
 */
export function validateArticleDraft(draft, existingPosts = []) {
  const errors = []
  const reviewFlags = []

  const title = String(draft.title || '').trim()
  const slug = String(draft.slug || '').trim()
  const content = String(draft.content || '').trim()
  const metaDesc = String(draft.meta_description || '').trim()
  const primaryKw = String(draft.primary_keyword || '').trim()

  // 1. Structural & metadata checks
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    errors.push('invalid_or_missing_slug')
  }
  if (!title || title.length < 15) {
    errors.push('title_too_short_or_missing')
  }
  if (!metaDesc || metaDesc.length < 60 || metaDesc.length > 170) {
    errors.push('meta_description_out_of_range')
  }
  if (!content || content.length < 600) {
    errors.push('insufficient_substantive_content')
  }
  if (!draft.author_name || !String(draft.author_name).trim()) {
    errors.push('missing_author_attribution')
  }

  // 2. Source research & claim-evidence verification
  const sources = Array.isArray(draft.sources) ? draft.sources : []
  const claims = Array.isArray(draft.claim_evidence) ? draft.claim_evidence : []
  if (sources.length === 0 || !draft.research_date) {
    errors.push('incomplete_source_research')
  }
  if (claims.length === 0) {
    errors.push('missing_claim_source_evidence')
  } else {
    const unresolved = claims.filter(
      (c) => !c.source_url || !c.claim || c.verification_status === 'unresolved'
    )
    if (unresolved.length > 0) {
      errors.push('unresolved_factual_claims')
    }
  }

  // 3. Placeholders, unsafe HTML/script, PII, unsupported vacancy claims
  const combined = `${title}\n${metaDesc}\n${draft.excerpt || ''}\n${content}`
  if (PLACEHOLDER_PATTERNS.some((re) => re.test(combined))) {
    errors.push('contains_placeholder_text')
  }
  if (UNSAFE_HTML_REGEX.test(combined)) {
    errors.push('unsafe_script_or_injection_detected')
  }
  if (EMAIL_PII_REGEX.test(combined) || PHONE_PII_REGEX.test(combined)) {
    errors.push('contains_private_contact_pii')
  }
  if (UNSUPPORTED_VACANCY_CLAIM_PATTERNS.some((re) => re.test(combined))) {
    errors.push('unsupported_vacancy_or_guarantee_claim')
  }

  // 4. Internal link validation (block broken /jobs/india/ paths)
  const internalLinks = Array.isArray(draft.internal_links) ? draft.internal_links : []
  if (internalLinks.some((l) => String(l.url || '').startsWith('/jobs/india/'))) {
    errors.push('broken_legacy_internal_job_link')
  }
  if (content.includes('/jobs/india/')) {
    errors.push('broken_legacy_internal_link_in_body')
  }

  // 5. Duplicate slug & keyword-cluster overlap detection
  const draftTokens = tokenizeKeyword(`${primaryKw} ${title}`)
  for (const existing of existingPosts) {
    if (!existing) continue
    if (existing.slug === slug && existing.id !== draft.id) {
      errors.push(`duplicate_slug_conflict:${existing.slug}`)
      continue
    }
    const existingTokens = tokenizeKeyword(`${existing.primary_keyword || ''} ${existing.title || ''}`)
    const overlap = jaccard(draftTokens, existingTokens)
    if (overlap >= 0.72) {
      errors.push(`overlapping_keyword_cluster_with:${existing.slug}`)
    }
  }

  // 6. Sensitive-topic human review flags
  for (const pat of SENSITIVE_REVIEW_PATTERNS) {
    if (pat.re.test(combined)) {
      reviewFlags.push(pat.code)
    }
  }

  const passed = errors.length === 0 && reviewFlags.length === 0
  const nextState =
    errors.length > 0 || reviewFlags.length > 0 ? 'needs_review' : 'validated'

  return {
    passed,
    nextState,
    errors,
    reviewFlags,
    checkedAt: new Date().toISOString(),
  }
}

/**
 * Stateful, idempotent blog publishing orchestrator with release gate, rate limits,
 * budget cap, emergency pause, and version rollback.
 */
export class BlogPublishingPipeline {
  constructor({
    existingPosts = [],
    config = {},
  } = {}) {
    this.publishedPosts = new Map(existingPosts.map((p) => [p.slug, { ...p }]))
    this.versionHistory = new Map()
    this.publishedIdempotencyKeys = new Set()
    this.auditLog = []
    this.config = {
      autopublishEnabled: false, // INITIAL RELEASE GATE: OFF BY DEFAULT
      pilotArticlesReviewed: false,
      emergencyPause: false,
      monthlyBudgetUsd: 50,
      monthlySpendUsd: 0,
      maxPublicationsPerWeek: 3,
      publishedThisWeek: 0,
      ...config,
    }
  }

  updateConfig(patch) {
    this.config = { ...this.config, ...patch }
    this.auditLog.push({ action: 'config_updated', patch, at: new Date().toISOString() })
  }

  attemptPublish(draft, { mode = 'auto', idempotencyKey = null, approvedByAdmin = false } = {}) {
    const idemKey = idempotencyKey || `publish:${draft.slug}:${draft.version || 1}`
    if (this.publishedIdempotencyKeys.has(idemKey)) {
      return {
        published: false,
        status: 'duplicate_retry_ignored',
        slug: draft.slug,
        idempotencyKey: idemKey,
      }
    }

    if (this.config.emergencyPause) {
      return {
        published: false,
        status: 'paused_by_emergency_switch',
        slug: draft.slug,
      }
    }

    // Validate before ANY publication
    const validation = validateArticleDraft(draft, Array.from(this.publishedPosts.values()))
    if (!validation.passed) {
      const result = {
        published: false,
        status: 'needs_review',
        slug: draft.slug,
        errors: validation.errors,
        reviewFlags: validation.reviewFlags,
      }
      this.auditLog.push({ action: 'publish_blocked_validation', ...result, at: new Date().toISOString() })
      return result
    }

    // Enforce Initial Release Gate & Autopublishing Controls
    if (mode === 'auto') {
      if (!this.config.autopublishEnabled || !this.config.pilotArticlesReviewed) {
        return {
          published: false,
          status: 'blocked_release_gate_disabled',
          slug: draft.slug,
          reason:
            'Autopublishing is disabled until 3 pilot drafts are reviewed and an administrator explicitly enables autopublishing.',
        }
      }
      if (this.config.publishedThisWeek >= this.config.maxPublicationsPerWeek) {
        return {
          published: false,
          status: 'rate_limited_weekly_cap',
          slug: draft.slug,
        }
      }
      if (this.config.monthlySpendUsd >= this.config.monthlyBudgetUsd) {
        return {
          published: false,
          status: 'blocked_monthly_budget_reached',
          slug: draft.slug,
        }
      }
    } else if (mode === 'manual' && !approvedByAdmin) {
      return {
        published: false,
        status: 'requires_admin_approval',
        slug: draft.slug,
      }
    }

    // Snapshot previous version for rollback if updating an existing post
    const previous = this.publishedPosts.get(draft.slug)
    if (previous) {
      const history = this.versionHistory.get(draft.slug) || []
      history.push({ ...previous, archivedAt: new Date().toISOString() })
      this.versionHistory.set(draft.slug, history)
    }

    const nowIso = new Date().toISOString()
    const publishedRecord = {
      id: draft.id || `blog-${draft.slug}`,
      slug: draft.slug,
      title: draft.title,
      seo_title: draft.seo_title || `${draft.title} | Castallio One`,
      meta_description: draft.meta_description,
      primary_keyword: draft.primary_keyword,
      secondary_keywords: draft.keyword_cluster || [],
      category: draft.category || 'AEC Careers',
      tags: draft.tags || [],
      excerpt: draft.excerpt,
      content: draft.content,
      featured_image_url: draft.featured_image_url || null,
      featured_image_alt: draft.featured_image_alt || draft.title,
      canonical_url: `https://www.castallioone.com/blog/${draft.slug}`,
      robots: 'index, follow',
      faq: draft.faq || [],
      internal_links: draft.internal_links || [],
      external_links: draft.external_links || [],
      author_name: draft.author_name || 'Castallio One Editorial Team',
      word_count: draft.content.split(/\s+/).filter(Boolean).length,
      reading_time_minutes: draft.reading_time_minutes || 6,
      published_at: previous?.published_at || nowIso,
      updated_at: nowIso,
      is_published: true,
    }

    this.publishedPosts.set(draft.slug, publishedRecord)
    this.publishedIdempotencyKeys.add(idemKey)
    this.config.publishedThisWeek += 1

    const outcome = {
      published: true,
      status: 'published',
      slug: draft.slug,
      idempotencyKey: idemKey,
      indexingApiCalled: false, // STRICT: blogs NEVER submitted via Google Indexing API
      record: publishedRecord,
    }
    this.auditLog.push({ action: 'article_published', slug: draft.slug, mode, at: nowIso })
    return outcome
  }

  rollback(slug) {
    const history = this.versionHistory.get(slug)
    if (!history || history.length === 0) {
      // If first-time publication, unpublish safely
      if (this.publishedPosts.has(slug)) {
        const removed = this.publishedPosts.get(slug)
        this.publishedPosts.delete(slug)
        this.auditLog.push({ action: 'article_unpublished_rollback', slug, at: new Date().toISOString() })
        return { rolledBack: true, action: 'unpublished', previous: removed }
      }
      return { rolledBack: false, reason: 'no_version_to_rollback' }
    }
    const prev = history.pop()
    this.publishedPosts.set(slug, prev)
    this.auditLog.push({ action: 'article_version_restored', slug, at: new Date().toISOString() })
    return { rolledBack: true, action: 'restored_previous_version', record: prev }
  }
}

/**
 * Validates and renders the 3 pilot articles into `docs/seo/pilots/` for admin review
 * WITHOUT publishing them to production.
 */
export function renderPilotPreviews() {
  const pilotsPath = path.join(__dirname, 'pilot-articles.json')
  const blogsPath = path.join(__dirname, 'blogs.json')
  const pilots = JSON.parse(fs.readFileSync(pilotsPath, 'utf8'))
  const existingBlogs = fs.existsSync(blogsPath) ? JSON.parse(fs.readFileSync(blogsPath, 'utf8')) : []

  const previewDir = path.join(rootDir, 'docs', 'seo', 'pilots')
  fs.mkdirSync(previewDir, { recursive: true })

  const summaryRows = []

  for (const pilot of pilots) {
    const validation = validateArticleDraft(pilot, existingBlogs)
    const previewHtml = renderPostHtml(
      {
        ...pilot,
        published_at: pilot.research_date + 'T09:00:00Z',
        updated_at: pilot.research_date + 'T09:00:00Z',
        word_count: pilot.content.split(/\s+/).filter(Boolean).length,
      },
      existingBlogs
    )

    const htmlFile = path.join(previewDir, `${pilot.slug}.preview.html`)
    fs.writeFileSync(htmlFile, previewHtml, 'utf8')

    summaryRows.push({
      slug: pilot.slug,
      discipline: pilot.discipline_slug,
      title: pilot.title,
      validationPassed: validation.passed,
      state: validation.nextState,
      errors: validation.errors,
      reviewFlags: validation.reviewFlags,
      sourcesCount: pilot.sources.length,
      claimsCount: pilot.claim_evidence.length,
      previewFile: `docs/seo/pilots/${pilot.slug}.preview.html`,
    })
  }

  const reportMd = [
    '# Castallio One — Three Pilot Articles Preview & Validation Report',
    '',
    '**Release Gate Status:** `AUTOPUBLISH_DISABLED` (Pilot articles are rendered as local HTML previews for administrator factual & quality review. Zero pilot articles have been published to production.)',
    '',
    '| # | Discipline | Title | Validation | Sources | Verified Claims | Preview File |',
    '|---|---|---|---|---:|---:|---|',
    ...summaryRows.map(
      (r, i) =>
        `| ${i + 1} | \`${r.discipline}\` | ${r.title} | ${r.validationPassed ? 'PASSED (`validated`)' : `FLAGGED (${r.errors.join(', ')})`} | ${r.sourcesCount} | ${r.claimsCount} | \`${r.previewFile}\` |`
    ),
    '',
    '## Claim & Source Verification Records',
    '',
    ...pilots.flatMap((p) => [
      `### ${p.title}`,
      `- **Slug:** \`/blog/${p.slug}\``,
      `- **Primary Keyword:** \`${p.primary_keyword}\``,
      `- **Intent:** \`${p.intent}\``,
      `- **Research Date:** ${p.research_date}`,
      `- **Sources:**`,
      ...p.sources.map((s) => `  - [${s.label}](${s.url}) (accessed ${s.accessed_date})`),
      `- **Claim Evidence:**`,
      ...p.claim_evidence.map((c) => `  - "${c.claim}" — Source: ${c.source_url} (\`${c.verification_status}\`)`),
      '',
    ]),
  ].join('\n')

  fs.writeFileSync(path.join(previewDir, 'pilot-validation-summary.md'), reportMd, 'utf8')
  return summaryRows
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--preview-pilots')) {
    const summary = renderPilotPreviews()
    console.log('✅ Rendered and validated 3 pilot article previews (autopublish remains OFF):')
    console.log(JSON.stringify(summary, null, 2))
  } else {
    console.log('Usage: node scripts/seo-generator/blog-pipeline.mjs --preview-pilots')
  }
}
