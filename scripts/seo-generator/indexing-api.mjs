#!/usr/bin/env node
/**
 * Google Indexing API Integration & Quota-Aware Queue Boundary
 * ------------------------------------------------------------
 * Strictly follows Google's Indexing API policy:
 *   - ONLY permits qualifying individual JobPosting pages (`/jobs/job/...`).
 *   - REJECTS blog posts, city/state/role/discipline directories, homepage, and hire pages.
 *   - Server-side service account JWT signing using Node built-in `crypto` (zero secret leakage to frontend).
 *   - Deduplicates requests, enforces daily quota (default 200/day), retries transient errors (429/5xx)
 *     with exponential backoff, and NEVER retries permanent failures (400/403/404).
 *   - Honest configuration status: if credentials are missing, NEVER fakes a successful submission.
 */

import crypto from 'crypto'

const INDEXING_SCOPE = 'https://www.googleapis.com/auth/indexing'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const PUBLISH_URL = 'https://indexing.googleapis.com/v3/urlNotifications:publish'

const ELIGIBLE_JOB_POSTING_URL_REGEX = /^https:\/\/(?:www\.)?castallioone\.com\/jobs\/job\/[a-z0-9-]+\/?$/i
const VALID_NOTIFICATION_TYPES = new Set(['URL_UPDATED', 'URL_DELETED'])

/**
 * Checks whether server-side Google Indexing API credentials are configured.
 */
