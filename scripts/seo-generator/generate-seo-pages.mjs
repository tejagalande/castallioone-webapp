#!/usr/bin/env node
/**
 * Castallio One — Multidisciplinary AEC Static SEO Page & Sitemap Generator
 * -------------------------------------------------------------------------
 * Generates accurate, crawlable static HTML pages from normalized Supabase jobs:
 *   /jobs/                             -> Multidisciplinary AEC Hub
 *   /jobs/discipline/{discipline}/     -> Discipline directories (Civil, Architecture, Interior, Mechanical, Electrical, MEP, PM, BIM, Quality/Safety)
 *   /jobs/{state}/                     -> State directories (validated Indian states/UTs)
 *   /jobs/{state}/{city}/              -> City directories (Mumbai, Navi Mumbai, Thane distinct)
 *   /jobs/role/{role}/                 -> Canonical occupation directories across India
 *   /jobs/{state}/{city}/{role}/       -> Active role-city landing pages
 *   /jobs/job/{id}-{title}-{city}/     -> Individual job detail pages (ONLY page type with JobPosting JSON-LD)
 *   sitemap-1.xml + sitemap-index.xml
 *
 * Strict guarantees:
 *   - NEVER falls back to fake/sample jobs in production.
 *   - Prunes stale/orphaned files in `public/jobs/` before writing fresh output.
 *   - NEVER defaults unknown locations to Maharashtra.
 *   - NEVER displays or emits unverified/ambiguous salaries in metadata or JSON-LD.
 *   - NEVER places JobPosting JSON-LD on directory pages or closed/expired archive pages.
 *   - Counts unique active listings separately from total positions (`numberOfOpenings`).
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  SITE_BASE_URL,
  normalizeJobRecord,
  computeInventoryCounts,
  getTaxonomy,
  getLocationDataset,
} from '../../src/lib/normalization/index.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const rootDir = path.resolve(__dirname, '../../')

const DEFAULT_BASE_URL = (process.env.SITE_BASE_URL || SITE_BASE_URL).replace(/\/$/, '')

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const ld = (obj) =>
  `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`

const clip = (s, max) => (s.length <= max ? s : s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…')

const plural = (n, singular, pluralForm = null) =>
  `${n} ${n === 1 ? singular : pluralForm || `${singular}s`}`

function maxDate(dates) {
  const valid = dates.filter(Boolean).sort()
  return valid.length > 0 ? valid[valid.length - 1] : null
}

/**
 * Pure in-memory index builder used by both static page generation and lifecycle tests.
 */
export function buildDirectoryIndexes(rawJobs, { referenceNow = new Date(), classifier } = {}) {
  const normalizedAll = (rawJobs || []).map((raw) =>
    normalizeJobRecord(raw, { referenceNow, classifier })
  )

  const activeJobs = normalizedAll
    .filter((j) => j.isIndexableJob)
    .sort((a, b) => ((a.datePosted || '') < (b.datePosted || '') ? 1 : -1))

  const retainedClosedOrExpired = normalizedAll.filter(
    (j) =>
      !j.authenticity.isDraft &&
      !j.authenticity.isFlaggedTest &&
      (j.authenticity.isClosed || j.authenticity.isExpired)
  )

  const idx = {
    state: new Map(),
    city: new Map(),
    cityRole: new Map(),
    role: new Map(),
    discipline: new Map(),
  }

  const addUnique = (map, key, job) => {
    if (!map.has(key)) map.set(key, [])
    const list = map.get(key)
    if (!list.some((existing) => existing.id === job.id)) {
      list.push(job)
    }
  }

  for (const job of activeJobs) {
    // Disciplines (deduplicated per job ID)
    for (const disc of job.classification.disciplines) {
      addUnique(idx.discipline, disc.slug, job)
    }

    // Primary + secondary roles (deduplicated per job ID)
    const jobRoles = [
      job.classification.primaryRole,
      ...job.classification.secondaryRoles,
    ].filter(Boolean)

    for (const role of jobRoles) {
      addUnique(idx.role, role.slug, job)
    }

    // Verified cities (Mumbai, Navi Mumbai, Thane strictly distinct)
    for (const loc of job.locations.verifiedCities) {
      addUnique(idx.state, loc.stateSlug, job)
      addUnique(idx.city, `${loc.stateSlug}/${loc.citySlug}`, job)
      for (const role of jobRoles) {
        addUnique(idx.cityRole, `${loc.stateSlug}/${loc.citySlug}/${role.slug}`, job)
      }
    }
  }

  return {
    normalizedAll,
    activeJobs,
    retainedClosedOrExpired,
    idx,
    overallCounts: computeInventoryCounts(activeJobs),
  }
}

