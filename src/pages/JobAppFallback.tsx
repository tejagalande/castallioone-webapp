import { useState, useEffect, useMemo, type FC, type FormEvent } from 'react'
import { useParams, useSearchParams, Link } from 'react-router-dom'
import { useSchema } from '../hooks/useSchema'
import { useAuth } from '../hooks/useAuth'
import {
  extractJobIdFromSlug,
  fetchPublicJobById,
  submitJobReport,
  type JobReportInput,
} from '../lib/publicJobsService'
import { SITE_BASE_URL, type NormalizedJobRecord } from '../lib/normalization'
import { trackAnalyticsEvent } from '../lib/analytics'
import './AppFallback.css'

const PLAY_STORE_URL =
  'https://play.google.com/store/apps/details?id=com.castallioone.app&pcampaignid=web_share'
const APP_SCHEME_PREFIX = 'castallioone://job'

export const JobAppFallback: FC = () => {
  const { id: paramId, jobId: paramJobId, slug: paramSlug } = useParams<{
    id?: string
    jobId?: string
    slug?: string
  }>()
  const [searchParams] = useSearchParams()
  const rawIdentifier =
    paramSlug ||
    paramId ||
    paramJobId ||
    searchParams.get('id') ||
    searchParams.get('job_id') ||
    searchParams.get('jobId') ||
    ''
  const resolvedJobId = extractJobIdFromSlug(rawIdentifier)

  const [job, setJob] = useState<NormalizedJobRecord | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [showReportForm, setShowReportForm] = useState<boolean>(false)
  const [reportReason, setReportReason] = useState<JobReportInput['reasonCode']>('expired_or_filled')
  const [reportDetails, setReportDetails] = useState<string>('')
  const [reportSubmitting, setReportSubmitting] = useState<boolean>(false)
  const [reportFeedback, setReportFeedback] = useState<string | null>(null)

  const { user } = useAuth()
  const userRole =
    localStorage.getItem('castallio_user_role') || user?.user_metadata?.role || 'talent'

  useEffect(() => {
    let isMounted = true

    async function loadJob() {
      if (!resolvedJobId) {
        setLoading(false)
        return
      }
      try {
        setLoading(true)
        const record = await fetchPublicJobById(resolvedJobId)
        if (isMounted) {
          setJob(record)
        }
      } catch (err) {
        console.error('Failed to load public job detail:', err)
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    void loadJob()
    return () => {
      isMounted = false
    }
  }, [resolvedJobId])

  useEffect(() => {
    if (!loading && job) {
      trackAnalyticsEvent(
        'job_detail_view',
        {
          job_id: job.id,
          discipline: job.classification.primaryDiscipline?.slug || 'aec',
          role: job.classification.primaryRole?.slug || 'unmapped',
          city: job.primaryCitySlug || 'unknown',
          job_status: job.authenticity.isActive ? 'active' : 'closed_or_expired',
        },
        `job_detail_view:${job.id}`
      )
    }
  }, [loading, job])

  const deepLinkUrl = job ? `${APP_SCHEME_PREFIX}/${job.id}` : 'castallioone://home'
  const isClosedOrExpired = Boolean(job && !job.authenticity.isActive)

  // Emit JobPosting JSON-LD ONLY for active, eligible individual job pages!
  // Closed/expired archived pages MUST NOT emit active JobPosting markup.
  const schemaData = useMemo(() => {
    if (!job) return null

    const canonicalUrl = `${SITE_BASE_URL}${job.canonicalJobPath}`
    const crumbs: Array<Record<string, unknown>> = [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: 'Jobs', item: `${SITE_BASE_URL}/jobs/` },
    ]
    if (job.primaryState && job.primaryStateSlug) {
      crumbs.push({
        '@type': 'ListItem',
        position: crumbs.length + 1,
        name: job.primaryState,
        item: `${SITE_BASE_URL}/jobs/${job.primaryStateSlug}/`,
      })
    }
    if (job.primaryCity && job.primaryStateSlug && job.primaryCitySlug) {
      crumbs.push({
        '@type': 'ListItem',
        position: crumbs.length + 1,
        name: job.primaryCity,
        item: `${SITE_BASE_URL}/jobs/${job.primaryStateSlug}/${job.primaryCitySlug}/`,
      })
    }
    crumbs.push({
      '@type': 'ListItem',
      position: crumbs.length + 1,
      name: job.originalTitle,
      item: canonicalUrl,
    })

    const graph: Record<string, unknown>[] = [
      {
        '@type': 'BreadcrumbList',
        itemListElement: crumbs,
      },
    ]

    if (job.isIndexableJob && !isClosedOrExpired) {
      const fullDescHtml = [
        job.description,
        job.responsibilities ? `Responsibilities:\n${job.responsibilities}` : '',
        job.technicalRequirements ? `Technical Requirements:\n${job.technicalRequirements}` : '',
      ]
        .filter(Boolean)
        .join('\n\n')

      const primaryEmploymentTypes = job.classification.employmentTypes.map((e) => e.schemaValue)
      const validThroughValue = job.employerDeadline || job.freshnessExpiresAt || undefined

      const hiringOrg: Record<string, unknown> = job.isConfidential
        ? { '@type': 'Organization', name: 'Confidential' }
        : {
            '@type': 'Organization',
            name: job.companyName,
            ...(job.companyWebsite ? { sameAs: job.companyWebsite } : {}),
            ...(job.companyLogoUrl ? { logo: job.companyLogoUrl } : {}),
          }

      const posting: Record<string, unknown> = {
        '@type': 'JobPosting',
        title: job.originalTitle,
        description: fullDescHtml.replace(/\n/g, '<br/>'),
        datePosted: job.datePosted || undefined,
        ...(validThroughValue ? { validThrough: `${validThroughValue}T23:59:59+05:30` } : {}),
        employmentType:
          primaryEmploymentTypes.length === 1
            ? primaryEmploymentTypes[0]
            : primaryEmploymentTypes.length > 1
            ? primaryEmploymentTypes
            : 'FULL_TIME',
        hiringOrganization: hiringOrg,
        identifier: {
          '@type': 'PropertyValue',
          name: 'Castallio One',
          value: job.id,
        },
        directApply: false,
        url: canonicalUrl,
      }

      if (job.classification.workArrangement.isFullyRemote) {
        posting.jobLocationType = 'TELECOMMUTE'
        posting.applicantLocationRequirements = {
          '@type': 'Country',
          name: 'India',
        }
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

      graph.unshift(posting)
    }

    return graph
  }, [job, isClosedOrExpired])

  const canonicalUrl = job ? `${SITE_BASE_URL}${job.canonicalJobPath}` : `${SITE_BASE_URL}/jobs/`

  useSchema(
    schemaData,
    'job-posting-schema',
    job
      ? {
          title: `${job.originalTitle}${job.primaryCity ? ` in ${job.primaryCity}` : ''} | Castallio One`,
          description: (
            job.description ||
            `${job.originalTitle} opening in ${job.primaryCity || 'India'} on Castallio One.`
          ).slice(0, 158),
          canonicalUrl,
          ogImage: job.companyLogoUrl || `${SITE_BASE_URL}/favicon-512x512.png`,
          ogType: 'website',
          robots: job.isIndexableJob && !isClosedOrExpired ? 'index, follow' : 'noindex, follow',
        }
      : {
          title: 'Job Listing Not Found | Castallio One',
          description: 'This job listing is no longer available on Castallio One.',
          robots: 'noindex, follow',
        }
  )

  const getCompanyInitial = (name?: string) => {
    if (!name) return 'C1'
    return name.slice(0, 2).toUpperCase()
  }

  const handleSubmitReport = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!job) return
    setReportSubmitting(true)
    setReportFeedback(null)
    try {
      const res = await submitJobReport({
        jobId: job.id,
        reasonCode: reportReason,
        details: reportDetails,
      })
      if (res.ok) {
        setReportFeedback('Thank you. Your report has been queued for administrator review.')
        setReportDetails('')
        setShowReportForm(false)
      } else {
        setReportFeedback(res.error || 'Could not submit report right now.')
      }
    } finally {
      setReportSubmitting(false)
    }
  }

  const returnToApplyPath = job ? `/talent/find-jobs?job=${encodeURIComponent(job.id)}` : '/talent/find-jobs'

  return (
    <div className="af-page-container">
      <header className="af-header">
        <Link to="/" className="af-brand-link">
          <img src="/app_icon.png" alt="Castallio One" className="af-brand-logo" />
          <span className="af-brand-name">Castallio One</span>
        </Link>
        <nav style={{ display: 'flex', alignItems: 'center', gap: '12px' }} aria-label="Job page navigation">
          <Link to="/jobs/" style={{ color: '#0f172a', textDecoration: 'none', fontSize: '13.5px', fontWeight: 600 }}>
            All Jobs
          </Link>
          <a
            href={PLAY_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="af-header-cta"
            onClick={() => trackAnalyticsEvent('app_store_click', { source: 'job_detail_header' })}
          >
            <span>Android App</span>
          </a>
        </nav>
      </header>

      <main className="af-main">
        {job && (
          <nav
            aria-label="Breadcrumb"
            style={{ fontSize: '13px', color: '#475569', marginBottom: '12px', display: 'flex', flexWrap: 'wrap', gap: '6px' }}
          >
            <Link to="/" style={{ color: '#00418f', textDecoration: 'none' }}>Home</Link>
            <span>/</span>
            <Link to="/jobs/" style={{ color: '#00418f', textDecoration: 'none' }}>Jobs</Link>
            {job.primaryState && job.primaryStateSlug && (
              <>
                <span>/</span>
                <Link to={`/jobs/${job.primaryStateSlug}/`} style={{ color: '#00418f', textDecoration: 'none' }}>
                  {job.primaryState}
                </Link>
              </>
            )}
            {job.primaryCity && job.primaryStateSlug && job.primaryCitySlug && (
              <>
                <span>/</span>
                <Link
                  to={`/jobs/${job.primaryStateSlug}/${job.primaryCitySlug}/`}
                  style={{ color: '#00418f', textDecoration: 'none' }}
                >
                  {job.primaryCity}
                </Link>
              </>
            )}
          </nav>
        )}

        <article className="af-card">
          {loading ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', padding: '12px 0' }}>
              <div className="af-skeleton" style={{ height: '28px', width: '70%' }} />
              <div className="af-skeleton" style={{ height: '18px', width: '40%' }} />
              <div className="af-skeleton" style={{ height: '90px', width: '100%' }} />
            </div>
          ) : job ? (
            <>
              {isClosedOrExpired && (
                <div
                  role="status"
                  style={{
                    background: '#fef2f2',
                    border: '1px solid #fecaca',
                    color: '#991b1b',
                    padding: '12px 16px',
                    borderRadius: '8px',
                    marginBottom: '16px',
                    fontSize: '14px',
                    fontWeight: 600,
                  }}
                >
                  This job listing is {job.authenticity.isClosed ? 'closed' : 'expired'} and is no
                  longer accepting applications. Browse active roles below.
                </div>
              )}

              <div className="af-card-header">
                <div className="af-org-badge">
                  <div className="af-avatar-box">
                    {job.companyLogoUrl ? (
                      <img src={job.companyLogoUrl} alt={job.companyName} />
                    ) : (
                      getCompanyInitial(job.companyName)
                    )}
                  </div>
                  <div className="af-title-group">
                    <h1>{job.originalTitle}</h1>
                    <div className="af-company-name">
                      <span>{job.companyName}</span>
                      {job.isEmployerVerified && (
                        <span
                          style={{
                            fontSize: '12px',
                            color: '#15803d',
                            background: '#dcfce7',
                            padding: '2px 8px',
                            borderRadius: '999px',
                            fontWeight: 700,
                          }}
                        >
                          Verified Employer
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="af-pill-row">
                  <span className="af-badge af-badge-primary">
                    {job.classification.workArrangement.label}
                  </span>
                  {job.classification.primaryDiscipline && (
                    <span className="af-badge">{job.classification.primaryDiscipline.shortName}</span>
                  )}
                  {job.numberOfOpenings > 1 && (
                    <span className="af-badge">{job.numberOfOpenings} openings</span>
                  )}
                </div>
              </div>

              <div className="af-info-grid">
                <div className="af-info-item">
                  <div className="af-info-content">
                    <span className="af-info-label">Location</span>
                    <span className="af-info-val">
                      {job.primaryCity && job.primaryState
                        ? `${job.primaryCity}, ${job.primaryState}`
                        : job.locations.primary.isRemote
                        ? 'Remote (India)'
                        : job.locations.primary.rawInput || 'Location Pending Confirmation'}
                    </span>
                  </div>
                </div>

                {job.experience && (
                  <div className="af-info-item">
                    <div className="af-info-content">
                      <span className="af-info-label">Experience</span>
                      <span className="af-info-val">{job.experience}</span>
                    </div>
                  </div>
                )}

                {job.salary.publicDisplay && (
                  <div className="af-info-item">
                    <div className="af-info-content">
                      <span className="af-info-label">Compensation</span>
                      <span className="af-info-val">{job.salary.publicDisplay}</span>
                    </div>
                  </div>
                )}

                {job.datePosted && (
                  <div className="af-info-item">
                    <div className="af-info-content">
                      <span className="af-info-label">Posted</span>
                      <span className="af-info-val">{job.datePosted}</span>
                    </div>
                  </div>
                )}

                {job.employerDeadline && (
                  <div className="af-info-item">
                    <div className="af-info-content">
                      <span className="af-info-label">Application Deadline</span>
                      <span className="af-info-val">{job.employerDeadline}</span>
                    </div>
                  </div>
                )}
              </div>

              {job.skills.length > 0 && (
                <div className="af-section-block">
                  <h2 className="af-section-title">Skills &amp; Software Mentioned</h2>
                  <div className="af-skill-tags-row">
                    {job.skills.map((tag, idx) => (
                      <span key={idx} className="af-skill-tag">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {job.description && (
                <div className="af-section-block">
                  <h2 className="af-section-title">Job Description</h2>
                  <div className="af-desc-text" style={{ whiteSpace: 'pre-line' }}>
                    {job.description}
                  </div>
                </div>
              )}

              {job.responsibilities && (
                <div className="af-section-block">
                  <h2 className="af-section-title">Key Responsibilities</h2>
                  <div className="af-desc-text" style={{ whiteSpace: 'pre-line' }}>
                    {job.responsibilities}
                  </div>
                </div>
              )}

              {job.technicalRequirements && (
                <div className="af-section-block">
                  <h2 className="af-section-title">Requirements</h2>
                  <div className="af-desc-text" style={{ whiteSpace: 'pre-line' }}>
                    {job.technicalRequirements}
                  </div>
                </div>
              )}

              {/* Application Guidance & Primary Actions */}
              {!isClosedOrExpired && (
                <div className="af-section-block">
                  <h2 className="af-section-title">How to Apply</h2>
                  <p className="af-desc-text" style={{ marginBottom: '14px' }}>
                    Reading public job listings does not require an account. To submit an
                    application, sign in to your Castallio One professional profile with an uploaded
                    CV. Your selected job will stay ready after sign-in.
                  </p>

                  <div className="af-actions-cluster">
                    {user ? (
                      userRole === 'employers' ? (
                        <Link to="/employer/dashboard" className="btn-af-primary">
                          Go to Employer Dashboard
                        </Link>
                      ) : (
                        <Link
                          to={returnToApplyPath}
                          className="btn-af-primary"
                          onClick={() =>
                            trackAnalyticsEvent('apply_start', {
                              job_id: job.id,
                              source: 'public_job_detail_authenticated',
                            })
                          }
                        >
                          Continue to Apply on Web
                        </Link>
                      )
                    ) : (
                      <Link
                        to={`/signin?returnTo=${encodeURIComponent(returnToApplyPath)}`}
                        className="btn-af-primary"
                        onClick={() => {
                          sessionStorage.setItem('castallio_return_to', returnToApplyPath)
                          trackAnalyticsEvent('apply_start', {
                            job_id: job.id,
                            source: 'public_job_detail_signin',
                          })
                        }}
                      >
                        Sign in to Apply on Web
                      </Link>
                    )}

                    <a
                      href={deepLinkUrl}
                      className="btn-af-secondary"
                      onClick={() =>
                        trackAnalyticsEvent('app_store_click', {
                          source: 'job_detail_open_app',
                          job_id: job.id,
                        })
                      }
                    >
                      Open in Android App (Optional)
                    </a>
                  </div>
                </div>
              )}

              {/* Related Directories */}
              <div className="af-section-block">
                <h2 className="af-section-title">Related Directories</h2>
                <div className="af-skill-tags-row">
                  {job.classification.primaryRole && job.primaryStateSlug && job.primaryCitySlug && (
                    <Link
                      to={`/jobs/${job.primaryStateSlug}/${job.primaryCitySlug}/${job.classification.primaryRole.slug}/`}
                      className="af-skill-tag"
                      style={{ textDecoration: 'none', color: '#00418f' }}
                    >
                      {job.classification.primaryRole.name} Jobs in {job.primaryCity}
                    </Link>
                  )}
                  {job.classification.primaryRole && (
                    <Link
                      to={`/jobs/role/${job.classification.primaryRole.slug}/`}
                      className="af-skill-tag"
                      style={{ textDecoration: 'none', color: '#00418f' }}
                    >
                      {job.classification.primaryRole.name} Jobs in India
                    </Link>
                  )}
                  {job.classification.primaryDiscipline && (
                    <Link
                      to={`/jobs/discipline/${job.classification.primaryDiscipline.slug}/`}
                      className="af-skill-tag"
                      style={{ textDecoration: 'none', color: '#00418f' }}
                    >
                      {job.classification.primaryDiscipline.shortName} Jobs
                    </Link>
                  )}
                </div>
              </div>

              {/* Report Job Action */}
              <div className="af-section-block" style={{ borderTop: '1px solid #e2e8f0', paddingTop: '16px' }}>
                {reportFeedback && (
                  <p role="status" style={{ color: '#166534', fontSize: '13.5px', marginBottom: '10px' }}>
                    {reportFeedback}
                  </p>
                )}
                {!showReportForm ? (
                  <button
                    type="button"
                    onClick={() => setShowReportForm(true)}
                    style={{
                      background: 'none',
                      border: '1px solid #cbd5e1',
                      borderRadius: '6px',
                      padding: '6px 12px',
                      fontSize: '12.5px',
                      color: '#475569',
                      cursor: 'pointer',
                    }}
                  >
                    Report an issue with this listing
                  </button>
                ) : (
                  <form onSubmit={handleSubmitReport} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <label htmlFor="report-reason" style={{ fontSize: '13px', fontWeight: 600 }}>
                      Report Reason
                    </label>
                    <select
                      id="report-reason"
                      value={reportReason}
                      onChange={(e) => setReportReason(e.target.value as JobReportInput['reasonCode'])}
                      style={{ padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                    >
                      <option value="expired_or_filled">Position is closed or filled</option>
                      <option value="wrong_location">Incorrect city or state</option>
                      <option value="inaccurate_salary">Inaccurate or misleading salary</option>
                      <option value="duplicate_listing">Duplicate listing</option>
                      <option value="spam_or_fake">Suspicious or test posting</option>
                      <option value="other">Other issue</option>
                    </select>
                    <textarea
                      rows={2}
                      placeholder="Optional details for our moderation team..."
                      value={reportDetails}
                      onChange={(e) => setReportDetails(e.target.value)}
                      style={{ padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                    />
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button type="submit" className="btn-af-primary" disabled={reportSubmitting}>
                        {reportSubmitting ? 'Submitting...' : 'Submit Report'}
                      </button>
                      <button
                        type="button"
                        className="btn-af-secondary"
                        onClick={() => setShowReportForm(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </>
          ) : (
            <div style={{ textAlign: 'center', padding: '30px 10px' }}>
              <h1 style={{ fontSize: '20px', margin: '12px 0 6px' }}>Job Listing Not Found (404)</h1>
              <p style={{ fontSize: '14px', color: '#64748b', margin: '0 0 20px' }}>
                This job posting may have been closed, removed, or the link may be invalid.
              </p>
              <Link to="/jobs/" className="btn-af-primary">
                Browse Active AEC Jobs
              </Link>
            </div>
          )}
        </article>
      </main>

      <footer className="af-footer">
        <p>&copy; {new Date().getFullYear()} Castallio One. All rights reserved.</p>
        <p>
          <Link to="/jobs/">Jobs Directory</Link>
          <span>•</span>
          <Link to="/blog">Career Guides</Link>
          <span>•</span>
          <Link to="/privacy">Privacy Policy</Link>
          <span>•</span>
          <Link to="/terms">Terms</Link>
          <span>•</span>
          <Link to="/app-privacy">App Privacy</Link>
        </p>
      </footer>
    </div>
  )
}

export default JobAppFallback
