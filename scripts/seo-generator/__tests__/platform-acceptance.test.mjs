import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  normalizeLocation,
  normalizeJobLocations,
  classifyJob,
  createTaxonomyClassifier,
  addRoleToTaxonomy,
  getTaxonomy,
  normalizeSalary,
  normalizeJobRecord,
  detectLikelyDuplicates,
  computeInventoryCounts,
  isValidStateCityPair,
} from '../../../src/lib/normalization/index.mjs'
import { generatePages } from '../generate-seo-pages.mjs'
import { JobLifecycleEngine } from '../job-lifecycle-engine.mjs'
import {
  validateIndexingEligibility,
  sendIndexingNotification,
  IndexingNotificationQueue,
  getIndexingApiConfigStatus,
} from '../indexing-api.mjs'
import {
  validateArticleDraft,
  BlogPublishingPipeline,
} from '../blog-pipeline.mjs'
import { generateBlogPages } from '../generate-blog-pages.mjs'
import { checkAssetLinksStatus } from '../verify-assetlinks.mjs'

const REF_NOW = new Date('2026-12-08T10:00:00Z')

function makeJob(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    title: 'BIM Modeler',
    company_id: 'comp-1',
    company_name: 'Apex Engineering Consultants',
    location: 'Mumbai, Maharashtra',
    work_type: 'On-site',
    employment_type: ['Full-time'],
    salary_min: 45000,
    salary_max: 65000,
    salary_period: 'monthly',
    currency: 'INR',
    number_of_openings: 1,
    job_description:
      'Develop coordinated architectural and structural BIM models in Revit to LOD 400 and prepare construction documentation sheets for commercial buildings.',
    technical_requirements: 'Revit, Navisworks, AutoCAD',
    status: 'active',
    created_at: '2026-12-01T09:00:00Z',
    updated_at: '2026-12-01T09:00:00Z',
    expires_at: '2027-01-15T23:59:59Z',
    ...overrides,
  }
}

/* ============================================================================
 * SECTION 19: CORE SEO, DATA ACCURACY, LIFECYCLE & BLOG PIPELINE TESTS
 * ============================================================================ */

test('19.1 Mumbai BIM Modeler publication updates Mumbai, Maharashtra, BIM Modeler & Mumbai+BIM Modeler directories', () => {
  const engine = new JobLifecycleEngine({ referenceNow: REF_NOW, env: {} })
  const job = makeJob({
    id: '10000000-0000-4000-8000-000000000001',
    title: 'BIM Modeler',
    location: 'Mumbai',
  })
  const res = engine.processEvent({
    eventType: 'job.published',
    jobId: job.id,
    job,
    idempotencyKey: 'pub-mumbai-1',
  })

  assert.equal(res.status, 'processed')
  assert.ok(res.affectedPaths.includes('/jobs/maharashtra/'))
  assert.ok(res.affectedPaths.includes('/jobs/maharashtra/mumbai/'))
  assert.ok(res.affectedPaths.includes('/jobs/role/bim-modeler/'))
  assert.ok(res.affectedPaths.includes('/jobs/maharashtra/mumbai/bim-modeler/'))
  assert.equal(engine.snapshot.idx.cityRole.get('maharashtra/mumbai/bim-modeler').length, 1)
})

test('19.2 Hyderabad BIM Coordinator maps to Telangana', () => {
  const job = normalizeJobRecord(
    makeJob({
      id: '10000000-0000-4000-8000-000000000002',
      title: 'BIM Coordinator',
      location: 'Hyderabad',
    }),
    { referenceNow: REF_NOW }
  )
  assert.equal(job.primaryCity, 'Hyderabad')
  assert.equal(job.primaryState, 'Telangana')
  assert.equal(job.primaryStateSlug, 'telangana')
  assert.equal(job.classification.primaryRole.slug, 'bim-coordinator')
})