function renderLayout({
  baseUrl,
  title,
  desc,
  urlPath,
  noindex,
  crumbs,
  h1,
  introHtml,
  bodyHtml,
  extraLd = [],
  lastModified,
}) {
  const canonical = `${baseUrl}${urlPath}`
  const crumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.name,
      item: `${baseUrl}${c.url}`,
    })),
  }

  const navHtml = crumbs
    .map((c, i) =>
      i === crumbs.length - 1
        ? `<span>${esc(c.name)}</span>`
        : `<a href="${esc(c.url)}">${esc(c.name)}</a>`
    )
    .join(' › ')

  return `<!doctype html>
<html lang="en-IN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(clip(title, 68))}</title>
<meta name="description" content="${esc(clip(desc, 158))}">
<meta name="robots" content="${noindex ? 'noindex, follow' : 'index, follow, max-snippet:-1, max-image-preview:large'}">
<link rel="canonical" href="${esc(canonical)}">
<link rel="icon" href="/favicon-48x48.png" sizes="48x48">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Castallio One">
<meta property="og:title" content="${esc(clip(title, 68))}">
<meta property="og:description" content="${esc(clip(desc, 158))}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:locale" content="en_IN">
<meta property="og:image" content="${esc(baseUrl)}/favicon-512x512.png">
<meta name="twitter:card" content="summary_large_image">
${ld(crumbLd)}
${extraLd.map(ld).join('\n')}
<style>
:root{--primary:#00418f;--primary-dark:#002b61;--bg:#f8fafc;--card:#ffffff;--border:#e2e8f0;--ink:#0f172a;--muted:#475569}
*{box-sizing:border-box}
body{font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;margin:0;color:var(--ink);background:var(--bg);line-height:1.6}
header{background:#fff;border-bottom:1px solid var(--border);position:sticky;top:0;z-index:20}
.wrap{max-width:1020px;margin:0 auto;padding:16px 24px}
.head-inner{min-height:68px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
.logo{font-weight:700;font-size:18px;text-decoration:none;color:var(--primary);display:inline-flex;align-items:center;gap:8px}
nav.top-nav{display:flex;flex-wrap:wrap;align-items:center;gap:14px;font-size:14px;font-weight:600}
nav.top-nav a{color:var(--ink);text-decoration:none}
nav.top-nav a.btn-sm{background:var(--primary);color:#fff;padding:7px 14px;border-radius:7px}
nav.crumbs{font-size:13px;color:var(--muted);margin:8px 0 14px}
nav.crumbs a{color:var(--primary);text-decoration:none}
h1{font-size:28px;line-height:1.25;margin:0 0 10px;color:var(--ink)}
h2{font-size:20px;margin:28px 0 12px;color:var(--ink)}
.lead{color:var(--muted);font-size:15px;margin:0 0 18px}
.notice-closed{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;padding:12px 16px;border-radius:8px;margin:16px 0;font-weight:600}
ul.jobs{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:12px}
li.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px 18px}
li.card a.job-link{color:var(--ink);text-decoration:none;font-size:17px;font-weight:700}
li.card a.job-link:hover{color:var(--primary)}
.meta-row{font-size:13.5px;color:var(--muted);margin-top:6px;display:flex;flex-wrap:wrap;gap:8px}
.badges{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px}
.badge{font-size:11.5px;font-weight:700;background:#e8f0fb;color:var(--primary);padding:2px 8px;border-radius:5px}
.badge-muted{background:#f1f5f9;color:var(--muted)}
ul.chips{list-style:none;padding:0;margin:0;display:flex;flex-wrap:wrap;gap:8px}
ul.chips a{display:inline-block;background:#fff;border:1px solid var(--border);border-radius:999px;padding:6px 13px;text-decoration:none;color:var(--ink);font-size:13px;font-weight:600}
ul.chips a:hover{border-color:var(--primary);color:var(--primary)}
a.btn{display:inline-block;background:var(--primary);color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:700;font-size:14px;margin-top:10px}
a.btn:hover{background:var(--primary-dark)}
.summary-box{background:#fff;border:1px solid var(--border);border-radius:10px;padding:14px 16px;margin:18px 0;font-size:14px;color:#334155}
footer{font-size:13px;color:var(--muted);border-top:1px solid var(--border);margin-top:44px;padding:24px 16px;text-align:center}
footer a{color:var(--muted);text-decoration:none;margin:0 8px}
</style>
</head>
<body>
<header>
  <div class="wrap head-inner">
    <a class="logo" href="/">
      <img src="/app_icon.png" width="28" height="28" alt="Castallio One" style="border-radius:6px;">
      Castallio One
    </a>
    <nav class="top-nav" aria-label="Primary navigation">
      <a href="/jobs/">Find Jobs</a>
      <a href="/hire/">Hire Talent</a>
      <a href="/blog">Career Guides</a>
      <a class="btn-sm" href="/signin">Sign In</a>
    </nav>
  </div>
</header>
<main class="wrap">
  <nav class="crumbs" aria-label="Breadcrumb">${navHtml}</nav>
  <h1>${esc(h1)}</h1>
  <p class="lead">${introHtml}</p>
  ${bodyHtml}
</main>
<footer>
  <div>&copy; ${new Date().getFullYear()} Castallio One · Architecture, Engineering &amp; Construction Hiring${lastModified ? ` · Inventory updated <time datetime="${esc(lastModified)}">${esc(lastModified)}</time>` : ''}</div>
  <div style="margin-top:8px;">
    <a href="/jobs/">Jobs Directory</a>
    <a href="/hire/">Hire Talent</a>
    <a href="/blog">Career Guides</a>
    <a href="/privacy">Privacy Policy</a>
    <a href="/terms">Terms</a>
  </div>
</footer>
</body>
</html>`
}

