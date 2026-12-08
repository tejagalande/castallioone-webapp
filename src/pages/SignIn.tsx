import { useState, useEffect } from 'react'
import { Link, useNavigate, useLocation, useSearchParams } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { sanitizeReturnToPath } from '../lib/analytics'
import './SignIn.css'

type AuthTab = 'talent' | 'employers'

interface SignInProps {
  onNavigateToSignUp?: () => void
  onSignInSuccess?: (type: 'talent' | 'employers') => void
}

function SignIn({ onNavigateToSignUp, onSignInSuccess }: SignInProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()

  useEffect(() => {
    const stateFrom = (location.state as { from?: { pathname?: string; search?: string } } | null)?.from
    const stateFromFull = stateFrom?.pathname
      ? `${stateFrom.pathname}${stateFrom.search || ''}`
      : null
    const safeReturnTo = sanitizeReturnToPath(searchParams.get('returnTo') || stateFromFull)
    if (safeReturnTo) {
      sessionStorage.setItem('castallio_return_to', safeReturnTo)
    }

    // Clean any OAuth code or hash remnants from URL
    if (window.location.hash || window.location.search.includes('code=')) {
      window.history.replaceState(null, '', window.location.pathname)
    }
  }, [searchParams, location.state])

  const [activeTab, setActiveTab] = useState<AuthTab>('talent')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isGoogleLoading, setIsGoogleLoading] = useState(false)
  const [isLinkedInLoading, setIsLinkedInLoading] = useState(false)
  const [isEmailLoading, setIsEmailLoading] = useState(false)

  // Forgot Password State
  const [isForgotPassword, setIsForgotPassword] = useState(false)
  const [forgotEmail, setForgotEmail] = useState('')
  const [isForgotSubmitting, setIsForgotSubmitting] = useState(false)
  const [forgotSent, setForgotSent] = useState(false)
  const [forgotCooldown, setForgotCooldown] = useState(0)

  const {
    signInWithGoogle,
    signInWithLinkedIn,
    signInWithPassword,
    sendPasswordResetEmail,
    error: authError,
    clearError,
  } = useAuth()

  const handleForgotSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    if (!forgotEmail.trim() || isForgotSubmitting || forgotCooldown > 0) return

    clearError()
    setIsForgotSubmitting(true)
    try {
      const res = await sendPasswordResetEmail(forgotEmail)
      if (res.success) {
        setForgotSent(true)
        setForgotCooldown(60)
      }
    } finally {
      setIsForgotSubmitting(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    clearError()
    setIsEmailLoading(true)

    try {
      const res = await signInWithPassword(email, password, activeTab)
      if (res.user || res.session) {
        localStorage.setItem('castallio_user_role', activeTab)
        sessionStorage.setItem('castallio_post_auth_redirect', '1')
        if (onSignInSuccess) {
          onSignInSuccess(activeTab)
        } else {
          const returnTo = sessionStorage.getItem('castallio_return_to')
          if (returnTo) {
            sessionStorage.removeItem('castallio_return_to')
            navigate(returnTo, { replace: true })
          } else {
            navigate(activeTab === 'employers' ? '/employer/dashboard' : '/talent/dashboard', { replace: true })
          }
        }
      }
    } finally {
      setIsEmailLoading(false)
    }
  }

  const handleGoogleSignIn = async () => {
    try {
      clearError()
      setIsGoogleLoading(true)
      localStorage.setItem('castallio_oauth_intent', 'signin')
      localStorage.setItem('castallio_user_role', activeTab)
      await signInWithGoogle(activeTab)
    } finally {
      setIsGoogleLoading(false)
    }
  }

  const handleLinkedInSignIn = async () => {
    try {
      clearError()
      setIsLinkedInLoading(true)
      localStorage.setItem('castallio_oauth_intent', 'signin')
      localStorage.setItem('castallio_user_role', activeTab)
      await signInWithLinkedIn(activeTab)
    } finally {
      setIsLinkedInLoading(false)
    }
  }

  return (
    <div className="signin-page">
      <div className="signin-card">
        <div className="signin-left">
          <div className="signin-brand">
            <div className="signin-brand-header">
              <img src="/app_icon.png" alt="Castallio One" className="signin-app-icon" />
              <h1 className="signin-logo">Castallio One</h1>
            </div>
            {/* <p className="signin-version">v1.2.8 | BIM-Standardized Auth</p> */}
          </div>

          <div className="signin-tagline">
            <h2>
              <span className="headline-highlight">Architecture,</span> Engineering &amp; Construction Hiring
            </h2>
            <p>
              Connect with hiring practices and opportunities across Civil, Architecture, Interior
              Design, Mechanical, Electrical, MEP, Project Management, and BIM on Castallio One.
            </p>
          </div>

          <div className="signin-building">
            <img src="/building.svg" alt="Modern building" />
          </div>

          <a
            id="signin-blog-link"
            className="signin-blog-link"
            href="/blog"
            target="_blank"
            rel="noopener noreferrer"
          >
            Read our Blog <span aria-hidden="true">→</span>
          </a>
        </div>

        <div className="signin-right">
          {isForgotPassword ? (
            <div className="forgot-view">
              <button
                type="button"
                className="forgot-back-btn"
                onClick={() => {
                  setIsForgotPassword(false)
                  setForgotSent(false)
                  clearError()
                }}
              >
                ← Back to Sign In
              </button>

              <div className="forgot-header">
                <h2 className="forgot-title">Reset Password</h2>
                <p className="forgot-desc">
                  Enter your registered account email. We'll send you a secure link to reset your password.
                </p>
              </div>

              {searchParams.get('accountDeleted') === 'true' && (
                <div className="auth-success-banner" role="status">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                    <polyline points="22 4 12 14.01 9 11.01" />
                  </svg>
                  <span>Your account and associated data have been permanently deleted.</span>
                </div>
              )}

              {authError && (
                <div className="auth-error-banner" role="alert">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                  <span>{authError}</span>
                </div>
              )}

              {forgotSent ? (
                <div className="forgot-success-card">
                  <div className="forgot-success-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </div>
                  <h3 className="forgot-success-title">Recovery Link Dispatched</h3>
                  <p className="forgot-success-desc">
                    We've emailed a password reset link to <span className="forgot-email-highlight">{forgotEmail}</span>.
                    <br /><br />
                    Please check your inbox (and spam folder) and click the link to choose a new password.
                  </p>

                  <div style={{ marginTop: '20px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <button
                      type="button"
                      className="signin-btn"
                      onClick={() => handleForgotSubmit()}
                      disabled={isForgotSubmitting || forgotCooldown > 0}
                    >
                      {isForgotSubmitting
                        ? 'Resending...'
                        : forgotCooldown > 0
                        ? `Resend in ${forgotCooldown}s`
                        : 'Resend Reset Link'}
                    </button>
                    <button
                      type="button"
                      className="forgot-back-btn"
                      style={{ alignSelf: 'center', marginTop: '8px' }}
                      onClick={() => {
                        setIsForgotPassword(false)
                        setForgotSent(false)
                        clearError()
                      }}
                    >
                      Return to Sign In
                    </button>
                  </div>
                </div>
              ) : (
                <form className="signin-form" onSubmit={handleForgotSubmit}>
                  <div className="form-group">
                    <label htmlFor="forgot-email">Account Email</label>
                    <input
                      id="forgot-email"
                      type="email"
                      placeholder="name@company.com"
                      value={forgotEmail}
                      onChange={(e) => {
                        setForgotEmail(e.target.value)
                        if (authError) clearError()
                      }}
                      required
                    />
                  </div>

                  <button type="submit" className="signin-btn" disabled={isForgotSubmitting}>
                    {isForgotSubmitting ? 'Sending Instructions...' : 'Send Recovery Link'}
                    {!isForgotSubmitting && <span className="signin-arrow">→</span>}
                  </button>
                </form>
              )}
            </div>
          ) : (
            <>
              <div className="signin-tabs">
                <button
                  className={`signin-tab ${activeTab === 'talent' ? 'active' : ''}`}
                  onClick={() => setActiveTab('talent')}
                >
                  Professional
                </button>
                <button
                  className={`signin-tab ${activeTab === 'employers' ? 'active' : ''}`}
                  onClick={() => setActiveTab('employers')}
                >
                  Company
                </button>
              </div>

              {searchParams.get('accountDeleted') === 'true' && (
                <div className="auth-success-banner" role="status">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                    <polyline points="22 4 12 14.01 9 11.01" />
                  </svg>
                  <span>Your account and associated data have been permanently deleted.</span>
                </div>
              )}

              {authError && (
                <div className="auth-error-banner" role="alert">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                  <span>{authError}</span>
                </div>
              )}

              <form className="signin-form" onSubmit={handleSubmit}>
                <div className="form-group">
                  <label htmlFor="email">Professional Email</label>
                  <input
                    id="email"
                    type="email"
                    placeholder="name@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <div className="password-header">
                    <label htmlFor="password">Password</label>
                    <button
                      type="button"
                      className="forgot-link"
                      style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
                      onClick={() => {
                        setForgotEmail(email)
                        setIsForgotPassword(true)
                        clearError()
                      }}
                    >
                      Forgot?
                    </button>
                  </div>
                  <input
                    id="password"
                    type="password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>

                <button type="submit" className="signin-btn" disabled={isEmailLoading || isGoogleLoading || isLinkedInLoading}>
                  {isEmailLoading ? 'Authenticating...' : 'Sign In'}
                  {!isEmailLoading && <span className="signin-arrow">→</span>}
                </button>
              </form>

              <div className="signin-divider">
                <span>OR AUTHENTICATE VIA</span>
              </div>

              <div className="signin-social">
                <button
                  type="button"
                  className="social-btn"
                  onClick={handleLinkedInSignIn}
                  disabled={isLinkedInLoading}
                  aria-label="Sign in with LinkedIn"
                >
                  <svg
                    className="social-icon"
                    viewBox="0 0 24 24"
                    fill="#0A66C2"
                  >
                    <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
                  </svg>
                  {isLinkedInLoading ? 'Connecting to LinkedIn...' : 'Sign in with LinkedIn'}
                </button>

                <button
                  type="button"
                  className="social-btn"
                  onClick={handleGoogleSignIn}
                  disabled={isGoogleLoading || isEmailLoading || isLinkedInLoading}
                  aria-label="Sign in with Google"
                >
                  <svg className="social-icon" viewBox="0 0 24 24">
                    <path
                      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                      fill="#4285F4"
                    />
                    <path
                      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                      fill="#34A853"
                    />
                    <path
                      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                      fill="#FBBC05"
                    />
                    <path
                      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                      fill="#EA4335"
                    />
                  </svg>
                  {isGoogleLoading ? 'Connecting to Google...' : 'Sign in with Google'}
                </button>
              </div>

              <div className="signin-footer">
                <p>
                  Don't have an account?{' '}
                  <Link
                    to="/signup"
                    onClick={(e) => {
                      if (onNavigateToSignUp) {
                        e.preventDefault()
                        onNavigateToSignUp()
                      }
                    }}
                  >
                    Sign Up
                  </Link>
                </p>
                <p className="signin-terms">
                  By signing in, you agree to our{' '}
                  <Link to="/terms">Terms and Conditions</Link>,{' '}
                  <Link to="/privacy">Privacy Policy</Link>, and{' '}
                  <Link to="/app-privacy">App Privacy</Link>.
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default SignIn

