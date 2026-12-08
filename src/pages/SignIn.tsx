import { useState, useEffect, type FC, type FormEvent } from 'react'
import { Link, useNavigate, useLocation, useSearchParams } from 'react-router-dom'
import type { User } from '@supabase/supabase-js'
import { useAuth } from '../hooks/useAuth'
import { sanitizeReturnToPath } from '../lib/analytics'
import { normalizeRoleParam, resolveUserRole, setUserRole, type UserRole } from '../lib/roleService'
import './SignIn.css'

export interface SignInProps {
  onNavigateToSignUp?: () => void
  onSignInSuccess?: (type: UserRole, signedInUser?: User | null) => void | Promise<void>
}

export const SignIn: FC<SignInProps> = ({ onNavigateToSignUp, onSignInSuccess }) => {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()

  const hintedRole = normalizeRoleParam(searchParams.get('role') || searchParams.get('type'))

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

  useEffect(() => {
    if (forgotCooldown <= 0) return
    const timer = setInterval(() => {
      setForgotCooldown((prev) => Math.max(0, prev - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [forgotCooldown])

  const {
    signInWithGoogle,
    signInWithLinkedIn,
    signInWithPassword,
    sendPasswordResetEmail,
    error: authError,
    clearError,
  } = useAuth()

  const handleForgotSubmit = async (e?: FormEvent) => {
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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    clearError()
    setIsEmailLoading(true)

    try {
      const res = await signInWithPassword(email, password)
      if (res.user || res.session) {
        const metaRole =
          typeof res.user?.user_metadata?.role === 'string'
            ? res.user.user_metadata.role
            : undefined
        const resolvedRole = await resolveUserRole(res.user?.id, metaRole)
        setUserRole(resolvedRole)
        sessionStorage.setItem('castallio_post_auth_redirect', '1')

        if (onSignInSuccess) {
          await onSignInSuccess(resolvedRole, res.user)
        } else {
          const returnTo = sessionStorage.getItem('castallio_return_to')
          if (returnTo) {
            sessionStorage.removeItem('castallio_return_to')
            navigate(returnTo, { replace: true })
          } else {
            navigate(resolvedRole === 'employers' ? '/employer/dashboard' : '/talent/dashboard', {
              replace: true,
            })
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
      if (!hintedRole) {
        localStorage.removeItem('castallio_signup_role')
      }
      await signInWithGoogle(hintedRole ?? undefined)
    } finally {
      setIsGoogleLoading(false)
    }
  }

  const handleLinkedInSignIn = async () => {
    try {
      clearError()
      setIsLinkedInLoading(true)
      localStorage.setItem('castallio_oauth_intent', 'signin')
      if (!hintedRole) {
        localStorage.removeItem('castallio_signup_role')
      }
      await signInWithLinkedIn(hintedRole ?? undefined)
    } finally {
      setIsLinkedInLoading(false)
    }
  }

  return (
    <div className="signin-page">
      <div className="signin-card">
        <aside className="signin-left">
          <div className="signin-brand">
            <Link to="/" className="signin-brand-header">
              <img src="/app_icon.png" alt="Castallio One" className="signin-app-icon" />
              <span className="signin-logo">Castallio One</span>
            </Link>
          </div>

          <div className="signin-tagline">
            <h1>
              <span className="headline-highlight">Architecture,</span> Engineering &amp; Construction Hiring
            </h1>
            <p>
              Connect with hiring practices and opportunities across Civil, Architecture, Interior
              Design, Mechanical, Electrical, MEP, Project Management, and BIM on Castallio One.
            </p>
          </div>

          <div className="signin-building">
            <img src="/building.svg" alt="Modern building" />
          </div>

          <Link id="signin-blog-link" className="signin-blog-link" to="/blog">
            Read our Blog <span aria-hidden="true">→</span>
          </Link>
        </aside>

        <main className="signin-right">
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
                  Enter your registered account email. We&apos;ll send you a secure link to reset your password.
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
                    We&apos;ve emailed a password reset link to <span className="forgot-email-highlight">{forgotEmail}</span>.
                    <br /><br />
                    Please check your inbox (and spam folder) and click the link to choose a new password.
                  </p>

                  <div className="forgot-actions">
                    <button
                      type="button"
                      className="signin-btn"
                      onClick={() => void handleForgotSubmit()}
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
                      className="forgot-back-btn forgot-back-centered"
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
                      placeholder="you@example.com"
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
              <header className="signin-header">
                <h2 className="signin-heading">Sign In</h2>
                <p className="signin-subheading">
                  One sign-in for both <strong>Job Seekers</strong> and <strong>Employers &amp; HR teams</strong> — we&apos;ll open your workspace automatically.
                </p>
              </header>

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
                  <label htmlFor="email">Email Address</label>
                  <input
                    id="email"
                    type="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    required
                  />
                </div>

                <div className="form-group">
                  <div className="password-header">
                    <label htmlFor="password">Password</label>
                    <button
                      type="button"
                      className="forgot-link"
                      onClick={() => {
                        setForgotEmail(email)
                        setIsForgotPassword(true)
                        clearError()
                      }}
                    >
                      Forgot password?
                    </button>
                  </div>
                  <input
                    id="password"
                    type="password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                </div>

                <button
                  type="submit"
                  className="signin-btn"
                  disabled={isEmailLoading || isGoogleLoading || isLinkedInLoading}
                >
                  {isEmailLoading ? 'Signing in...' : 'Sign In'}
                  {!isEmailLoading && <span className="signin-arrow">→</span>}
                </button>
              </form>

              <div className="signin-divider">
                <span>OR CONTINUE WITH</span>
              </div>

              <div className="signin-social">
                <button
                  type="button"
                  className="social-btn"
                  onClick={handleLinkedInSignIn}
                  disabled={isLinkedInLoading || isEmailLoading || isGoogleLoading}
                  aria-label="Sign in with LinkedIn"
                >
                  <svg className="social-icon" viewBox="0 0 24 24" fill="#0A66C2" aria-hidden="true">
                    <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
                  </svg>
                  {isLinkedInLoading ? 'Connecting to LinkedIn...' : 'Continue with LinkedIn'}
                </button>

                <button
                  type="button"
                  className="social-btn"
                  onClick={handleGoogleSignIn}
                  disabled={isGoogleLoading || isEmailLoading || isLinkedInLoading}
                  aria-label="Sign in with Google"
                >
                  <svg className="social-icon" viewBox="0 0 24 24" aria-hidden="true">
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
                  {isGoogleLoading ? 'Connecting to Google...' : 'Continue with Google'}
                </button>
              </div>

              <footer className="signin-footer">
                <p className="signin-signup-prompt">New to Castallio One? Create an account:</p>
                <div className="signin-signup-choices">
                  <Link
                    to="/signup?role=talent"
                    className="signin-choice-pill"
                    onClick={(e) => {
                      if (onNavigateToSignUp) {
                        e.preventDefault()
                        onNavigateToSignUp()
                      }
                    }}
                  >
                    Find a Job (Candidate)
                  </Link>
                  <Link
                    to="/signup?role=employers"
                    className="signin-choice-pill signin-choice-pill-employer"
                    onClick={(e) => {
                      if (onNavigateToSignUp) {
                        e.preventDefault()
                        onNavigateToSignUp()
                      }
                    }}
                  >
                    Hire Talent (Employer / HR)
                  </Link>
                </div>

                <p className="signin-terms">
                  By signing in, you agree to our{' '}
                  <Link to="/terms">Terms and Conditions</Link>,{' '}
                  <Link to="/privacy">Privacy Policy</Link>, and{' '}
                  <Link to="/app-privacy">App Privacy</Link>.
                </p>
              </footer>
            </>
          )}
        </main>
      </div>
    </div>
  )
}

export default SignIn