function renderJobCard(job) {
  const locText =
    job.primaryCity && job.primaryState
      ? `${job.primaryCity}, ${job.primaryState}`
      : job.locations.primary.isRemote
      ? 'Remote (India)'
      : job.locations.primary.rawInput

  const salaryPart = job.salary.publicDisplay ? `<span>· ${esc(job.salary.publicDisplay)}</span>` : ''
  const expPart = job.experience ? `<span>· Exp: ${esc(job.experience)}</span>` : ''
  const openingsPart =
    job.numberOfOpenings > 1
      ? `<span class="badge badge-muted">${job.numberOfOpenings} openings</span>`
      : ''

  return `<li class="card">
    <div class="badges">
      <span class="badge">${esc(job.classification.primaryDiscipline?.shortName || 'AEC')}</span>
      <span class="badge badge-muted">${esc(job.classification.workArrangement.label)}</span>
      ${openingsPart}
    </div>
    <a class="job-link" href="${esc(job.canonicalJobPath)}">${esc(job.originalTitle)}</a>
    <div class="meta-row">
      <span><strong>${esc(job.companyName)}</strong>${job.isEmployerVerified ? ' (Verified Employer)' : ''}</span>
      <span>· ${esc(locText)}</span>
      ${expPart}
      ${salaryPart}
      ${job.datePosted ? `<span>· Posted ${esc(job.datePosted)}</span>` : ''}
    </div>
  </li>`
}

function renderChips(items) {
  if (!items.length) return ''
  return `<ul class="chips">${items
    .map((i) => `<li><a href="${esc(i.url)}">${esc(i.text)}</a></li>`)
    .join('')}</ul>`
}

function renderSalarySummary(jobs, scopeLabel) {
  const verifiedMonthly = jobs.filter(
    (j) => j.salary.status === 'verified' && j.salary.payPeriod === 'MONTH' && j.salary.verifiedMin
  )
  // Require minimum sample size of 3 verified salaries so 1 listing is NEVER presented as a market benchmark
  if (verifiedMonthly.length < 3) return ''
  const lo = Math.min(...verifiedMonthly.map((j) => j.salary.verifiedMin))
  const hi = Math.max(...verifiedMonthly.map((j) => j.salary.verifiedMax || j.salary.verifiedMin))
  const dates = verifiedMonthly.map((j) => j.datePosted).filter(Boolean).sort()
  const periodLabel = dates.length ? `${dates[0]} to ${dates[dates.length - 1]}` : 'current active inventory'
  return `<div class="summary-box"><strong>Verified Platform Salary Snapshot:</strong> Across ${verifiedMonthly.length} active ${esc(scopeLabel)} listings with verified monthly pay on Castallio One (${esc(periodLabel)}), advertised monthly compensation ranges from ₹${lo.toLocaleString('en-IN')} to ₹${hi.toLocaleString('en-IN')}. This reflects current Castallio One listings only, not a market-wide salary survey.</div>`
}

function buildCollectionLd(baseUrl, name, urlPath, jobs) {
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name,
    url: `${baseUrl}${urlPath}`,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: jobs.length,
      itemListElement: jobs.slice(0, 30).map((j, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        url: `${baseUrl}${j.canonicalJobPath}`,
      })),
    },
  }
}