export function getIndexingApiConfigStatus(env = process.env) {
  const clientEmail = (env.GOOGLE_INDEXING_CLIENT_EMAIL || '').trim()
  const privateKey = (env.GOOGLE_INDEXING_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim()
  const missing = []
  if (!clientEmail) missing.push('GOOGLE_INDEXING_CLIENT_EMAIL')
  if (!privateKey) missing.push('GOOGLE_INDEXING_PRIVATE_KEY')

  const dailyQuota = Number(env.GOOGLE_INDEXING_DAILY_QUOTA || 200)

  return {
    configured: missing.length === 0,
    clientEmailConfigured: Boolean(clientEmail),
    privateKeyConfigured: Boolean(privateKey),
    missingEnvVars: missing,
    dailyQuota: Number.isFinite(dailyQuota) && dailyQuota > 0 ? dailyQuota : 200,
    note:
      missing.length === 0
        ? 'Server-side credentials configured. Accepted notifications do not guarantee indexing or ranking.'
        : 'Credentials missing. Eligible notifications are recorded as skipped_unconfigured and never faked.',
  }
}

/**
 * Strictly validates that a URL is an eligible individual JobPosting URL.
 * Rejects blogs, directories, homepage, and hire pages.
 */
export function validateIndexingEligibility(url, notificationType = 'URL_UPDATED') {
  if (!VALID_NOTIFICATION_TYPES.has(notificationType)) {
    return {
      eligible: false,
      reason: `Unsupported notification type "${notificationType}". Must be URL_UPDATED or URL_DELETED.`,
    }
  }
  const cleanUrl = String(url || '').trim()
  if (!ELIGIBLE_JOB_POSTING_URL_REGEX.test(cleanUrl)) {
    return {
      eligible: false,
      reason: `URL "${cleanUrl}" is not an eligible individual JobPosting page (/jobs/job/{slug}/). Blogs and directory pages must use sitemaps, not the Indexing API.`,
    }
  }
  return { eligible: true, reason: null, canonicalUrl: cleanUrl }
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function createSignedJwt(clientEmail, privateKey) {
  const nowSec = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', typ: 'JWT' }
  const payload = {
    iss: clientEmail,
    scope: INDEXING_SCOPE,
    aud: TOKEN_URL,
    iat: nowSec,
    exp: nowSec + 3600,
  }
  const unsigned = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`
  const signer = crypto.createSign('RSA-SHA256')
  signer.update(unsigned)
  signer.end()
  const signature = signer
    .sign(privateKey, 'base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
  return `${unsigned}.${signature}`
}

async function fetchAccessToken(clientEmail, privateKey, fetchImpl = fetch) {
  const assertion = createSignedJwt(clientEmail, privateKey)
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.access_token) {
    throw new Error(`OAuth token exchange failed (${res.status}): ${body.error_description || body.error || 'unknown'}`)
  }
  return body.access_token
}

/**
 * Classifies HTTP failure into retryable vs permanent (never retry permanent failures).
 */
export function classifyIndexingHttpStatus(httpStatus) {
  if (httpStatus >= 200 && httpStatus < 300) return { status: 'accepted', retryable: false }
  if (httpStatus === 429) return { status: 'rate_limited', retryable: true }
  if (httpStatus >= 500) return { status: 'failed_retryable', retryable: true }
  return { status: 'failed_permanent', retryable: false }
}

/**
 * Sends a single validated JobPosting notification to Google's Indexing API.
 */
export async function sendIndexingNotification(
  { url, type = 'URL_UPDATED' },
  { env = process.env, fetchImpl = fetch } = {}
) {
  const eligibility = validateIndexingEligibility(url, type)
  if (!eligibility.eligible) {
    return {
      ok: false,
      status: 'rejected_ineligible',
      retryable: false,
      httpStatus: null,
      error: eligibility.reason,
      url,
      type,
    }
  }

  const config = getIndexingApiConfigStatus(env)
  if (!config.configured) {
    return {
      ok: false,
      status: 'skipped_unconfigured',
      retryable: false,
      httpStatus: null,
      error: `Missing server-side credentials: ${config.missingEnvVars.join(', ')}`,
      missingEnvVars: config.missingEnvVars,
      url: eligibility.canonicalUrl,
      type,
    }
  }

  const clientEmail = env.GOOGLE_INDEXING_CLIENT_EMAIL.trim()
  const privateKey = env.GOOGLE_INDEXING_PRIVATE_KEY.replace(/\\n/g, '\n').trim()

  try {
    const token = await fetchAccessToken(clientEmail, privateKey, fetchImpl)
    const res = await fetchImpl(PUBLISH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        url: eligibility.canonicalUrl,
        type,
      }),
    })

    const payload = await res.json().catch(() => ({}))
    const classification = classifyIndexingHttpStatus(res.status)

    return {
      ok: classification.status === 'accepted',
      status: classification.status,
      retryable: classification.retryable,
      httpStatus: res.status,
      response: payload,
      error: classification.status === 'accepted' ? null : payload?.error?.message || `HTTP ${res.status}`,
      url: eligibility.canonicalUrl,
      type,
    }
  } catch (err) {
    return {
      ok: false,
      status: 'failed_retryable',
      retryable: true,
      httpStatus: null,
      error: err instanceof Error ? err.message : String(err),
      url: eligibility.canonicalUrl,
      type,
    }
  }
}

/**
 * Quota-aware, deduplicated in-memory / batch queue processor for indexing notifications.
 */
export class IndexingNotificationQueue {
  constructor({ dailyQuota = 200, maxAttempts = 5, env = process.env, fetchImpl = fetch } = {}) {
    this.dailyQuota = dailyQuota
    this.maxAttempts = maxAttempts
    this.env = env
    this.fetchImpl = fetchImpl
    this.sentToday = 0
    this.items = new Map()
  }

  enqueue({ jobId, url, type, dedupKey }) {
    const check = validateIndexingEligibility(url, type)
    if (!check.eligible) {
      return { enqueued: false, reason: check.reason }
    }
    const key = dedupKey || `${type}:${check.canonicalUrl}`
    if (this.items.has(key)) {
      return { enqueued: false, reason: 'duplicate_dedup_key', key }
    }
    const item = {
      key,
      jobId,
      url: check.canonicalUrl,
      type,
      status: 'queued',
      attempts: 0,
      nextRetryAt: 0,
      lastError: null,
    }
    this.items.set(key, item)
    return { enqueued: true, key, item }
  }

  async processPending(nowMs = Date.now()) {
    const results = []
    for (const item of this.items.values()) {
      if (!['queued', 'rate_limited', 'failed_retryable'].includes(item.status)) continue
      if (item.nextRetryAt > nowMs) continue
      if (this.sentToday >= this.dailyQuota) {
        item.status = 'rate_limited'
        item.lastError = `Daily quota of ${this.dailyQuota} reached`
        results.push({ key: item.key, status: item.status, error: item.lastError })
        continue
      }

      item.attempts += 1
      const outcome = await sendIndexingNotification(
        { url: item.url, type: item.type },
        { env: this.env, fetchImpl: this.fetchImpl }
      )

      if (outcome.status === 'accepted') {
        this.sentToday += 1
        item.status = 'accepted'
        item.lastError = null
      } else if (outcome.status === 'skipped_unconfigured') {
        item.status = 'skipped_unconfigured'
        item.lastError = outcome.error
      } else if (!outcome.retryable || item.attempts >= this.maxAttempts) {
        item.status = 'failed_permanent'
        item.lastError = outcome.error
      } else {
        item.status = outcome.status
        item.lastError = outcome.error
        const backoffMs = Math.min(3600_000, 1000 * Math.pow(2, item.attempts))
        item.nextRetryAt = nowMs + backoffMs
      }

      results.push({ key: item.key, ...outcome, finalStatus: item.status, attempts: item.attempts })
    }
    return results
  }
}
