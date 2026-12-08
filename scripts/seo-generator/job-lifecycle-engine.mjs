#!/usr/bin/env node
/**
 * Event-Driven Job Lifecycle Engine
 * ---------------------------------
 * Handles:
 *   - job.created
 *   - job.published
 *   - job.updated (refreshes BOTH old and new locations/roles/disciplines)
 *   - job.closed
 *   - job.expired
 *   - job.deleted
 *
 * Guarantees:
 *   - Idempotent event processing via eventId / idempotencyKey deduplication
 *   - Drafts never enter active public inventory or Indexing API queue
 *   - Preserves original datePosted on updates
 *   - Removes closed/expired jobs from active counts & JobPosting markup
 *   - Queues eligible individual JobPosting URLs for Google Indexing API
 *   - Periodic reconciliation for missed events and newly expired listings
 */

import {
  SITE_BASE_URL,
  normalizeJobRecord,
} from '../../src/lib/normalization/index.mjs'
import { buildDirectoryIndexes } from './generate-seo-pages.mjs'
import { IndexingNotificationQueue } from './indexing-api.mjs'

function extractAffectedPaths(normalizedJob) {
  const paths = new Set(['/jobs/'])
  if (!normalizedJob) return paths

  paths.add(normalizedJob.canonicalJobPath)

  for (const d of normalizedJob.classification.disciplines) {
    paths.add(`/jobs/discipline/${d.slug}/`)
  }
  const roles = [
    normalizedJob.classification.primaryRole,
    ...normalizedJob.classification.secondaryRoles,
  ].filter(Boolean)

  for (const r of roles) {
    paths.add(`/jobs/role/${r.slug}/`)
  }
  for (const loc of normalizedJob.locations.verifiedCities) {
    paths.add(`/jobs/${loc.stateSlug}/`)
    paths.add(`/jobs/${loc.stateSlug}/${loc.citySlug}/`)
    for (const r of roles) {
      paths.add(`/jobs/${loc.stateSlug}/${loc.citySlug}/${r.slug}/`)
    }
  }
  return paths
}

