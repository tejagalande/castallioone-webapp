import { useMemo, useState, type FC, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useSchema } from '../hooks/useSchema'
import { getRoleBySlug, getTaxonomy, SITE_BASE_URL } from '../lib/normalization'
import { submitEmployerEnquiry } from '../lib/publicJobsService'
import { trackAnalyticsEvent } from '../lib/analytics'
import './HireTalent.css'

export const HireTalent: FC = () => {
  const { role: roleSlug } = useParams<{ role?: string }>()
  const taxonomy = useMemo(() => getTaxonomy(), [])
  const roleObj = useMemo(() => (roleSlug ? getRoleBySlug(roleSlug) : null), [roleSlug])
  const isInvalidRole = Boolean(roleSlug && !roleObj)

  const [companyName, setCompanyName] = useState('')
  const [contactName, setContactName] = useState('')
  const [workEmail, setWorkEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [selectedDisciplines, setSelectedDisciplines] = useState<string[]>(() =>
    roleObj?.primaryDiscipline ? [roleObj.primaryDiscipline] : []
  )
  const [citiesInput, setCitiesInput] = useState('')
  const [hiringVolume, setHiringVolume] = useState('1-3 roles')
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const pageTitle = roleObj
    ? `Hire ${roleObj.name}s in India | Castallio One for Employers`
    : 'Hire Architecture, Engineering & Construction Talent | Castallio One'

  const canonicalUrl = roleObj
    ? `${SITE_BASE_URL}/hire/${roleObj.slug}/`
    : `${SITE_BASE_URL}/hire/`

  useSchema(
    isInvalidRole
      ? null
      : {
          '@type': 'WebPage',
          name: pageTitle,
          url: canonicalUrl,
          description:
            'Employer hiring portal for Civil, Architecture, Interior Design, Mechanical, Electrical, MEP, Project Management, and BIM professionals.',
        },
    'hire-talent-schema',
    {
      title: isInvalidRole ? 'Page Not Found | Castallio One' : pageTitle,
      description:
        'Submit an employer hiring enquiry or post structured AEC job requisitions across India on Castallio One.',
      canonicalUrl,
      robots: isInvalidRole ? 'noindex, follow' : 'index, follow',
    }
  )

  const toggleDiscipline = (slug: string) => {
    setSelectedDisciplines((prev) =>
      prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug]
    )
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setSubmitError(null)
    setSubmitting(true)

    try {
      const targetCities = citiesInput
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)

      const res = await submitEmployerEnquiry({
        companyName,
        contactName,
        workEmail,
        phone,
        targetDisciplines: selectedDisciplines,
        targetCities,
        hiringVolume,
        notes,
        sourcePage: roleObj ? `/hire/${roleObj.slug}/` : '/hire/',
      })

      if (!res.ok) {
        setSubmitError(
          res.error ||
            'Unable to submit your enquiry right now. You can also sign up directly as an employer.'
        )
        return
      }

      setSubmitted(true)
      trackAnalyticsEvent(
        'employer_lead_created',
        {
          role_slug: roleObj?.slug || 'general',
          disciplines_count: selectedDisciplines.length,
          hiring_volume: hiringVolume,
        },
        `employer_lead:${roleObj?.slug || 'general'}:${Date.now()}`
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="ht-page">
      <header className="ht-header">
        <div className="ht-container ht-header-inner">
          <Link to="/" className="ht-brand">
            <img src="/app_icon.png" alt="Castallio One" className="ht-brand-icon" />
            <span>Castallio One</span>
          </Link>
          <nav className="ht-nav" aria-label="Employer navigation">
            <Link to="/jobs/">Find Jobs</Link>
            <Link to="/blog">Career Guides</Link>
            <Link to="/signup?role=employers" className="ht-btn-sm">
              Employer Sign Up
            </Link>
          </nav>
        </div>
      </header>

      <main className="ht-container ht-main">
        {isInvalidRole ? (
          <section className="ht-card">
            <h1>Hiring Page Not Found (404)</h1>
            <p>The requested employer role page was not found.</p>
            <Link to="/hire/" className="ht-btn-primary">
              Go to Employer Hiring Portal
            </Link>
          </section>
        ) : (
          <div className="ht-grid">
            <section className="ht-intro">
              <p className="ht-eyebrow">FOR AEC EMPLOYERS &amp; RECRUITMENT TEAMS</p>
              <h1>
                {roleObj
                  ? `Hire Qualified ${roleObj.name}s`
                  : 'Hire Across Architecture, Engineering & Construction'}
              </h1>
              <p className="ht-lead">
                Reach civil engineers, architects, interior designers, mechanical and electrical
                engineers, MEP coordinators, project managers, and BIM specialists through
                structured job postings and direct candidate evaluation.
              </p>

              <ul className="ht-points">
                <li>
                  <strong>Structured Technical Requisitions:</strong> Specify discipline,
                  project type, verified city location, work arrangement, and required software.
                </li>
                <li>
                  <strong>Transparent Job Discovery:</strong> Active roles publish to clean,
                  crawlable role and city directories without inflating counts or keeping closed
                  roles open.
                </li>
                <li>
                  <strong>Direct Self-Serve or Assisted Setup:</strong> Create an employer
                  account right away or submit an enquiry for multi-role hiring support.
                </li>
              </ul>

              <div className="ht-alt-cta">
                <Link to="/signup?role=employers" className="ht-btn-secondary">
                  Post a Job Directly (Self-Serve)
                </Link>
                {roleObj && (
                  <Link to={`/jobs/role/${roleObj.slug}/`} className="ht-text-link">
                    Looking for a job instead? View {roleObj.name} vacancies →
                  </Link>
                )}
              </div>
            </section>

            <section className="ht-card" aria-labelledby="ht-form-heading">
              <h2 id="ht-form-heading">Employer Hiring Enquiry</h2>
              {submitted ? (
                <div className="ht-success" role="status">
                  <h3>Enquiry Received</h3>
                  <p>
                    Thank you for contacting Castallio One. Our employer onboarding team will
                    follow up at your work email with next steps.
                  </p>
                  <Link to="/signup?role=employers" className="ht-btn-primary">
                    Create Employer Account Now
                  </Link>
                </div>
              ) : (
                <form className="ht-form" onSubmit={handleSubmit}>
                  <div className="ht-field">
                    <label htmlFor="ht-company">Company / Practice Name *</label>
                    <input
                      id="ht-company"
                      type="text"
                      required
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      placeholder="e.g. Horizon Structural Consultants Pvt. Ltd."
                    />
                  </div>

                  <div className="ht-field">
                    <label htmlFor="ht-contact">Contact Name *</label>
                    <input
                      id="ht-contact"
                      type="text"
                      required
                      value={contactName}
                      onChange={(e) => setContactName(e.target.value)}
                      placeholder="Your full name"
                    />
                  </div>

                  <div className="ht-field">
                    <label htmlFor="ht-email">Work Email *</label>
                    <input
                      id="ht-email"
                      type="email"
                      required
                      value={workEmail}
                      onChange={(e) => setWorkEmail(e.target.value)}
                      placeholder="hiring@company.com"
                    />
                  </div>

                  <div className="ht-field">
                    <label htmlFor="ht-phone">Phone (Optional)</label>
                    <input
                      id="ht-phone"
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+91 ..."
                    />
                  </div>

                  <fieldset className="ht-fieldset">
                    <legend>Disciplines You Are Hiring For</legend>
                    <div className="ht-chips">
                      {taxonomy.disciplines.map((d) => {
                        const active = selectedDisciplines.includes(d.slug)
                        return (
                          <button
                            key={d.id}
                            type="button"
                            className={`ht-chip-btn ${active ? 'active' : ''}`}
                            aria-pressed={active}
                            onClick={() => toggleDiscipline(d.slug)}
                          >
                            {d.shortName}
                          </button>
                        )
                      })}
                    </div>
                  </fieldset>

                  <div className="ht-field">
                    <label htmlFor="ht-cities">Target Cities</label>
                    <input
                      id="ht-cities"
                      type="text"
                      value={citiesInput}
                      onChange={(e) => setCitiesInput(e.target.value)}
                      placeholder="e.g. Mumbai, Pune, Bengaluru, Hyderabad"
                    />
                  </div>

                  <div className="ht-field">
                    <label htmlFor="ht-volume">Expected Hiring Volume</label>
                    <select
                      id="ht-volume"
                      value={hiringVolume}
                      onChange={(e) => setHiringVolume(e.target.value)}
                    >
                      <option value="1-3 roles">1–3 roles</option>
                      <option value="4-10 roles">4–10 roles</option>
                      <option value="10+ roles">10+ roles (project ramp-up)</option>
                    </select>
                  </div>

                  <div className="ht-field">
                    <label htmlFor="ht-notes">Role Requirements / Notes</label>
                    <textarea
                      id="ht-notes"
                      rows={3}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Experience range, project type, site vs office arrangement..."
                    />
                  </div>

                  {submitError && (
                    <p className="ht-error" role="alert">
                      {submitError}
                    </p>
                  )}

                  <button type="submit" className="ht-btn-primary" disabled={submitting}>
                    {submitting ? 'Submitting Enquiry...' : 'Submit Employer Enquiry'}
                  </button>
                </form>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  )
}

export default HireTalent