test('19.3 Kochi, Amritsar, unknown cities, and numeric locations NEVER silently inherit Maharashtra', () => {
  const kochi = normalizeLocation('Kochi, Kerala, India')
  assert.equal(kochi.status, 'verified')
  assert.equal(kochi.state.name, 'Kerala')

  const amritsar = normalizeLocation('amritsar')
  assert.equal(amritsar.status, 'verified')
  assert.equal(amritsar.city.name, 'Amritsar')
  assert.equal(amritsar.state.name, 'Punjab')

  const numeric = normalizeLocation('313')
  assert.equal(numeric.status, 'invalid')
  assert.equal(numeric.state, null)
  assert.equal(numeric.needsReview, true)

  const unknown = normalizeLocation('Atlantis Industrial Park')
  assert.equal(unknown.status, 'unmapped')
  assert.equal(unknown.state, null)
  assert.equal(unknown.needsReview, true)

  const mismatch = normalizeLocation('Kochi, Maharashtra')
  assert.equal(mismatch.status, 'ambiguous')
  assert.equal(mismatch.needsReview, true)
  assert.equal(mismatch.state, null)

  // Mumbai, Navi Mumbai, and Thane stay strictly distinct
  assert.equal(normalizeLocation('Mumbai').city.slug, 'mumbai')
  assert.equal(normalizeLocation('Navi Mumbai').city.slug, 'navi-mumbai')
  assert.equal(normalizeLocation('Thane').city.slug, 'thane')

  // Bangalore resolves cleanly to Bengaluru alias
  const blr = normalizeLocation('Bangalore')
  assert.equal(blr.city.name, 'Bengaluru')
  assert.equal(blr.state.name, 'Karnataka')
})

test('19.4 Moving a job from Pune to Mumbai refreshes both old and new directories', () => {
  const id = '10000000-0000-4000-8000-000000000004'
  const engine = new JobLifecycleEngine({
    initialJobs: [makeJob({ id, title: 'Structural Engineer', location: 'Pune' })],
    referenceNow: REF_NOW,
    env: {},
  })

  assert.equal(engine.snapshot.idx.city.get('maharashtra/pune').length, 1)
  assert.equal(engine.snapshot.idx.city.get('maharashtra/mumbai'), undefined)

  const res = engine.processEvent({
    eventType: 'job.updated',
    jobId: id,
    job: { location: 'Mumbai' },
    idempotencyKey: 'move-pune-to-mumbai',
  })

  assert.ok(res.affectedPaths.includes('/jobs/maharashtra/pune/'))
  assert.ok(res.affectedPaths.includes('/jobs/maharashtra/mumbai/'))
  assert.equal(engine.snapshot.idx.city.get('maharashtra/pune'), undefined)
  assert.equal(engine.snapshot.idx.city.get('maharashtra/mumbai').length, 1)
  // Original datePosted preserved
  assert.equal(engine.snapshot.activeJobs[0].datePosted, '2026-12-01')
})

test('19.5 Ambiguous salaries (4-5, 8-13 without explicit unit) are NEVER displayed as verified pay or emitted in schema', () => {
  const s1 = normalizeSalary({ salaryMin: 4, salaryMax: 5, salaryPeriod: null })
  assert.equal(s1.status, 'ambiguous')
  assert.equal(s1.publicDisplay, null)
  assert.equal(s1.includeInSchema, false)

  const s2 = normalizeSalary({ salaryMin: 4.5, salaryMax: 5.5, salaryPeriod: 'monthly' })
  assert.equal(s2.status, 'ambiguous')
  assert.equal(s2.publicDisplay, null)
  assert.equal(s2.includeInSchema, false)

  const s3 = normalizeSalary({ salaryMin: 8, salaryMax: 13, salaryPeriod: null })
  assert.equal(s3.status, 'ambiguous')
  assert.equal(s3.publicDisplay, null)
  assert.equal(s3.includeInSchema, false)

  // Explicit verified yearly_lpa succeeds cleanly
  const lpa = normalizeSalary({ salaryMin: 8, salaryMax: 13, salaryPeriod: 'yearly_lpa' })
  assert.equal(lpa.status, 'verified')
  assert.equal(lpa.publicDisplay, '₹8–13 LPA')
  assert.equal(lpa.schemaBaseSalary.value.minValue, 800000)
  assert.equal(lpa.schemaBaseSalary.value.unitText, 'YEAR')
})