export class JobLifecycleEngine {
  constructor({
    initialJobs = [],
    baseUrl = SITE_BASE_URL,
    referenceNow = new Date(),
    classifier,
    indexingQueue = null,
    env = process.env,
    fetchImpl = fetch,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.referenceNow = referenceNow
    this.classifier = classifier
    this.jobsById = new Map()
    this.processedEventKeys = new Set()
    this.auditLog = []
    this.indexingQueue =
      indexingQueue || new IndexingNotificationQueue({ env, fetchImpl })

    for (const raw of initialJobs) {
      if (raw?.id) this.jobsById.set(String(raw.id), { ...raw })
    }
    this.snapshot = buildDirectoryIndexes(Array.from(this.jobsById.values()), {
      referenceNow: this.referenceNow,
      classifier: this.classifier,
    })
  }

  processEvent(event) {
    const idempotencyKey =
      event.idempotencyKey || `${event.eventType}:${event.jobId}:${event.version || 'v1'}`

    if (this.processedEventKeys.has(idempotencyKey)) {
      return {
        status: 'duplicate_ignored',
        idempotencyKey,
        affectedPaths: [],
        indexingAction: null,
      }
    }

    const jobId = String(event.jobId || event.job?.id || '')
    if (!jobId) {
      return { status: 'invalid_event', error: 'Missing jobId' }
    }

    const oldRaw = this.jobsById.get(jobId) || null
    const oldNorm = oldRaw
      ? normalizeJobRecord(oldRaw, { referenceNow: this.referenceNow, classifier: this.classifier })
      : null

    let newRaw = null
    let newNorm = null

    if (event.eventType === 'job.deleted') {
      this.jobsById.delete(jobId)
    } else if (event.eventType === 'job.closed' || event.eventType === 'job.expired') {
      const nextStatus = event.eventType === 'job.closed' ? 'closed' : 'expired'
      if (oldRaw || event.job) {
        newRaw = {
          ...(oldRaw || {}),
          ...(event.job || {}),
          id: jobId,
          status: nextStatus,
          // Preserve original created_at (datePosted)
          created_at: oldRaw?.created_at || event.job?.created_at || oldRaw?.datePosted,
        }
        this.jobsById.set(jobId, newRaw)
      }
    } else {
      // job.created, job.published, job.updated
      const merged = {
        ...(oldRaw || {}),
        ...(event.job || {}),
        id: jobId,
      }
      // Preserve original datePosted unless explicitly flagged as correcting an error
      if (oldRaw?.created_at && !event.allowDatePostedCorrection) {
        merged.created_at = oldRaw.created_at
      }
      if (event.eventType === 'job.published') {
        merged.status = 'active'
      }
      newRaw = merged
      this.jobsById.set(jobId, newRaw)
    }

    if (newRaw) {
      newNorm = normalizeJobRecord(newRaw, {
        referenceNow: this.referenceNow,
        classifier: this.classifier,
      })
    }

    // Recalculate all directory indexes
    this.snapshot = buildDirectoryIndexes(Array.from(this.jobsById.values()), {
      referenceNow: this.referenceNow,
      classifier: this.classifier,
    })

    // Compute union of old + new affected paths (so moving Pune -> Mumbai refreshes BOTH!)
    const affected = new Set([
      ...extractAffectedPaths(oldNorm),
      ...extractAffectedPaths(newNorm),
    ])

    // Queue eligible individual JobPosting indexing notifications ONLY
    let indexingAction = null
    if (event.eventType === 'job.deleted' || event.eventType === 'job.closed' || event.eventType === 'job.expired') {
      const targetJob = oldNorm || newNorm
      if (targetJob && !targetJob.authenticity.isDraft) {
        const targetUrl = `${this.baseUrl}${targetJob.canonicalJobPath}`
        indexingAction = this.indexingQueue.enqueue({
          jobId,
          url: targetUrl,
          type: 'URL_DELETED',
          dedupKey: `URL_DELETED:${idempotencyKey}`,
        })
      }
    } else if (newNorm && newNorm.isIndexableJob) {
      // If canonical URL changed (e.g., city move from Pune -> Mumbai), notify removal of old URL too
      if (oldNorm && oldNorm.isIndexableJob && oldNorm.canonicalJobPath !== newNorm.canonicalJobPath) {
        this.indexingQueue.enqueue({
          jobId,
          url: `${this.baseUrl}${oldNorm.canonicalJobPath}`,
          type: 'URL_DELETED',
          dedupKey: `URL_DELETED:moved:${idempotencyKey}`,
        })
      }
      indexingAction = this.indexingQueue.enqueue({
        jobId,
        url: `${this.baseUrl}${newNorm.canonicalJobPath}`,
        type: 'URL_UPDATED',
        dedupKey: `URL_UPDATED:${idempotencyKey}`,
      })
    }

    this.processedEventKeys.add(idempotencyKey)

    const record = {
      status: 'processed',
      eventType: event.eventType,
      jobId,
      idempotencyKey,
      affectedPaths: Array.from(affected),
      indexingAction,
      activeUniqueListings: this.snapshot.overallCounts.uniqueListings,
      timestamp: new Date().toISOString(),
    }
    this.auditLog.push(record)
    return record
  }

  /**
   * Periodic reconciliation: finds active jobs whose deadline or freshness window has passed
   * and emits idempotent `job.expired` events.
   */
  reconcileExpired(now = new Date()) {
    this.referenceNow = now
    const expiredIds = []
    for (const raw of this.jobsById.values()) {
      if (String(raw.status || 'active').toLowerCase() !== 'active') continue
      const norm = normalizeJobRecord(raw, { referenceNow: now, classifier: this.classifier })
      if (norm.authenticity.isExpired) {
        expiredIds.push(raw.id)
        this.processEvent({
          eventType: 'job.expired',
          jobId: raw.id,
          idempotencyKey: `reconcile:expired:${raw.id}:${now.toISOString().slice(0, 10)}`,
        })
      }
    }
    return { expiredCount: expiredIds.length, expiredIds }
  }
}