function buildJobPostingLd(baseUrl, job) {
  const fullDesc = [
    job.description,
    job.responsibilities ? `Responsibilities:\n${job.responsibilities}` : '',
    job.technicalRequirements ? `Requirements:\n${job.technicalRequirements}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')

  const empTypes = job.classification.employmentTypes.map((e) => e.schemaValue)
  const validThrough = job.employerDeadline || job.freshnessExpiresAt || null

  const hiringOrg = job.isConfidential
    ? { '@type': 'Organization', name: 'Confidential' }
    : {
        '@type': 'Organization',
        name: job.companyName,
        ...(job.companyWebsite ? { sameAs: job.companyWebsite } : {}),
        ...(job.companyLogoUrl ? { logo: job.companyLogoUrl } : {}),
      }

  const posting = {
    '@context': 'https://schema.org/',
    '@type': 'JobPosting',
    title: job.originalTitle,
    description:
      fullDesc
        .split(/\n+/)
        .filter(Boolean)
        .map((p) => `<p>${esc(p)}</p>`)
        .join('') || `<p>${esc(job.originalTitle)}</p>`,
    identifier: { '@type': 'PropertyValue', name: 'Castallio One', value: job.id },
    datePosted: job.datePosted,
    ...(validThrough ? { validThrough: `${validThrough}T23:59:59+05:30` } : {}),
    employmentType:
      empTypes.length === 1 ? empTypes[0] : empTypes.length > 1 ? empTypes : 'FULL_TIME',
    hiringOrganization: hiringOrg,
    directApply: false,
    url: `${baseUrl}${job.canonicalJobPath}`,
  }

  if (job.classification.workArrangement.isFullyRemote) {
    posting.jobLocationType = 'TELECOMMUTE'
    posting.applicantLocationRequirements = { '@type': 'Country', name: 'India' }
  } else if (job.primaryCity && job.primaryState) {
    posting.jobLocation = {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: job.primaryCity,
        addressRegion: job.primaryState,
        addressCountry: 'IN',
      },
    }
  }

  if (job.salary.includeInSchema && job.salary.schemaBaseSalary) {
    posting.baseSalary = job.salary.schemaBaseSalary
  }

  return posting
}

/**
 * Generates all static job directory & individual job pages plus sitemaps.
 * Accepts custom `rawJobs` and `outDir` for isolated unit/acceptance tests!
 */
export function generatePages({
  rawJobs = null,
  jobsFile = path.join(__dirname, 'jobs.json'),
  outDir = path.join(rootDir, 'public'),
  distSeoDir = path.join(__dirname, 'dist-seo'),
  baseUrl = DEFAULT_BASE_URL,
  referenceNow = new Date(),
  classifier,
} = {}) {
  let loadedJobs = rawJobs
  if (!loadedJobs) {
    if (!fs.existsSync(jobsFile)) {
      console.warn(`⚠️ ${jobsFile} not found. Generating empty honest hub without fabricated sample jobs.`)
      loadedJobs = []
    } else {
      loadedJobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'))
    }
  }

  const { activeJobs, retainedClosedOrExpired, idx, overallCounts } = buildDirectoryIndexes(
    loadedJobs,
    { referenceNow, classifier }
  )

  const taxonomy = getTaxonomy()
  const locationDataset = getLocationDataset()
  const sitemapEntries = []
  const generatedPages = new Map()

  // Prune stale generated job directories before writing fresh output!
  const publicJobsDir = path.join(outDir, 'jobs')
  fs.rmSync(publicJobsDir, { recursive: true, force: true })
  fs.mkdirSync(publicJobsDir, { recursive: true })

  if (distSeoDir) {
    fs.rmSync(distSeoDir, { recursive: true, force: true })
    fs.mkdirSync(distSeoDir, { recursive: true })
  }

  function writePage(urlPath, html, indexable, lastmod) {
    generatedPages.set(urlPath, { html, indexable, lastmod })

    const pubDir = path.join(outDir, urlPath)
    fs.mkdirSync(pubDir, { recursive: true })
    fs.writeFileSync(path.join(pubDir, 'index.html'), html, 'utf8')

    if (distSeoDir) {
      const distDir = path.join(distSeoDir, urlPath)
      fs.mkdirSync(distDir, { recursive: true })
      fs.writeFileSync(path.join(distDir, 'index.html'), html, 'utf8')
    }

    if (indexable) {
      sitemapEntries.push({ loc: `${baseUrl}${urlPath}`, lastmod: lastmod || referenceNow.toISOString().slice(0, 10) })
    }
  }

  // 1. /jobs/ Hub Page
  const hubLastMod = maxDate(activeJobs.map((j) => j.lastModified))
  const disciplineChips = taxonomy.disciplines.map((d) => {
    const count = (idx.discipline.get(d.slug) || []).length
    return {
      url: `/jobs/discipline/${d.slug}/`,
      text: count > 0 ? `${d.shortName} (${count})` : d.shortName,
    }
  })
  const stateChips = locationDataset.states
    .map((s) => ({ s, c: (idx.state.get(s.slug) || []).length }))
    .filter((x) => x.c > 0)
    .map((x) => ({ url: `/jobs/${x.s.slug}/`, text: `${x.s.name} (${x.c})` }))
  const roleChips = taxonomy.roles
    .map((r) => ({ r, c: (idx.role.get(r.slug) || []).length }))
    .filter((x) => x.c > 0)
    .map((x) => ({ url: `/jobs/role/${x.r.slug}/`, text: `${x.r.name} (${x.c})` }))

  writePage(
    '/jobs/',
    renderLayout({
      baseUrl,
      title:
        overallCounts.uniqueListings > 0
          ? `${plural(overallCounts.uniqueListings, 'AEC Job')} in India | Castallio One`
          : 'Architecture, Engineering & Construction Jobs in India | Castallio One',
      desc:
        overallCounts.uniqueListings > 0
          ? `Browse ${plural(overallCounts.uniqueListings, 'active AEC listing')} across Civil, Architecture, Interior Design, Mechanical, Electrical, MEP, Project Management, and BIM on Castallio One.`
          : 'Browse active Architecture, Engineering & Construction job opportunities across India on Castallio One.',
      urlPath: '/jobs/',
      noindex: false,
      crumbs: [
        { name: 'Home', url: '/' },
        { name: 'Jobs', url: '/jobs/' },
      ],
      h1: 'Architecture, Engineering & Construction Jobs in India',
      introHtml:
        overallCounts.uniqueListings > 0
          ? `Currently listing <strong>${plural(overallCounts.uniqueListings, 'active job')}</strong> (${plural(overallCounts.totalPositions, 'total opening')}) on Castallio One across India.`
          : 'There are currently no active listings on Castallio One. Explore our discipline directories or career guides while employers publish new vacancies.',
      bodyHtml: `
        <h2>Browse by AEC Discipline</h2>
        ${renderChips(disciplineChips)}
        ${stateChips.length ? `<h2>Active Locations</h2>${renderChips(stateChips)}` : ''}
        ${roleChips.length ? `<h2>Active Roles</h2>${renderChips(roleChips)}` : ''}
        <h2>Latest Active Listings</h2>
        ${
          activeJobs.length
            ? `<ul class="jobs">${activeJobs.slice(0, 30).map(renderJobCard).join('')}</ul>`
            : '<p>No active listings are published right now. <a href="/hire/">Employers can post a role here</a> or explore <a href="/blog">AEC career guides</a>.</p>'
        }
        <p><a class="btn" href="/find-jobs">Search &amp; Filter Listings</a></p>
      `,
      extraLd: activeJobs.length
        ? [buildCollectionLd(baseUrl, 'AEC Jobs in India', '/jobs/', activeJobs)]
        : [],
      lastModified: hubLastMod,
    }),
    true,
    hubLastMod
  )

  // 2. /jobs/discipline/{discipline}/
  for (const disc of taxonomy.disciplines) {
    const discJobs = idx.discipline.get(disc.slug) || []
    const counts = computeInventoryCounts(discJobs)
    const lastMod = maxDate(discJobs.map((j) => j.lastModified))
    const urlPath = `/jobs/discipline/${disc.slug}/`
    const isIndexable = counts.uniqueListings > 0

    const discRoleChips = taxonomy.roles
      .filter((r) => r.primaryDiscipline === disc.slug || (r.secondaryDisciplines || []).includes(disc.slug))
      .map((r) => ({ r, c: (idx.role.get(r.slug) || []).length }))
      .filter((x) => x.c > 0)
      .map((x) => ({ url: `/jobs/role/${x.r.slug}/`, text: `${x.r.name} (${x.c})` }))

    writePage(
      urlPath,
      renderLayout({
        baseUrl,
        title:
          counts.uniqueListings > 0
            ? `${plural(counts.uniqueListings, `${disc.shortName} Job`)} in India | Castallio One`
            : `${disc.name} Jobs | Castallio One`,
        desc:
          counts.uniqueListings > 0
            ? `Explore ${plural(counts.uniqueListings, `active ${disc.shortName} listing`)} on Castallio One.`
            : `${disc.description} View active openings on Castallio One.`,
        urlPath,
        noindex: !isIndexable,
        crumbs: [
          { name: 'Home', url: '/' },
          { name: 'Jobs', url: '/jobs/' },
          { name: disc.shortName, url: urlPath },
        ],
        h1: `${disc.name} Jobs`,
        introHtml:
          counts.uniqueListings > 0
            ? `${esc(disc.description)} Currently <strong>${plural(counts.uniqueListings, 'active listing')}</strong> (${plural(counts.totalPositions, 'opening')}) on Castallio One.`
            : `${esc(disc.description)} There are currently no active listings in this discipline on Castallio One.`,
        bodyHtml: `
          ${discRoleChips.length ? `<h2>Active ${esc(disc.shortName)} Roles</h2>${renderChips(discRoleChips)}` : ''}
          ${renderSalarySummary(discJobs, disc.shortName)}
          ${
            discJobs.length
              ? `<h2>Current Openings</h2><ul class="jobs">${discJobs.slice(0, 30).map(renderJobCard).join('')}</ul>`
              : `<p>Explore other active AEC disciplines or browse <a href="/blog">practical career guides</a>.</p>`
          }
          <p><a class="btn" href="/hire/">Hiring ${esc(disc.shortName)} Talent?</a></p>
        `,
        extraLd: discJobs.length
          ? [buildCollectionLd(baseUrl, `${disc.name} Jobs`, urlPath, discJobs)]
          : [],
        lastModified: lastMod,
      }),
      isIndexable,
      lastMod
    )
  }

  // 3. /jobs/role/{role}/ (only generate when active inventory exists)
  for (const role of taxonomy.roles) {
    const roleJobs = idx.role.get(role.slug) || []
    if (roleJobs.length === 0) continue
    const counts = computeInventoryCounts(roleJobs)
    const lastMod = maxDate(roleJobs.map((j) => j.lastModified))
    const urlPath = `/jobs/role/${role.slug}/`

    const cityChips = []
    for (const state of locationDataset.states) {
      for (const city of state.cities) {
        const list = idx.cityRole.get(`${state.slug}/${city.slug}/${role.slug}`) || []
        if (list.length > 0) {
          cityChips.push({
            url: `/jobs/${state.slug}/${city.slug}/${role.slug}/`,
            text: `${role.name} jobs in ${city.name} (${list.length})`,
          })
        }
      }
    }

    writePage(
      urlPath,
      renderLayout({
        baseUrl,
        title: `${plural(counts.uniqueListings, `${role.name} Job`)} in India | Castallio One`,
        desc: `Browse ${plural(counts.uniqueListings, `active ${role.name} listing`)} across India on Castallio One.`,
        urlPath,
        noindex: false,
        crumbs: [
          { name: 'Home', url: '/' },
          { name: 'Jobs', url: '/jobs/' },
          { name: `${role.name} Jobs`, url: urlPath },
        ],
        h1: `${role.name} Jobs in India`,
        introHtml: `Currently showing <strong>${plural(counts.uniqueListings, `active ${role.name} listing`)}</strong> (${plural(counts.totalPositions, 'opening')}) on Castallio One.`,
        bodyHtml: `
          ${cityChips.length ? `<h2>${esc(role.name)} Jobs by City</h2>${renderChips(cityChips)}` : ''}
          ${renderSalarySummary(roleJobs, role.name)}
          <h2>Active Listings</h2>
          <ul class="jobs">${roleJobs.slice(0, 30).map(renderJobCard).join('')}</ul>
          <p><a class="btn" href="/hire/${esc(role.slug)}/">Hire ${esc(role.name)}s</a></p>
        `,
        extraLd: [buildCollectionLd(baseUrl, `${role.name} Jobs in India`, urlPath, roleJobs)],
        lastModified: lastMod,
      }),
      true,
      lastMod
    )
  }

  // 4. /jobs/{state}/, /jobs/{state}/{city}/, /jobs/{state}/{city}/{role}/ (only active verified combinations)
  for (const state of locationDataset.states) {
    const stateJobs = idx.state.get(state.slug) || []
    if (stateJobs.length === 0) continue

    const stateCounts = computeInventoryCounts(stateJobs)
    const stateLastMod = maxDate(stateJobs.map((j) => j.lastModified))
    const stateUrl = `/jobs/${state.slug}/`

    const activeCitiesInState = state.cities
      .map((c) => ({ c, jobs: idx.city.get(`${state.slug}/${c.slug}`) || [] }))
      .filter((x) => x.jobs.length > 0)

    writePage(
      stateUrl,
      renderLayout({
        baseUrl,
        title: `${plural(stateCounts.uniqueListings, 'AEC Job')} in ${state.name} | Castallio One`,
        desc: `Explore ${plural(stateCounts.uniqueListings, 'active AEC listing')} in ${state.name} on Castallio One.`,
        urlPath: stateUrl,
        noindex: false,
        crumbs: [
          { name: 'Home', url: '/' },
          { name: 'Jobs', url: '/jobs/' },
          { name: state.name, url: stateUrl },
        ],
        h1: `AEC Jobs in ${state.name}`,
        introHtml: `Currently listing <strong>${plural(stateCounts.uniqueListings, 'active AEC job')}</strong> (${plural(stateCounts.totalPositions, 'opening')}) in ${esc(state.name)} on Castallio One.`,
        bodyHtml: `
          <h2>Cities in ${esc(state.name)}</h2>
          ${renderChips(
            activeCitiesInState.map((x) => ({
              url: `/jobs/${state.slug}/${x.c.slug}/`,
              text: `${x.c.name} (${x.jobs.length})`,
            }))
          )}
          <h2>Active Listings in ${esc(state.name)}</h2>
          <ul class="jobs">${stateJobs.slice(0, 30).map(renderJobCard).join('')}</ul>
        `,
        extraLd: [buildCollectionLd(baseUrl, `AEC Jobs in ${state.name}`, stateUrl, stateJobs)],
        lastModified: stateLastMod,
      }),
      true,
      stateLastMod
    )

    for (const { c: city, jobs: cityJobs } of activeCitiesInState) {
      const cityCounts = computeInventoryCounts(cityJobs)
      const cityLastMod = maxDate(cityJobs.map((j) => j.lastModified))
      const cityUrl = `/jobs/${state.slug}/${city.slug}/`

      const activeRolesInCity = taxonomy.roles
        .map((r) => ({ r, jobs: idx.cityRole.get(`${state.slug}/${city.slug}/${r.slug}`) || [] }))
        .filter((x) => x.jobs.length > 0)

      writePage(
        cityUrl,
        renderLayout({
          baseUrl,
          title: `${plural(cityCounts.uniqueListings, 'AEC Job')} in ${city.name} | Castallio One`,
          desc: `Browse ${plural(cityCounts.uniqueListings, 'active architecture, engineering and construction listing')} in ${city.name}, ${state.name} on Castallio One.`,
          urlPath: cityUrl,
          noindex: false,
          crumbs: [
            { name: 'Home', url: '/' },
            { name: 'Jobs', url: '/jobs/' },
            { name: state.name, url: stateUrl },
            { name: city.name, url: cityUrl },
          ],
          h1: `AEC Jobs in ${city.name}`,
          introHtml: `Currently listing <strong>${plural(cityCounts.uniqueListings, 'active AEC job')}</strong> (${plural(cityCounts.totalPositions, 'opening')}) in ${esc(city.name)}, ${esc(state.name)} on Castallio One.`,
          bodyHtml: `
            <h2>Roles Hiring in ${esc(city.name)}</h2>
            ${renderChips(
              activeRolesInCity.map((x) => ({
                url: `/jobs/${state.slug}/${city.slug}/${x.r.slug}/`,
                text: `${x.r.name} (${x.jobs.length})`,
              }))
            )}
            ${renderSalarySummary(cityJobs, `AEC roles in ${city.name}`)}
            <h2>Active Listings</h2>
            <ul class="jobs">${cityJobs.slice(0, 30).map(renderJobCard).join('')}</ul>
          `,
          extraLd: [buildCollectionLd(baseUrl, `AEC Jobs in ${city.name}`, cityUrl, cityJobs)],
          lastModified: cityLastMod,
        }),
        true,
        cityLastMod
      )

      for (const { r: role, jobs: crJobs } of activeRolesInCity) {
        const crCounts = computeInventoryCounts(crJobs)
        const crLastMod = maxDate(crJobs.map((j) => j.lastModified))
        const crUrl = `/jobs/${state.slug}/${city.slug}/${role.slug}/`
        const jobNoun = crCounts.uniqueListings === 1 ? 'Job' : 'Jobs'

        const relatedRolesInCity = activeRolesInCity
          .filter((x) => x.r.slug !== role.slug)
          .slice(0, 10)
          .map((x) => ({
            url: `/jobs/${state.slug}/${city.slug}/${x.r.slug}/`,
            text: `${x.r.name} jobs in ${city.name}`,
          }))

        writePage(
          crUrl,
          renderLayout({
            baseUrl,
            title: `${crCounts.uniqueListings} ${role.name} ${jobNoun} in ${city.name} | Castallio One`,
            desc: `Explore ${plural(crCounts.uniqueListings, `active ${role.name} listing`)} in ${city.name}, ${state.name} currently open on Castallio One.`,
            urlPath: crUrl,
            noindex: false,
            crumbs: [
              { name: 'Home', url: '/' },
              { name: 'Jobs', url: '/jobs/' },
              { name: state.name, url: stateUrl },
              { name: city.name, url: cityUrl },
              { name: `${role.name} Jobs`, url: crUrl },
            ],
            h1: `${role.name} Jobs in ${city.name}`,
            introHtml: `Showing <strong>${plural(crCounts.uniqueListings, `active ${role.name} listing`)}</strong> (${plural(crCounts.totalPositions, 'opening')}) in ${esc(city.name)}, ${esc(state.name)} currently published on Castallio One.`,
            bodyHtml: `
              ${renderSalarySummary(crJobs, `${role.name} in ${city.name}`)}
              <ul class="jobs">${crJobs.slice(0, 30).map(renderJobCard).join('')}</ul>
              ${relatedRolesInCity.length ? `<h2>Other Active Roles in ${esc(city.name)}</h2>${renderChips(relatedRolesInCity)}` : ''}
              <h2>Related Directories</h2>
              ${renderChips([
                { url: `/jobs/role/${role.slug}/`, text: `${role.name} jobs in India` },
                { url: cityUrl, text: `All AEC jobs in ${city.name}` },
                { url: stateUrl, text: `AEC jobs in ${state.name}` },
                { url: `/hire/${role.slug}/`, text: `Hire ${role.name}s` },
                { url: '/blog', text: 'AEC Career & Interview Guides' },
              ])}
            `,
            extraLd: [buildCollectionLd(baseUrl, `${role.name} Jobs in ${city.name}`, crUrl, crJobs)],
            lastModified: crLastMod,
          }),
          true,
          crLastMod
        )
      }
    }
  }

  // 5. Individual Active Job Pages (WITH JobPosting JSON-LD)
  for (const job of activeJobs) {
    const locLabel =
      job.primaryCity && job.primaryState
        ? `${job.primaryCity}, ${job.primaryState}`
        : job.locations.primary.isRemote
        ? 'Remote (India)'
        : job.locations.primary.rawInput

    const crumbs = [
      { name: 'Home', url: '/' },
      { name: 'Jobs', url: '/jobs/' },
    ]
    if (job.primaryState && job.primaryStateSlug) {
      crumbs.push({ name: job.primaryState, url: `/jobs/${job.primaryStateSlug}/` })
    }
    if (job.primaryCity && job.primaryStateSlug && job.primaryCitySlug) {
      crumbs.push({
        name: job.primaryCity,
        url: `/jobs/${job.primaryStateSlug}/${job.primaryCitySlug}/`,
      })
    }
    crumbs.push({ name: job.originalTitle, url: job.canonicalJobPath })

    const descParagraphs = [
      job.description,
      job.responsibilities ? `Key Responsibilities:\n${job.responsibilities}` : '',
      job.technicalRequirements ? `Requirements:\n${job.technicalRequirements}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
      .split(/\n+/)
      .filter(Boolean)
      .map((p) => `<p>${esc(p)}</p>`)
      .join('')

    const relatedLinks = []
    if (job.classification.primaryRole && job.primaryStateSlug && job.primaryCitySlug) {
      relatedLinks.push({
        url: `/jobs/${job.primaryStateSlug}/${job.primaryCitySlug}/${job.classification.primaryRole.slug}/`,
        text: `More ${job.classification.primaryRole.name} jobs in ${job.primaryCity}`,
      })
    }
    if (job.classification.primaryRole) {
      relatedLinks.push({
        url: `/jobs/role/${job.classification.primaryRole.slug}/`,
        text: `${job.classification.primaryRole.name} jobs in India`,
      })
    }
    if (job.classification.primaryDiscipline) {
      relatedLinks.push({
        url: `/jobs/discipline/${job.classification.primaryDiscipline.slug}/`,
        text: `${job.classification.primaryDiscipline.shortName} jobs`,
      })
    }

    writePage(
      job.canonicalJobPath,
      renderLayout({
        baseUrl,
        title: `${job.originalTitle} — ${job.companyName}${job.primaryCity ? `, ${job.primaryCity}` : ''} | Castallio One`,
        desc: `${job.originalTitle} at ${job.companyName} in ${locLabel}.${job.salary.publicDisplay ? ` Compensation: ${job.salary.publicDisplay}.` : ''} Read full requirements and apply on Castallio One.`,
        urlPath: job.canonicalJobPath,
        noindex: false,
        crumbs,
        h1: job.originalTitle,
        introHtml: `<strong>${esc(job.companyName)}</strong> · ${esc(locLabel)} · ${esc(job.classification.workArrangement.label)}${job.salary.publicDisplay ? ` · ${esc(job.salary.publicDisplay)}` : ''}${job.datePosted ? ` · Posted ${esc(job.datePosted)}` : ''}`,
        bodyHtml: `
          <h2>Job Description</h2>
          ${descParagraphs}
          <p><a class="btn" href="/jobs/${esc(job.id)}">Continue to Apply on Castallio One</a></p>
          ${relatedLinks.length ? `<h2>Related Directories</h2>${renderChips(relatedLinks)}` : ''}
        `,
        extraLd: [buildJobPostingLd(baseUrl, job)],
        lastModified: job.lastModified,
      }),
      true,
      job.lastModified
    )
  }

  // 6. Retained Closed / Expired Job Archive Pages (NO JobPosting markup, NOINDEX, NOT in sitemap!)
  for (const job of retainedClosedOrExpired) {
    writePage(
      job.canonicalJobPath,
      renderLayout({
        baseUrl,
        title: `${job.originalTitle} (Closed) | Castallio One`,
        desc: `This ${job.originalTitle} listing on Castallio One is no longer accepting applications.`,
        urlPath: job.canonicalJobPath,
        noindex: true,
        crumbs: [
          { name: 'Home', url: '/' },
          { name: 'Jobs', url: '/jobs/' },
          { name: `${job.originalTitle} (Closed)`, url: job.canonicalJobPath },
        ],
        h1: job.originalTitle,
        introHtml: `<strong>${esc(job.companyName)}</strong>`,
        bodyHtml: `
          <div class="notice-closed">This vacancy is ${job.authenticity.isClosed ? 'closed' : 'expired'} and is no longer accepting applications.</div>
          <p><a class="btn" href="/jobs/">Browse Active AEC Openings</a></p>
        `,
        extraLd: [],
        lastModified: job.lastModified,
      }),
      false,
      job.lastModified
    )
  }

  // 7. Write job sitemap (`sitemap-1.xml`) & sitemap index (`sitemap-index.xml`)
  const sitemapXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `  <url><loc>${esc(baseUrl)}/</loc><lastmod>${referenceNow.toISOString().slice(0, 10)}</lastmod></url>\n` +
    `  <url><loc>${esc(baseUrl)}/hire/</loc><lastmod>${referenceNow.toISOString().slice(0, 10)}</lastmod></url>\n` +
    sitemapEntries
      .map((u) => `  <url><loc>${esc(u.loc)}</loc><lastmod>${esc(u.lastmod)}</lastmod></url>`)
      .join('\n') +
    '\n</urlset>\n'

  fs.writeFileSync(path.join(outDir, 'sitemap-1.xml'), sitemapXml, 'utf8')
  if (distSeoDir) {
    fs.writeFileSync(path.join(distSeoDir, 'sitemap-1.xml'), sitemapXml, 'utf8')
  }

  const sitemapIndexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap>
    <loc>${esc(baseUrl)}/sitemap-1.xml</loc>
    <lastmod>${hubLastMod || referenceNow.toISOString().slice(0, 10)}</lastmod>
  </sitemap>
  <sitemap>
    <loc>${esc(baseUrl)}/sitemap-blogs.xml</loc>
    <lastmod>${referenceNow.toISOString().slice(0, 10)}</lastmod>
  </sitemap>
</sitemapindex>
`
  fs.writeFileSync(path.join(outDir, 'sitemap-index.xml'), sitemapIndexXml, 'utf8')
  if (distSeoDir) {
    fs.writeFileSync(path.join(distSeoDir, 'sitemap-index.xml'), sitemapIndexXml, 'utf8')
  }

  return {
    activeCount: activeJobs.length,
    uniqueListings: overallCounts.uniqueListings,
    totalPositions: overallCounts.totalPositions,
    closedArchivedCount: retainedClosedOrExpired.length,
    sitemapCount: sitemapEntries.length,
    generatedPages,
    idx,
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = generatePages()
  console.log(
    `✅ Generated ${result.generatedPages.size} static job pages (${result.uniqueListings} active listings, ${result.closedArchivedCount} closed archive pages, ${result.sitemapCount} sitemap URLs).`
  )
}
