import { useEffect, useMemo, useState, type FC, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { usePublicJobs } from '../hooks/usePublicJobs'
import { useSchema } from '../hooks/useSchema'
import { fetchBlogPosts, formatBlogDate, type BlogPost } from '../lib/blogService'
import { getTaxonomy, SITE_BASE_URL } from '../lib/normalization'
import { trackAnalyticsEvent } from '../lib/analytics'
import { resolveUserRole } from '../lib/roleService'
import { checkUserProfile } from '../lib/companyService'
import { checkTalentProfile } from '../lib/talentService'
import './PublicHome.css'

const PLAY_STORE_URL =
  'https://play.google.com/store/apps/details?id=com.castallioone.app&pcampaignid=web_share'

const FEATURED_CITIES = [
  { name: 'Mumbai', stateSlug: 'maharashtra', citySlug: 'mumbai' },
  { name: 'Pune', stateSlug: 'maharashtra', citySlug: 'pune' },
  { name: 'Bengaluru', stateSlug: 'karnataka', citySlug: 'bengaluru' },
  { name: 'Hyderabad', stateSlug: 'telangana', citySlug: 'hyderabad' },
  { name: 'Chennai', stateSlug: 'tamil-nadu', citySlug: 'chennai' },
  { name: 'Ahmedabad', stateSlug: 'gujarat', citySlug: 'ahmedabad' },
  { name: 'New Delhi', stateSlug: 'delhi', citySlug: 'new-delhi' },
  { name: 'Noida', stateSlug: 'uttar-pradesh', citySlug: 'noida' },
  { name: 'Gurugram', stateSlug: 'haryana', citySlug: 'gurugram' },
  { name: 'Kochi', stateSlug: 'kerala', citySlug: 'kochi' },
]

const FEATURED_ROLES = [
  { name: 'Civil Engineer', slug: 'civil-engineer' },
  { name: 'Site Engineer', slug: 'site-engineer' },
  { name: 'Structural Engineer', slug: 'structural-engineer' },
  { name: 'Architect', slug: 'architect' },
  { name: 'Interior Designer', slug: 'interior-designer' },
  { name: 'Mechanical Engineer', slug: 'mechanical-engineer' },
  { name: 'HVAC Engineer', slug: 'hvac-engineer' },
  { name: 'Electrical Engineer', slug: 'electrical-engineer' },
  { name: 'MEP Coordinator', slug: 'mep-coordinator' },
  { name: 'Construction Project Manager', slug: 'construction-project-manager' },
  { name: 'Quantity Surveyor', slug: 'quantity-surveyor' },
  { name: 'Planning Engineer', slug: 'planning-engineer' },
  { name: 'BIM Coordinator', slug: 'bim-coordinator' },
  { name: 'BIM Modeler', slug: 'bim-modeler' },
]

export const PublicHome: FC = () => {
  const navigate = useNavigate()
  const { user, loading: authLoading } = useAuth()
  const { activeJobs, counts, loading: jobsLoading } = usePublicJobs({ limit: 100 })
  const [recentBlogs, setRecentBlogs] = useState<BlogPost[]>([])
  const [roleQuery, setRoleQuery] = useState('')
  const [cityQuery, setCityQuery] = useState('')
  const [dashboardPath, setDashboardPath] = useState<string>('/talent/dashboard')

  // Handle OAuth return callback cleanly without blocking anonymous homepage visitors
  useEffect(() => {
    if (authLoading || !user) return
    let isMounted = true

    const handlePostAuthState = async () => {
      const role = await resolveUserRole(user.id, user.user_metadata?.role)
      if (!isMounted) return
      setDashboardPath(role === 'employers' ? '/employer/dashboard' : '/talent/dashboard')

      const oauthIntent = localStorage.getItem('castallio_oauth_intent')
      const postAuthRedirect = sessionStorage.getItem('castallio_post_auth_redirect')
      const returnTo = sessionStorage.getItem('castallio_return_to')
      const hasOAuthCallback =
        Boolean(oauthIntent) ||
        Boolean(postAuthRedirect) ||
        window.location.search.includes('code=') ||
        window.location.hash.includes('access_token=') ||
        window.location.hash === '#'

      if (!hasOAuthCallback && !returnTo) return

      localStorage.removeItem('castallio_oauth_intent')
      sessionStorage.removeItem('castallio_post_auth_redirect')

      if (role === 'employers') {
        const { exists, needsOnboarding } = await checkUserProfile(user.id)
        if (!isMounted) return
        if (!exists || needsOnboarding) {
          navigate('/company-setup', { replace: true })
          return
        }
        if (returnTo) {
          sessionStorage.removeItem('castallio_return_to')
          navigate(returnTo, { replace: true })
        } else {
          navigate('/employer/dashboard', { replace: true })
        }
      } else {
        const { exists, needsOnboarding } = await checkTalentProfile(user.id)
        if (!isMounted) return
        if (!exists || needsOnboarding) {
          navigate('/talent-setup', { replace: true })
          return
        }
        if (returnTo) {
          sessionStorage.removeItem('castallio_return_to')
          navigate(returnTo, { replace: true })
        } else {
          navigate('/talent/dashboard', { replace: true })
        }
      }
    }

    void handlePostAuthState()
    return () => {
      isMounted = false
    }
  }, [authLoading, user, navigate])

  useEffect(() => {
    let isMounted = true
    fetchBlogPosts()
      .then((posts) => {
        if (isMounted) setRecentBlogs(posts.slice(0, 4))
      })
      .catch(() => {
        // Non-blocking blog preview
      })
    return () => {
      isMounted = false
    }
  }, [])

  const taxonomy = useMemo(() => getTaxonomy(), [])

  const disciplineCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const job of activeJobs) {
      for (const d of job.classification.disciplines) {
        map.set(d.slug, (map.get(d.slug) || 0) + 1)
      }
    }
    return map
  }, [activeJobs])

  const homepageSchema = useMemo(
    () => [
      {
        '@type': 'Organization',
        '@id': `${SITE_BASE_URL}/#organization`,
        name: 'Castallio One',
        url: `${SITE_BASE_URL}/`,
        logo: `${SITE_BASE_URL}/favicon-512x512.png`,
        description:
          'Castallio One is a multidisciplinary Architecture, Engineering & Construction (AEC) hiring platform serving civil, architecture, interior design, mechanical, electrical, MEP, project management, and BIM professionals.',
        sameAs: ['https://www.linkedin.com/company/castallio-one'],
      },
      {
        '@type': 'WebSite',
        '@id': `${SITE_BASE_URL}/#website`,
        url: `${SITE_BASE_URL}/`,
        name: 'Castallio One',
        publisher: { '@id': `${SITE_BASE_URL}/#organization` },
        potentialAction: {
          '@type': 'SearchAction',
          target: {
            '@type': 'EntryPoint',
            urlTemplate: `${SITE_BASE_URL}/find-jobs?q={search_term_string}`,
          },
          'query-input': 'required name=search_term_string',
        },
      },
    ],
    []
  )

  useSchema(homepageSchema, 'homepage-schema', {
    title: 'Castallio One | Jobs in Architecture, Engineering & Construction',
    description:
      'Explore civil, mechanical, electrical, architecture, interior design, project management, BIM and construction job opportunities across India on Castallio One.',
    canonicalUrl: `${SITE_BASE_URL}/`,
    ogType: 'website',
    robots: 'index, follow',
  })

  const handleSearchSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const params = new URLSearchParams()
    if (roleQuery.trim()) params.set('q', roleQuery.trim())
    if (cityQuery.trim()) params.set('city', cityQuery.trim())
    const qs = params.toString()
    navigate(qs ? `/find-jobs?${qs}` : '/find-jobs')
  }

  return (
    <div className="ph-page">
      <header className="ph-header">
        <div className="ph-header-inner">
          <Link to="/" className="ph-brand" aria-label="Castallio One Home">
            <img src="/app_icon.png" alt="Castallio One" className="ph-brand-icon" />
            <span className="ph-brand-name">Castallio One</span>
          </Link>

          <nav className="ph-nav" aria-label="Primary navigation">
            <Link to="/jobs/" className="ph-nav-link">
              Find Jobs
            </Link>
            <Link to="/hire/" className="ph-nav-link">
              Hire Talent
            </Link>
            <Link to="/blog" className="ph-nav-link">
              Career Guides
            </Link>
            {user ? (
              <Link to={dashboardPath} className="ph-btn-primary ph-btn-sm">
                Dashboard
              </Link>
            ) : (
              <div className="ph-auth-actions">
                <Link to="/signin" className="ph-nav-link">
                  Sign In
                </Link>
                <Link to="/signup" className="ph-btn-primary ph-btn-sm">
                  Create Profile
                </Link>
              </div>
            )}
          </nav>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="ph-hero" aria-labelledby="ph-hero-heading">
          <div className="ph-container">
            <p className="ph-eyebrow">MULTIDISCIPLINARY AEC HIRING PLATFORM</p>
            <h1 id="ph-hero-heading" className="ph-hero-title">
              Jobs in Architecture, Engineering &amp; Construction
            </h1>
            <p className="ph-hero-subtitle">
              Explore civil, mechanical, electrical, architecture, interior design, project
              management, BIM and construction opportunities.
            </p>

            <form
              className="ph-search-form"
              role="search"
              aria-label="Search AEC jobs by role and city"
              onSubmit={handleSearchSubmit}
            >
              <label className="ph-sr-only" htmlFor="ph-role-input">
                Role, discipline, or software skill
              </label>
              <input
                id="ph-role-input"
                type="text"
                className="ph-search-input"
                placeholder="Role or discipline (e.g. Civil Site Engineer, Architect, HVAC, Electrical)"
                value={roleQuery}
                onChange={(e) => setRoleQuery(e.target.value)}
              />
              <label className="ph-sr-only" htmlFor="ph-city-input">
                City or location
              </label>
              <input
                id="ph-city-input"
                type="text"
                className="ph-search-input"
                placeholder="City (e.g. Mumbai, Pune, Bengaluru, Hyderabad)"
                value={cityQuery}
                onChange={(e) => setCityQuery(e.target.value)}
              />
              <button type="submit" className="ph-btn-primary">
                Find Jobs
              </button>
            </form>

            <div className="ph-hero-ctas">
              <Link to="/jobs/" className="ph-btn-primary">
                Find Jobs
              </Link>
              <Link to="/hire/" className="ph-btn-secondary">
                Hire Talent
              </Link>
              <a
                href={PLAY_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="ph-btn-outline"
                onClick={() => trackAnalyticsEvent('app_store_click', { source: 'homepage_hero' })}
              >
                Get Android App
              </a>
            </div>
          </div>
        </section>

        {/* Disciplines Grid */}
        <section className="ph-section" aria-labelledby="ph-disciplines-heading">
          <div className="ph-container">
            <div className="ph-section-head">
              <div>
                <h2 id="ph-disciplines-heading">Browse by AEC Discipline</h2>
                <p>
                  One shared platform across design, site execution, building services, management,
                  and digital delivery.
                </p>
              </div>
              <Link to="/jobs/" className="ph-text-link">
                View all directories →
              </Link>
            </div>

            <div className="ph-discipline-grid">
              {taxonomy.disciplines.map((disc) => {
                const liveCount = disciplineCounts.get(disc.slug) || 0
                return (
                  <Link
                    key={disc.id}
                    to={`/jobs/discipline/${disc.slug}/`}
                    className="ph-discipline-card"
                  >
                    <div className="ph-discipline-top">
                      <h3>{disc.shortName}</h3>
                      <span className={`ph-count-pill ${liveCount > 0 ? 'has-live' : ''}`}>
                        {jobsLoading
                          ? 'Checking...'
                          : liveCount > 0
                          ? `${liveCount} active ${liveCount === 1 ? 'listing' : 'listings'}`
                          : 'Taxonomy open'}
                      </span>
                    </div>
                    <p>{disc.description}</p>
                  </Link>
                )
              })}
            </div>
          </div>
        </section>

        {/* Recent Active Jobs */}
        <section className="ph-section ph-section-alt" aria-labelledby="ph-recent-jobs-heading">
          <div className="ph-container">
            <div className="ph-section-head">
              <div>
                <h2 id="ph-recent-jobs-heading">Recent Active Listings on Castallio One</h2>
                <p>
                  {jobsLoading
                    ? 'Loading verified active listings...'
                    : counts.uniqueListings > 0
                    ? `Currently displaying ${counts.uniqueListings} active ${
                        counts.uniqueListings === 1 ? 'listing' : 'listings'
                      } (${counts.totalPositions} total advertised ${
                        counts.totalPositions === 1 ? 'opening' : 'openings'
                      }) on Castallio One.`
                    : 'No active listings are currently published on Castallio One. Create a profile or check back as employers post new roles.'}
                </p>
              </div>
              <Link to="/find-jobs" className="ph-text-link">
                Search all listings →
              </Link>
            </div>

            {jobsLoading ? (
              <div className="ph-jobs-grid">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="ph-job-card ph-skeleton" />
                ))}
              </div>
            ) : activeJobs.length > 0 ? (
              <div className="ph-jobs-grid">
                {activeJobs.slice(0, 6).map((job) => (
                  <article key={job.id} className="ph-job-card">
                    <div className="ph-job-meta-top">
                      <span className="ph-badge">
                        {job.classification.primaryDiscipline?.shortName || 'AEC'}
                      </span>
                      <span className="ph-badge ph-badge-muted">
                        {job.classification.workArrangement.label}
                      </span>
                    </div>
                    <h3 className="ph-job-title">
                      <Link to={`/jobs/${job.id}`}>{job.originalTitle}</Link>
                    </h3>
                    <p className="ph-job-company">
                      {job.companyName}
                      {job.isEmployerVerified ? ' · Verified Employer' : ''}
                    </p>
                    <p className="ph-job-location">
                      {job.primaryCity && job.primaryState
                        ? `${job.primaryCity}, ${job.primaryState}`
                        : job.locations.primary.isRemote
                        ? 'Remote (India)'
                        : job.locations.primary.rawInput}
                    </p>
                    <div className="ph-job-details">
                      {job.experience && <span>Exp: {job.experience}</span>}
                      {job.salary.publicDisplay && <span>{job.salary.publicDisplay}</span>}
                      {job.datePosted && <span>Posted {job.datePosted}</span>}
                    </div>
                    <div className="ph-job-card-footer">
                      <Link to={`/jobs/${job.id}`} className="ph-text-link">
                        Read full description →
                      </Link>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="ph-empty-box">
                <p>
                  No active vacancies match right now. Employers can post a role directly or
                  candidates can browse career preparation guides below.
                </p>
                <div className="ph-hero-ctas">
                  <Link to="/hire/" className="ph-btn-primary">
                    Post an AEC Role
                  </Link>
                  <Link to="/blog" className="ph-btn-secondary">
                    Explore Career Guides
                  </Link>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Explore Roles & Cities */}
        <section className="ph-section" aria-labelledby="ph-explore-heading">
          <div className="ph-container">
            <h2 id="ph-explore-heading">Explore Roles &amp; Cities</h2>
            <div className="ph-two-col">
              <div>
                <h3 className="ph-subhead">Popular AEC Occupations</h3>
                <ul className="ph-chip-list">
                  {FEATURED_ROLES.map((r) => (
                    <li key={r.slug}>
                      <Link to={`/jobs/role/${r.slug}/`} className="ph-chip">
                        {r.name} Jobs
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="ph-subhead">Major Construction &amp; Engineering Cities</h3>
                <ul className="ph-chip-list">
                  {FEATURED_CITIES.map((c) => (
                    <li key={c.citySlug}>
                      <Link to={`/jobs/${c.stateSlug}/${c.citySlug}/`} className="ph-chip">
                        AEC Jobs in {c.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* Employer Entry Point & Platform Standards */}
        <section className="ph-section ph-section-alt" aria-labelledby="ph-trust-heading">
          <div className="ph-container">
            <div className="ph-two-col">
              <div className="ph-callout-card">
                <h2 id="ph-trust-heading">Built for Transparent AEC Hiring</h2>
                <ul className="ph-trust-list">
                  <li>
                    <strong>Public Job Descriptions:</strong> Read complete role responsibilities,
                    locations, and requirements before creating an account.
                  </li>
                  <li>
                    <strong>Validated Locations &amp; Compensation:</strong> City-state mappings are
                    validated against Indian location records, and unverified salaries are omitted
                    from summaries until confirmed.
                  </li>
                  <li>
                    <strong>Active Freshness Controls:</strong> Closed and expired listings are
                    removed from active counts and clearly labelled.
                  </li>
                  <li>
                    <strong>No Candidate Registration Fees:</strong> Creating a profile and applying
                    to roles on Castallio One is free for professionals.
                  </li>
                </ul>
              </div>

              <div className="ph-callout-card ph-employer-card">
                <h2>Hiring AEC Engineers, Architects or Site Teams?</h2>
                <p>
                  Publish structured requisitions across civil, architecture, interior design,
                  mechanical, electrical, MEP, project management, and BIM — or submit an employer
                  enquiry to connect with our hiring team.
                </p>
                <div className="ph-hero-ctas" style={{ justifyContent: 'flex-start' }}>
                  <Link to="/hire/" className="ph-btn-primary">
                    Hire Talent
                  </Link>
                  <Link to="/signup?role=employers" className="ph-btn-secondary">
                    Create Employer Account
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Career Guides Preview */}
        {recentBlogs.length > 0 && (
          <section className="ph-section" aria-labelledby="ph-guides-heading">
            <div className="ph-container">
              <div className="ph-section-head">
                <div>
                  <h2 id="ph-guides-heading">AEC Career Resources &amp; Practical Guides</h2>
                  <p>
                    Portfolio checklists, role comparisons, and interview preparation across
                    architecture, engineering, and construction.
                  </p>
                </div>
                <Link to="/blog" className="ph-text-link">
                  Visit the Blog →
                </Link>
              </div>

              <div className="ph-blog-grid">
                {recentBlogs.map((post) => (
                  <article key={post.id} className="ph-blog-card">
                    <span className="ph-badge">{post.category}</span>
                    <h3>
                      <Link to={`/blog/${post.slug}`}>{post.title}</Link>
                    </h3>
                    <p>{post.excerpt.replace(/\*\*/g, '')}</p>
                    <div className="ph-blog-footer">
                      <span>{formatBlogDate(post.published_at)}</span>
                      <Link to={`/blog/${post.slug}`} className="ph-text-link">
                        Read guide →
                      </Link>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          </section>
        )}
      </main>

      <footer className="ph-footer">
        <div className="ph-container ph-footer-inner">
          <div>
            <strong>Castallio One</strong>
            <p>
              Multidisciplinary hiring platform for Architecture, Engineering &amp; Construction.
            </p>
          </div>
          <nav className="ph-footer-links" aria-label="Footer navigation">
            <Link to="/jobs/">Jobs Directory</Link>
            <Link to="/hire/">Hire Talent</Link>
            <Link to="/blog">Blog</Link>
            <a
              href={PLAY_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => trackAnalyticsEvent('app_store_click', { source: 'homepage_footer' })}
            >
              Android App
            </a>
            <Link to="/privacy">Privacy Policy</Link>
            <Link to="/terms">Terms</Link>
            <Link to="/app-privacy">App Privacy</Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}

export default PublicHome