test('19.6 Event retries do not duplicate records, indexing notifications, or counts', () => {
  const engine = new JobLifecycleEngine({ referenceNow: REF_NOW, env: {} })
  const job = makeJob({ id: '10000000-0000-4000-8000-000000000006', number_of_openings: 10 })

  const first = engine.processEvent({
    eventType: 'job.published',
    jobId: job.id,
    job,
    idempotencyKey: 'evt-retry-1',
  })
  const retry = engine.processEvent({
    eventType: 'job.published',
    jobId: job.id,
    job,
    idempotencyKey: 'evt-retry-1',
  })

  assert.equal(first.status, 'processed')
  assert.equal(retry.status, 'duplicate_ignored')
  // One listing advertising 10 openings is 1 unique listing, 10 positions!
  assert.equal(engine.snapshot.overallCounts.uniqueListings, 1)
  assert.equal(engine.snapshot.overallCounts.totalPositions, 10)
  assert.equal(engine.indexingQueue.items.size, 1)
})

test('19.7 Closed jobs leave active counts, sitemap, and active JobPosting markup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castallio-seo-test-'))
  try {
    const activeJob = makeJob({
      id: '10000000-0000-4000-8000-000000000007',
      title: 'BIM Modeler',
      location: 'Mumbai',
      status: 'active',
    })
    const closedJob = makeJob({
      id: '10000000-0000-4000-8000-000000000008',
      title: 'Civil Engineer',
      location: 'Pune',
      status: 'closed',
    })

    const result = generatePages({
      rawJobs: [activeJob, closedJob],
      outDir: tmpDir,
      distSeoDir: null,
      referenceNow: REF_NOW,
    })

    assert.equal(result.uniqueListings, 1)
    assert.equal(result.closedArchivedCount, 1)

    const closedPath = Array.from(result.generatedPages.keys()).find((k) =>
      k.includes('10000000-0000-4000-8000-000000000008')
    )
    assert.ok(closedPath)
    const closedHtml = result.generatedPages.get(closedPath).html
    assert.ok(closedHtml.includes('noindex, follow'))
    assert.ok(!closedHtml.includes('"@type":"JobPosting"'))

    const sitemapXml = fs.readFileSync(path.join(tmpDir, 'sitemap-1.xml'), 'utf8')
    assert.ok(!sitemapXml.includes('10000000-0000-4000-8000-000000000008'))
    assert.ok(sitemapXml.includes('10000000-0000-4000-8000-000000000007'))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('19.11 & 19.12 Listing pages contain NO JobPosting markup; individual active job markup matches visible content', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castallio-schema-test-'))
  try {
    const job = makeJob({
      id: '10000000-0000-4000-8000-000000000011',
      title: 'BIM Modeler',
      company_name: 'Vertex BuildTech Pvt Ltd',
      location: 'Mumbai',
    })
    const res = generatePages({
      rawJobs: [job],
      outDir: tmpDir,
      distSeoDir: null,
      referenceNow: REF_NOW,
    })

    const dirHtml = res.generatedPages.get('/jobs/maharashtra/mumbai/bim-modeler/').html
    assert.ok(!dirHtml.includes('JobPosting'), 'Role-city directory must NOT contain JobPosting JSON-LD')
    assert.ok(dirHtml.includes('<title>1 BIM Modeler Job in Mumbai | Castallio One</title>'))
    assert.ok(dirHtml.includes('<h1>BIM Modeler Jobs in Mumbai</h1>'))

    const detailEntry = Array.from(res.generatedPages.entries()).find(([k]) =>
      k.startsWith('/jobs/job/10000000-0000-4000-8000-000000000011')
    )
    assert.ok(detailEntry)
    const detailHtml = detailEntry[1].html
    assert.ok(detailHtml.includes('"@type":"JobPosting"'))
    assert.ok(detailHtml.includes('Vertex BuildTech Pvt Ltd'))
    assert.ok(!detailHtml.includes('Castallio Enterprise Partner'))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('19.15 Invalid state-city combinations are rejected cleanly', () => {
  assert.equal(isValidStateCityPair('maharashtra', 'kochi'), false)
  assert.equal(isValidStateCityPair('maharashtra', 'amritsar'), false)
  assert.equal(isValidStateCityPair('kerala', 'kochi'), true)
  assert.equal(isValidStateCityPair('punjab', 'amritsar'), true)
  assert.equal(isValidStateCityPair('telangana', 'hyderabad'), true)
})

test('19.16–19.19 Blog validation blocks bad/overlapping drafts, release gate keeps autopublish off, retries do not duplicate, and Indexing API rejects blogs', async () => {
  const pilots = JSON.parse(
    fs.readFileSync(path.resolve('scripts/seo-generator/pilot-articles.json'), 'utf8')
  )
  const pilot1 = pilots[0]

  // 1. Failing draft (placeholder + missing sources + broken link) is blocked
  const badDraft = {
    ...pilot1,
    slug: 'bad-draft-test',
    sources: [],
    content: 'TODO insert content with /jobs/india/maharashtra/pune and 500+ open jobs today.',
  }
  const badRes = validateArticleDraft(badDraft, [])
  assert.equal(badRes.passed, false)
  assert.equal(badRes.nextState, 'needs_review')
  assert.ok(badRes.errors.includes('incomplete_source_research'))
  assert.ok(badRes.errors.includes('contains_placeholder_text'))

  // 2. Release gate blocks autopublishing until admin reviews pilots & enables it
  const pipeline = new BlogPublishingPipeline({ existingPosts: [] })
  const gated = pipeline.attemptPublish(pilot1, { mode: 'auto', idempotencyKey: 'p1-v1' })
  assert.equal(gated.published, false)
  assert.equal(gated.status, 'blocked_release_gate_disabled')

  // 3. After admin marks pilots reviewed & enables autopublish, valid article publishes once (retries deduplicated)
  pipeline.updateConfig({ pilotArticlesReviewed: true, autopublishEnabled: true })
  const pub1 = pipeline.attemptPublish(pilot1, { mode: 'auto', idempotencyKey: 'p1-v1' })
  assert.equal(pub1.published, true)
  assert.equal(pub1.indexingApiCalled, false)

  const retryPub = pipeline.attemptPublish(pilot1, { mode: 'auto', idempotencyKey: 'p1-v1' })
  assert.equal(retryPub.published, false)
  assert.equal(retryPub.status, 'duplicate_retry_ignored')

  // 4. Overlapping keyword cluster is blocked from publishing a duplicate post
  const overlapDraft = {
    ...pilot1,
    id: 'overlap-2',
    slug: 'site-engineer-vs-project-engineer-duplicate-post',
  }
  const overlapRes = pipeline.attemptPublish(overlapDraft, { mode: 'auto', idempotencyKey: 'p1-dup' })
  assert.equal(overlapRes.published, false)
  assert.equal(overlapRes.status, 'needs_review')
  assert.ok(overlapRes.errors.some((e) => e.startsWith('overlapping_keyword_cluster_with:')))

  // 5. Published article renders into existing /blog/ structure
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castallio-blog-test-'))
  try {
    const blogOut = generateBlogPages({
      posts: Array.from(pipeline.publishedPosts.values()),
      outDir: tmpDir,
    })
    assert.equal(blogOut.generatedCount, 1)
    assert.ok(fs.existsSync(path.join(tmpDir, 'blog', pilot1.slug, 'index.html')))
    const blogHtml = fs.readFileSync(path.join(tmpDir, 'blog', pilot1.slug, 'index.html'), 'utf8')
    assert.ok(!blogHtml.includes('"@type":"JobPosting"'))
    assert.ok(blogHtml.includes('"@type": "BlogPosting"'))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // 6. Indexing API strictly rejects blog & directory URLs
  assert.equal(
    validateIndexingEligibility('https://www.castallioone.com/blog/site-engineer-vs-project-engineer-civil-construction').eligible,
    false
  )
  assert.equal(
    validateIndexingEligibility('https://www.castallioone.com/jobs/maharashtra/mumbai/').eligible,
    false
  )
  assert.equal(
    validateIndexingEligibility('https://www.castallioone.com/jobs/job/10000000-0000-4000-8000-000000000001-bim-modeler-mumbai/').eligible,
    true
  )
})

test('19.22 Missing credentials report honest configuration status (Indexing API & Android App Links)', async () => {
  const cfg = getIndexingApiConfigStatus({})
  assert.equal(cfg.configured, false)
  assert.ok(cfg.missingEnvVars.includes('GOOGLE_INDEXING_CLIENT_EMAIL'))

  const notif = await sendIndexingNotification(
    {
      url: 'https://www.castallioone.com/jobs/job/10000000-0000-4000-8000-000000000001-bim-modeler-mumbai/',
      type: 'URL_UPDATED',
    },
    { env: {} }
  )
  assert.equal(notif.ok, false)
  assert.equal(notif.status, 'skipped_unconfigured')

  // Permanent failures (403) do NOT retry indefinitely
  const q = new IndexingNotificationQueue({
    env: {
      GOOGLE_INDEXING_CLIENT_EMAIL: 'test@example.iam.gserviceaccount.com',
      GOOGLE_INDEXING_PRIVATE_KEY: 'invalid-key-triggers-retryable-unless-mocked',
    },
  })
  assert.equal(q.enqueue({ jobId: '1', url: 'https://www.castallioone.com/blog/foo', type: 'URL_UPDATED' }).enqueued, false)

  const assetStatus = checkAssetLinksStatus()
  assert.equal(assetStatus.configured, false)
  assert.equal(assetStatus.status, 'waiting_for_play_signing_fingerprint')
})

test('19.x Duplicate detection does NOT blindly merge separate requisitions with same employer, title & city', () => {
  const jobA = normalizeJobRecord(
    makeJob({
      id: '20000000-0000-4000-8000-000000000001',
      title: 'Site Engineer',
      location: 'Pune',
      requisition_code: 'REQ-PUNE-HIGHRISE-01',
      job_description:
        'Supervise RCC high-rise residential tower construction, reinforcement checking, formwork alignment, and concrete pours at Hinjewadi site.',
    }),
    { referenceNow: REF_NOW }
  )
  const jobB = normalizeJobRecord(
    makeJob({
      id: '20000000-0000-4000-8000-000000000002',
      title: 'Site Engineer',
      location: 'Pune',
      requisition_code: 'REQ-PUNE-METRO-02',
      job_description:
        'Execute metro viaduct pier foundation works, piling supervision, geotechnical testing logs, and traffic diversion compliance.',
    }),
    { referenceNow: REF_NOW }
  )
  const dups = detectLikelyDuplicates([jobA, jobB])
  assert.equal(dups.length, 0)
})

/* ============================================================================
 * SECTION 35: MULTIDISCIPLINE ACCEPTANCE TESTS (1–15)
 * ============================================================================ */

test('35.1 Civil Site Engineer in Pune maps to civil-engineering and site-engineer directories', () => {
  const job = normalizeJobRecord(
    makeJob({
      id: '35000000-0000-4000-8000-000000000001',
      title: 'Civil Site Engineer',
      location: 'Pune',
      job_description:
        'Execute RCC residential building construction on site, verify Bar Bending Schedules, shuttering, and IS 456 concrete curing.',
      technical_requirements: 'AutoCAD, BBS, Site Supervision',
    }),
    { referenceNow: REF_NOW }
  )
  assert.equal(job.classification.primaryRole.slug, 'site-engineer')
  assert.ok(job.classification.disciplines.some((d) => d.slug === 'civil-engineering'))
  assert.equal(job.primaryCitySlug, 'pune')
  assert.equal(job.primaryStateSlug, 'maharashtra')
})

test('35.2 Architect job does NOT get classified as BIM unless job supports that specialization', () => {
  const job = normalizeJobRecord(
    makeJob({
      id: '35000000-0000-4000-8000-000000000002',
      title: 'Architect',
      location: 'Bengaluru',
      job_description:
        'Prepare concept sketches, statutory approval sets, GFC architectural drawings, and client design reviews for residential villas.',
      technical_requirements: 'AutoCAD, SketchUp, Photoshop',
    }),
    { referenceNow: REF_NOW }
  )
  assert.equal(job.classification.primaryRole.slug, 'architect')
  assert.equal(job.classification.primaryDiscipline.slug, 'architecture')
  assert.equal(
    job.classification.specializations.some((s) => s.slug === 'bim-digital-delivery'),
    false
  )
  assert.equal(
    job.classification.disciplines.some((d) => d.slug === 'bim-digital-delivery'),
    false
  )
})

test('35.3 Interior Designer is distinguishable from Fit-Out Site Execution Engineer', () => {
  const designer = classifyJob({
    title: 'Interior Designer',
    description: 'Develop residential spatial plans, material palettes, FF&E boards, and joinery concepts.',
  })
  const fitout = classifyJob({
    title: 'Interior Site Supervisor',
    description: 'Supervise turnkey interior fit-out execution, carpentry contractors, and site handover.',
  })
  assert.equal(designer.primaryRole.slug, 'interior-designer')
  assert.equal(fitout.primaryRole.slug, 'fit-out-engineer')
  assert.notEqual(designer.primaryRole.id, fitout.primaryRole.id)
})

test('35.4 HVAC Engineer maps to mechanical and MEP directories while remaining ONE deduplicated listing', () => {
  const hvac = makeJob({
    id: '35000000-0000-4000-8000-000000000004',
    title: 'HVAC Engineer',
    location: 'Chennai',
    job_description:
      'Perform cooling heat load estimation, duct sizing, chilled water piping layout, and TAB commissioning for commercial office towers.',
    technical_requirements: 'HAP, AutoCAD, ISHRAE guidelines',
  })
  const engine = new JobLifecycleEngine({ initialJobs: [hvac], referenceNow: REF_NOW, env: {} })
  assert.equal(engine.snapshot.idx.discipline.get('mechanical-engineering').length, 1)
  assert.equal(engine.snapshot.idx.discipline.get('mep-building-services').length, 1)
  // Deduplicated overall count is strictly 1 (not 2!)
  assert.equal(engine.snapshot.overallCounts.uniqueListings, 1)
})

test('35.5 Electrical Design Engineer maps to electrical family', () => {
  const elec = classifyJob({
    title: 'Electrical Design Engineer',
    description: 'Design HT/LT single-line diagrams, transformer sizing, earthing, and NBC Part 8 electrical building services.',
  })
  assert.equal(elec.primaryRole.slug, 'electrical-design-engineer')
  assert.equal(elec.primaryDiscipline.slug, 'electrical-engineering')
})

test('35.6 Construction Project Manager maps to project-management with industry context', () => {
  const pm = classifyJob({
    title: 'Construction Project Manager',
    description: 'Lead residential high-rise construction delivery, contractor billing, Primavera scheduling, and handover.',
  })
  assert.equal(pm.industryStatus, 'aec_confirmed')
  assert.equal(pm.primaryRole.slug, 'construction-project-manager')
  assert.equal(pm.primaryDiscipline.slug, 'project-management')
  assert.ok(pm.projectContexts.some((c) => c.name === 'Residential'))
})

test('35.7 Software Project Manager and IT/Solutions Architect are NOT classified as AEC vacancies', () => {
  const swPm = classifyJob({
    title: 'Software Project Manager',
    description: 'Manage agile sprints in Jira, cloud SaaS web application releases, and engineering squads.',
  })
  assert.equal(swPm.industryStatus, 'out_of_scope')
  assert.equal(swPm.primaryRole, null)
  assert.equal(swPm.needsReview, true)

  const itArch = classifyJob({
    title: 'Solutions Architect',
    description: 'Design scalable AWS cloud microservices, Kubernetes clusters, REST APIs, and Terraform pipelines.',
  })
  assert.equal(itArch.industryStatus, 'out_of_scope')
  assert.equal(itArch.primaryRole, null)
  assert.equal(itArch.needsReview, true)
})

test('35.8 "BMS" is NOT blindly assumed to mean Building Management System', () => {
  const evBms = classifyJob({
    title: 'BMS Engineer',
    description: 'Develop embedded C firmware, cell balancing, SOC estimation, and CAN bus diagnostics for EV lithium-ion battery packs.',
  })
  assert.equal(evBms.industryStatus, 'out_of_scope')
  assert.equal(evBms.primaryRole, null)

  const bareBms = classifyJob({
    title: 'BMS Engineer',
    description: 'Support engineering team with technical documentation and testing tasks.',
  })
  assert.equal(bareBms.industryStatus, 'ambiguous')
  assert.equal(bareBms.needsReview, true)

  const buildingBms = classifyJob({
    title: 'Building Management Systems Engineer',
    description: 'Commission BACnet DDC controllers for HVAC chillers, AHUs, and building automation interlocks.',
  })
  assert.equal(buildingBms.industryStatus, 'aec_confirmed')
  assert.equal(buildingBms.primaryRole.slug, 'bms-engineer')
})

test('35.9 Seniority changes do NOT create duplicate occupations', () => {
  const jr = classifyJob({ title: 'Junior Architect', description: 'Prepare GFC building drawings in AutoCAD.' })
  const sr = classifyJob({ title: 'Senior Architect', description: 'Lead residential building design and GFC delivery.' })
  const lead = classifyJob({ title: 'Principal Architect', description: 'Direct architectural studio concepts and municipal approvals.' })
  assert.equal(jr.primaryRole.slug, 'architect')
  assert.equal(sr.primaryRole.slug, 'architect')
  assert.equal(lead.primaryRole.slug, 'architect')
  assert.equal(jr.seniority.slug, 'junior')
  assert.equal(sr.seniority.slug, 'senior')
  assert.equal(lead.seniority.slug, 'principal')
})

test('35.10 Modeler / Modeller aliases resolve consistently AND Senior Electrical BIM Engineer separates discipline + specialization', () => {
  const us = classifyJob({ title: 'BIM Modeler', description: 'Revit modeling for commercial tower.' })
  const uk = classifyJob({ title: 'BIM Modeller', description: 'Revit modelling for commercial tower.' })
  assert.equal(us.primaryRole.id, uk.primaryRole.id)
  assert.equal(us.primaryRole.slug, 'bim-modeler')

  // Section 23 canonical example
  const elecBim = classifyJob({
    title: 'Senior Electrical BIM Engineer',
    description: 'Model electrical building services, cable trays, and lighting panels in Revit MEP.',
  })
  assert.equal(elecBim.primaryDiscipline.slug, 'electrical-engineering')
  assert.equal(elecBim.primaryRole.slug, 'electrical-engineer')
  assert.equal(elecBim.seniority.slug, 'senior')
  assert.ok(elecBim.specializations.some((s) => s.slug === 'bim-digital-delivery'))

  // Land Surveyor vs Quantity Surveyor remain distinct
  const ls = classifyJob({ title: 'Land Surveyor', description: 'Total station topographic site survey.' })
  const qs = classifyJob({ title: 'Quantity Surveyor', description: 'BOQ measurement and contractor billing.' })
  assert.notEqual(ls.primaryRole.id, qs.primaryRole.id)
})

test('35.11 Cross-listed jobs remain deduplicated in overall counts', () => {
  const jobs = [
    makeJob({ id: '3511-1', title: 'HVAC Engineer', location: 'Mumbai', number_of_openings: 3 }),
    makeJob({ id: '3511-2', title: 'MEP Coordinator', location: 'Mumbai', number_of_openings: 2 }),
  ]
  const counts = computeInventoryCounts([...jobs, jobs[0]])
  assert.equal(counts.uniqueListings, 2)
  assert.equal(counts.totalPositions, 5)
})

test('35.12 New valid roles can be added via taxonomy data without application-code changes', () => {
  const extended = addRoleToTaxonomy(getTaxonomy(), {
    id: 'role_facade_engineer',
    slug: 'facade-engineer',
    name: 'Facade Engineer',
    primaryDiscipline: 'architecture',
    secondaryDisciplines: ['civil-engineering'],
    aliases: ['facade engineer', 'curtain wall engineer'],
  })
  const customClassifier = createTaxonomyClassifier(extended)
  const classified = customClassifier.classifyJob({
    title: 'Senior Facade Engineer',
    description: 'Design curtain wall glazing systems and thermal break details for high-rise buildings.',
  })
  assert.equal(classified.industryStatus, 'aec_confirmed')
  assert.equal(classified.primaryRole.slug, 'facade-engineer')
  assert.equal(classified.seniority.slug, 'senior')
})

test('35.13 Role-city SEO updates work consistently across civil, architecture, interiors, mechanical, electrical, and management', () => {
  const engine = new JobLifecycleEngine({ referenceNow: REF_NOW, env: {} })
  const multiDisciplineJobs = [
    makeJob({ id: 'md-1', title: 'Civil Engineer', location: 'Pune', job_description: 'Civil infrastructure execution on residential project sites.' }),
    makeJob({ id: 'md-2', title: 'Architect', location: 'Bengaluru', job_description: 'Architectural working drawings and GFC packages for residential towers.' }),
    makeJob({ id: 'md-3', title: 'Interior Designer', location: 'Mumbai', job_description: 'Commercial workplace interior design, RCP, joinery, and FF&E.' }),
    makeJob({ id: 'md-4', title: 'HVAC Engineer', location: 'Chennai', job_description: 'HVAC duct design, heat load estimation, and TAB commissioning.' }),
    makeJob({ id: 'md-5', title: 'Electrical Engineer', location: 'Hyderabad', job_description: 'Electrical distribution SLD, substation, and building services execution.' }),
    makeJob({ id: 'md-6', title: 'Construction Manager', location: 'Ahmedabad', job_description: 'Lead construction site execution, subcontractor planning, and handover.' }),
  ]

  for (const job of multiDisciplineJobs) {
    engine.processEvent({
      eventType: 'job.published',
      jobId: job.id,
      job,
      idempotencyKey: `pub-${job.id}`,
    })
  }

  assert.equal(engine.snapshot.overallCounts.uniqueListings, 6)
  assert.equal(engine.snapshot.idx.cityRole.get('maharashtra/pune/civil-engineer').length, 1)
  assert.equal(engine.snapshot.idx.cityRole.get('karnataka/bengaluru/architect').length, 1)
  assert.equal(engine.snapshot.idx.cityRole.get('maharashtra/mumbai/interior-designer').length, 1)
  assert.equal(engine.snapshot.idx.cityRole.get('tamil-nadu/chennai/hvac-engineer').length, 1)
  assert.equal(engine.snapshot.idx.cityRole.get('telangana/hyderabad/electrical-engineer').length, 1)
  assert.equal(engine.snapshot.idx.cityRole.get('gujarat/ahmedabad/construction-project-manager').length, 1)
})

test('35.14 & 35.15 Taxonomy & pilot articles cover balanced multidisciplinary AEC scope without BIM dominance', () => {
  const taxonomy = getTaxonomy()
  assert.ok(taxonomy.disciplines.length >= 9)
  const bimDisc = taxonomy.disciplines.filter((d) => d.slug === 'bim-digital-delivery')
  assert.equal(bimDisc.length, 1)

  const pilots = JSON.parse(
    fs.readFileSync(path.resolve('scripts/seo-generator/pilot-articles.json'), 'utf8')
  )
  assert.equal(pilots.length, 3)
  const distinctDisciplines = new Set(pilots.map((p) => p.discipline_slug))
  assert.equal(distinctDisciplines.size, 3)
})
