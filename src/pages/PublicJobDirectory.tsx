import { useEffect, useMemo, useState, type FC } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { usePublicJobs } from '../hooks/usePublicJobs'
import { useSchema } from '../hooks/useSchema'
import {
  computeInventoryCounts,
  getCityBySlugs,
  getDisciplineBySlug,
  getLocationDataset,
  getMetroRegionBySlug,
  getRoleBySlug,
  getStateBySlug,
  getTaxonomy,
  SITE_BASE_URL,
  type NormalizedJobRecord,
} from '../lib/normalization'
import { trackAnalyticsEvent } from '../lib/analytics'
import './PublicJobDirectory.css'

const PAGE_SIZE = 15

interface DirectoryRouteContext {
  kind: 'search' | 'hub' | 'discipline' | 'role' | 'state' | 'city' | 'cityRole' | 'invalid'
  valid: boolean
  invalidReason?: string
  canonicalPath: string
  title: string
  h1: string
  description: string
  stateName?: string
  stateSlug?: string
  cityName?: string
  citySlug?: string
  roleName?: string
  roleSlug?: string
  disciplineName?: string
  disciplineSlug?: string
}

export const PublicJobDirectory: FC = () => {
  const params = useParams<{
    discipline?: string
    role?: string
    state?: string
    city?: string
  }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const { activeJobs, loading, error } = usePublicJobs({ limit: 300 })

  const queryParam = searchParams.get('q') || ''
  const cityParam = searchParams.get('city') || ''
  const metroParam = searchParams.get('metro') || ''
  const workModeParam = searchParams.get('workMode') || ''
  const pageRaw = searchParams.get('page')
  const parsedPage = pageRaw ? Number(pageRaw) : 1

  const [searchInput, setSearchInput] = useState(queryParam)
  const [cityInput, setCityInput] = useState(cityParam)

  const taxonomy = useMemo(() => getTaxonomy(), [])
  const locationDataset = useMemo(() => getLocationDataset(), [])

  const routeCtx = useMemo<DirectoryRouteContext>(() => {
    // 1. /jobs/discipline/:discipline
    if (params.discipline) {
      const disc = getDisciplineBySlug(params.discipline)
      if (!disc) {
        return {
          kind: 'invalid',
          valid: false,
          invalidReason: `Unknown AEC discipline "${params.discipline}".`,
          canonicalPath: '/jobs/',
          title: 'Directory Not Found | Castallio One',
          h1: 'Directory Not Found',
          description: 'The requested AEC job discipline directory does not exist.',
        }
      }
      return {
        kind: 'discipline',
        valid: true,
        canonicalPath: `/jobs/discipline/${disc.slug}/`,
        title: `${disc.name} Jobs in India | Castallio One`,
        h1: `${disc.name} Jobs`,
        description: `Browse active ${disc.name} listings on Castallio One across India.`,
        disciplineName: disc.name,
        disciplineSlug: disc.slug,
      }
    }

    // 2. /jobs/role/:role
    if (params.role && !params.state) {
      const role = getRoleBySlug(params.role)
      if (!role) {
        return {
          kind: 'invalid',
          valid: false,
          invalidReason: `Unknown occupation "${params.role}".`,
          canonicalPath: '/jobs/',
          title: 'Role Directory Not Found | Castallio One',
          h1: 'Role Directory Not Found',
          description: 'The requested AEC role directory does not exist.',
        }
      }
      return {
        kind: 'role',
        valid: true,
        canonicalPath: `/jobs/role/${role.slug}/`,
        title: `${role.name} Jobs in India | Castallio One`,
        h1: `${role.name} Jobs in India`,
        description: `Explore active ${role.name} listings currently open on Castallio One across India.`,
        roleName: role.name,
        roleSlug: role.slug,
      }
    }

    // 3. /jobs/:state/:city/:role
    if (params.state && params.city && params.role) {
      const city = getCityBySlugs(params.state, params.city)
      const role = getRoleBySlug(params.role)
      if (!city || !role) {
        return {
          kind: 'invalid',
          valid: false,
          invalidReason: !city
            ? `"${params.city}" is not a verified city under "${params.state}".`
            : `Unknown occupation "${params.role}".`,
          canonicalPath: '/jobs/',
          title: 'Page Not Found | Castallio One',
          h1: 'Job Directory Not Found',
          description: 'The requested state, city, and role combination is not valid.',
        }
      }
      return {
        kind: 'cityRole',
        valid: true,
        canonicalPath: `/jobs/${city.stateSlug}/${city.slug}/${role.slug}/`,
        title: `${role.name} Jobs in ${city.name} | Castallio One`,
        h1: `${role.name} Jobs in ${city.name}`,
        description: `Active ${role.name} listings in ${city.name}, ${city.stateName} on Castallio One.`,
        stateName: city.stateName,
        stateSlug: city.stateSlug,
        cityName: city.name,
        citySlug: city.slug,
        roleName: role.name,
        roleSlug: role.slug,
      }
    }

    // 4. /jobs/:state/:city
    if (params.state && params.city) {
      const city = getCityBySlugs(params.state, params.city)
      if (!city) {
        return {
          kind: 'invalid',
          valid: false,
          invalidReason: `"${params.city}" does not belong to state "${params.state}".`,
          canonicalPath: '/jobs/',
          title: 'City Directory Not Found | Castallio One',
          h1: 'City Directory Not Found',
          description: 'The requested state and city combination is not valid.',
        }
      }
      return {
        kind: 'city',
        valid: true,
        canonicalPath: `/jobs/${city.stateSlug}/${city.slug}/`,
        title: `AEC Jobs in ${city.name} | Castallio One`,
        h1: `AEC Jobs in ${city.name}`,
        description: `Explore architecture, engineering and construction openings in ${city.name}, ${city.stateName} on Castallio One.`,
        stateName: city.stateName,
        stateSlug: city.stateSlug,
        cityName: city.name,
        citySlug: city.slug,
      }
    }

    // 5. /jobs/:state
    if (params.state) {
      const state = getStateBySlug(params.state)
      if (!state) {
        return {
          kind: 'invalid',
          valid: false,
          invalidReason: `Unknown state "${params.state}".`,
          canonicalPath: '/jobs/',
          title: 'State Directory Not Found | Castallio One',
          h1: 'State Directory Not Found',
          description: 'The requested state directory does not exist.',
        }
      }
      return {
        kind: 'state',
        valid: true,
        canonicalPath: `/jobs/${state.slug}/`,
        title: `AEC Jobs in ${state.name} | Castallio One`,
        h1: `AEC Jobs in ${state.name}`,
        description: `Browse active AEC job listings in ${state.name} on Castallio One.`,
        stateName: state.name,
        stateSlug: state.slug,
      }
    }

    // 6. /find-jobs or /jobs/
    return {
      kind: queryParam || cityParam || metroParam || workModeParam ? 'search' : 'hub',
      valid: true,
      canonicalPath: '/jobs/',
      title: 'AEC Jobs Directory — Civil, Architecture, MEP, Management & BIM | Castallio One',
      h1: 'Architecture, Engineering & Construction Jobs',
      description:
        'Browse active AEC vacancies across Civil, Architecture, Interior Design, Mechanical, Electrical, MEP, Project Management, and BIM on Castallio One.',
    }
  }, [params, queryParam, cityParam, metroParam, workModeParam])

  const activeMetro = useMemo(
    () => (metroParam ? getMetroRegionBySlug(metroParam) : null),
    [metroParam]
  )

  // Filter active jobs according to route + query parameters
  const filteredJobs = useMemo<NormalizedJobRecord[]>(() => {
    if (!routeCtx.valid) return []

    return activeJobs.filter((job) => {
      if (routeCtx.disciplineSlug) {
        const matchesDisc = job.classification.disciplines.some(
          (d) => d.slug === routeCtx.disciplineSlug
        )
        if (!matchesDisc) return false
      }
      if (routeCtx.roleSlug) {
        const matchesRole =
          job.classification.primaryRole?.slug === routeCtx.roleSlug ||
          job.classification.secondaryRoles.some((r) => r.slug === routeCtx.roleSlug)
        if (!matchesRole) return false
      }
      if (routeCtx.stateSlug) {
        const matchesState = job.locations.verifiedCities.some(
          (c) => c.stateSlug === routeCtx.stateSlug
        )
        if (!matchesState) return false
      }
      if (routeCtx.citySlug) {
        const matchesCity = job.locations.verifiedCities.some(
          (c) => c.citySlug === routeCtx.citySlug && c.stateSlug === routeCtx.stateSlug
        )
        if (!matchesCity) return false
      }
      if (activeMetro) {
        const inMetro = job.locations.verifiedCities.some((c) =>
          activeMetro.citySlugs.includes(c.citySlug)
        )
        if (!inMetro) return false
      }
      if (workModeParam) {
        if (job.classification.workArrangement.label.toLowerCase() !== workModeParam.toLowerCase()) {
          return false
        }
      }
      if (queryParam.trim()) {
        const q = queryParam.toLowerCase().trim()
        const hay = `${job.originalTitle} ${job.companyName} ${job.classification.primaryRole?.name || ''} ${job.classification.disciplines.map((d) => d.name).join(' ')} ${job.skills.join(' ')}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (cityParam.trim()) {
        const cq = cityParam.toLowerCase().trim()
        const locHay = `${job.primaryCity || ''} ${job.primaryState || ''} ${job.locations.primary.rawInput}`.toLowerCase()
        if (!locHay.includes(cq)) return false
      }
      return true
    })
  }, [activeJobs, routeCtx, activeMetro, workModeParam, queryParam, cityParam])

  const counts = useMemo(() => computeInventoryCounts(filteredJobs), [filteredJobs])
  const totalPages = Math.max(1, Math.ceil(filteredJobs.length / PAGE_SIZE))
  const isInvalidPage =
    Boolean(pageRaw) && (!Number.isInteger(parsedPage) || parsedPage < 1 || parsedPage > totalPages)
  const currentPage = isInvalidPage ? 1 : parsedPage
  const pageJobs = useMemo(
    () => filteredJobs.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filteredJobs, currentPage]
  )

  // Indexability policy:
  // - Never index invalid paths, invalid pagination, or arbitrary facet/search filter URLs
  // - Never emit JobPosting JSON-LD on directory pages
  const hasFacetParams = Boolean(queryParam || cityParam || metroParam || workModeParam || currentPage > 1)
  const isIndexable = routeCtx.valid && !isInvalidPage && !hasFacetParams && filteredJobs.length > 0

  const dynamicTitle = useMemo(() => {
    if (!routeCtx.valid || isInvalidPage) return 'Page Not Found | Castallio One'
    if (routeCtx.kind === 'cityRole' && counts.uniqueListings > 0) {
      const noun = counts.uniqueListings === 1 ? 'Job' : 'Jobs'
      return `${counts.uniqueListings} ${routeCtx.roleName} ${noun} in ${routeCtx.cityName} | Castallio One`
    }
    return routeCtx.title
  }, [routeCtx, isInvalidPage, counts.uniqueListings])

  const directorySchema = useMemo(() => {
    if (!routeCtx.valid || isInvalidPage) return null
    const canonical = `${SITE_BASE_URL}${routeCtx.canonicalPath}`
    const crumbs: Array<{ name: string; item: string }> = [
      { name: 'Home', item: `${SITE_BASE_URL}/` },
      { name: 'Jobs', item: `${SITE_BASE_URL}/jobs/` },
    ]
    if (routeCtx.stateName && routeCtx.stateSlug) {
      crumbs.push({ name: routeCtx.stateName, item: `${SITE_BASE_URL}/jobs/${routeCtx.stateSlug}/` })
    }
    if (routeCtx.cityName && routeCtx.stateSlug && routeCtx.citySlug) {
      crumbs.push({
        name: routeCtx.cityName,
        item: `${SITE_BASE_URL}/jobs/${routeCtx.stateSlug}/${routeCtx.citySlug}/`,
      })
    }
    if (routeCtx.roleName) {
      crumbs.push({ name: `${routeCtx.roleName} Jobs`, item: canonical })
    } else if (routeCtx.disciplineName) {
      crumbs.push({ name: routeCtx.disciplineName, item: canonical })
    }

    return [
      {
        '@type': 'CollectionPage',
        name: routeCtx.h1,
        url: canonical,
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: counts.uniqueListings,
          itemListElement: pageJobs.map((j, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            url: `${SITE_BASE_URL}${j.canonicalJobPath}`,
          })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: crumbs.map((c, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          name: c.name,
          item: c.item,
        })),
      },
    ]
  }, [routeCtx, isInvalidPage, counts.uniqueListings, pageJobs])

  useSchema(directorySchema, 'job-directory-schema', {
    title: dynamicTitle,
    description: routeCtx.description,
    canonicalUrl: `${SITE_BASE_URL}${routeCtx.canonicalPath}`,
    robots: isIndexable ? 'index, follow' : 'noindex, follow',
    ogType: 'website',
  })

  useEffect(() => {
    if (!loading && routeCtx.valid) {
      trackAnalyticsEvent('job_directory_view', {
        directory_kind: routeCtx.kind,
        discipline: routeCtx.disciplineSlug || 'all',
        role: routeCtx.roleSlug || 'all',
        city: routeCtx.citySlug || cityParam || 'all',
        results_count: counts.uniqueListings,
      })
    }
  }, [loading, routeCtx, cityParam, counts.uniqueListings])

  const applyFilters = (next: { q?: string; city?: string; workMode?: string; metro?: string }) => {
    const sp = new URLSearchParams(searchParams)
    if (next.q !== undefined) {
      if (next.q.trim()) sp.set('q', next.q.trim())
      else sp.delete('q')
    }
    if (next.city !== undefined) {
      if (next.city.trim()) sp.set('city', next.city.trim())
      else sp.delete('city')
    }
    if (next.workMode !== undefined) {
      if (next.workMode) sp.set('workMode', next.workMode)
      else sp.delete('workMode')
    }
    if (next.metro !== undefined) {
      if (next.metro) sp.set('metro', next.metro)
      else sp.delete('metro')
    }
    sp.delete('page')
    setSearchParams(sp)
  }

  return (
    <div className="pjd-page">
      <header className="pjd-header">
        <div className="pjd-container pjd-header-inner">
          <Link to="/" className="pjd-brand">
            <img src="/app_icon.png" alt="Castallio One" className="pjd-brand-icon" />
            <span>Castallio One</span>
          </Link>
          <nav className="pjd-nav" aria-label="Primary navigation">
            <Link to="/jobs/">All Jobs</Link>
            <Link to="/hire/">Hire Talent</Link>
            <Link to="/blog">Career Guides</Link>
            <Link to="/signin" className="pjd-btn-sm">
              Sign In
            </Link>
          </nav>
        </div>
      </header>

      <main className="pjd-container pjd-main">
        {!routeCtx.valid || isInvalidPage ? (
          <section className="pjd-not-found" aria-labelledby="pjd-404-title">
            <h1 id="pjd-404-title">Directory Page Not Found (404)</h1>
            <p>
              {isInvalidPage
                ? `Page ${pageRaw} does not exist for this directory.`
                : routeCtx.invalidReason}
            </p>
            <div className="pjd-actions">
              <Link to="/jobs/" className="pjd-btn-primary">
                Browse Active AEC Jobs
              </Link>
              <Link to="/" className="pjd-btn-secondary">
                Return to Homepage
              </Link>
            </div>
          </section>
        ) : (
          <>
            <nav className="pjd-crumbs" aria-label="Breadcrumb">
              <Link to="/">Home</Link>
              <span>/</span>
              <Link to="/jobs/">Jobs</Link>
              {routeCtx.stateName && routeCtx.stateSlug && (
                <>
                  <span>/</span>
                  <Link to={`/jobs/${routeCtx.stateSlug}/`}>{routeCtx.stateName}</Link>
                </>
              )}
              {routeCtx.cityName && routeCtx.stateSlug && routeCtx.citySlug && (
                <>
                  <span>/</span>
                  <Link to={`/jobs/${routeCtx.stateSlug}/${routeCtx.citySlug}/`}>
                    {routeCtx.cityName}
                  </Link>
                </>
              )}
              {(routeCtx.roleName || routeCtx.disciplineName) && (
                <>
                  <span>/</span>
                  <span>{routeCtx.roleName || routeCtx.disciplineName}</span>
                </>
              )}
            </nav>

            <section className="pjd-hero">
              <h1>{routeCtx.h1}</h1>
              <p className="pjd-lead">
                {loading
                  ? 'Checking active platform inventory...'
                  : counts.uniqueListings > 0
                  ? `Showing ${counts.uniqueListings} active ${
                      counts.uniqueListings === 1 ? 'listing' : 'listings'
                    } (${counts.totalPositions} total advertised ${
                      counts.totalPositions === 1 ? 'opening' : 'openings'
                    }) currently published on Castallio One.`
                  : `There are currently no active listings on Castallio One matching this view.`}
              </p>
              {activeMetro && (
                <p className="pjd-scope-banner" role="note">
                  <strong>{activeMetro.name}:</strong> {activeMetro.scopeLabel}
                </p>
              )}
            </section>

            {/* Search & Faceted Filters (facets stay noindex) */}
            <section className="pjd-filters" aria-label="Filter job listings">
              <form
                className="pjd-filter-row"
                onSubmit={(e) => {
                  e.preventDefault()
                  applyFilters({ q: searchInput, city: cityInput })
                }}
              >
                <input
                  type="text"
                  className="pjd-input"
                  aria-label="Filter by role, discipline, or skill"
                  placeholder="Role or skill (e.g. Site Engineer, HVAC, Architect)"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
                <input
                  type="text"
                  className="pjd-input"
                  aria-label="Filter by city"
                  placeholder="City (Mumbai, Navi Mumbai, Thane, Pune...)"
                  value={cityInput}
                  onChange={(e) => setCityInput(e.target.value)}
                />
                <select
                  className="pjd-select"
                  aria-label="Work arrangement"
                  value={workModeParam}
                  onChange={(e) => applyFilters({ workMode: e.target.value })}
                >
                  <option value="">All Work Modes</option>
                  <option value="On-site">On-site</option>
                  <option value="Hybrid">Hybrid</option>
                  <option value="Remote">Remote</option>
                </select>
                <select
                  className="pjd-select"
                  aria-label="Metropolitan region scope"
                  value={metroParam}
                  onChange={(e) => applyFilters({ metro: e.target.value })}
                >
                  <option value="">Exact City Scope</option>
                  {locationDataset.metroRegions.map((m) => (
                    <option key={m.id} value={m.slug}>
                      {m.name} (Metro Scope)
                    </option>
                  ))}
                </select>
                <button type="submit" className="pjd-btn-primary">
                  Filter
                </button>
              </form>
            </section>

            {error && (
              <p className="pjd-error" role="alert">
                Unable to load listings right now: {error}
              </p>
            )}

            {loading ? (
              <div className="pjd-list">
                {[0, 1, 2].map((n) => (
                  <div key={n} className="pjd-card pjd-skeleton" />
                ))}
              </div>
            ) : pageJobs.length > 0 ? (
              <ul className="pjd-list">
                {pageJobs.map((job) => (
                  <li key={job.id} className="pjd-card">
                    <div className="pjd-card-top">
                      <span className="pjd-badge">
                        {job.classification.primaryDiscipline?.shortName || 'AEC'}
                      </span>
                      <span className="pjd-badge pjd-badge-muted">
                        {job.classification.workArrangement.label}
                      </span>
                      {job.numberOfOpenings > 1 && (
                        <span className="pjd-badge pjd-badge-muted">
                          {job.numberOfOpenings} openings
                        </span>
                      )}
                    </div>
                    <h2>
                      <Link to={`/jobs/${job.id}`}>{job.originalTitle}</Link>
                    </h2>
                    <p className="pjd-company">
                      {job.companyName}
                      {job.isEmployerVerified ? ' · Verified Employer' : ''}
                    </p>
                    <p className="pjd-meta">
                      <span>
                        {job.primaryCity && job.primaryState
                          ? `${job.primaryCity}, ${job.primaryState}`
                          : job.locations.primary.isRemote
                          ? 'Remote (India)'
                          : job.locations.primary.rawInput}
                      </span>
                      {job.experience && <span>· Exp: {job.experience}</span>}
                      {job.salary.publicDisplay && <span>· {job.salary.publicDisplay}</span>}
                      {job.datePosted && <span>· Posted {job.datePosted}</span>}
                    </p>
                    <div className="pjd-card-actions">
                      <Link to={`/jobs/${job.id}`} className="pjd-link">
                        View full job details &amp; apply →
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <section className="pjd-empty">
                <h2>No Active Listings Right Now</h2>
                <p>
                  There are currently no active listings on Castallio One matching this exact view.
                  Explore related disciplines or cities below, or create a free profile to stay
                  ready as employers publish new roles.
                </p>
                <div className="pjd-actions">
                  <Link to="/jobs/" className="pjd-btn-primary">
                    Browse All Active Jobs
                  </Link>
                  <Link to="/blog" className="pjd-btn-secondary">
                    Read AEC Career Guides
                  </Link>
                </div>
              </section>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <nav className="pjd-pagination" aria-label="Pagination">
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                  <button
                    key={p}
                    type="button"
                    className={`pjd-page-btn ${p === currentPage ? 'active' : ''}`}
                    onClick={() => {
                      const sp = new URLSearchParams(searchParams)
                      sp.set('page', String(p))
                      setSearchParams(sp)
                    }}
                  >
                    {p}
                  </button>
                ))}
              </nav>
            )}

            {/* Related Internal Navigation */}
            <aside className="pjd-related" aria-label="Related AEC directories">
              <h2>Explore AEC Disciplines</h2>
              <ul className="pjd-chips">
                {taxonomy.disciplines.map((d) => (
                  <li key={d.id}>
                    <Link to={`/jobs/discipline/${d.slug}/`} className="pjd-chip">
                      {d.shortName}
                    </Link>
                  </li>
                ))}
              </ul>
            </aside>
          </>
        )}
      </main>
    </div>
  )
}

export default PublicJobDirectory
