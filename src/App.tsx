import type { FC } from 'react'
import { Routes, Route, Navigate, useNavigate, useParams } from 'react-router-dom'
import SignIn from './pages/SignIn'
import SignUp from './pages/SignUp'
import { ResetPassword } from './pages/ResetPassword'
import EmployerDashboard from './pages/EmployerDashboard'
import TalentDashboard from './pages/TalentDashboard'
import { CompanyProfileSetup } from './pages/CompanyProfileSetup'
import { TalentProfileSetup } from './pages/TalentProfileSetup'
import { TalentProfile } from './pages/TalentProfile'
import TermsConditions from './pages/TermsConditions'
import PrivacyPolicy from './pages/PrivacyPolicy'
import AppPrivacyPolicy from './pages/AppPrivacyPolicy'
import { JobAppFallback } from './pages/JobAppFallback'
import { BlogList, BlogPostPage } from './pages/Blog'
import { WalkInDriveAppFallback } from './pages/WalkInDriveAppFallback'
import { PublicHome } from './pages/PublicHome'
import { PublicJobDirectory } from './pages/PublicJobDirectory'
import { HireTalent } from './pages/HireTalent'
import { AdminOperations } from './pages/AdminOperations'
import { NotFound } from './pages/NotFound'
import { ToastContainer } from './components/Toast'
import { ProtectedRoute } from './components/ProtectedRoute'
import { RootRedirect } from './components/RootRedirect'
import { useAuth } from './hooks/useAuth'
import { useToast } from './hooks/useToast'
import { checkUserProfile } from './lib/companyService'
import { checkTalentProfile } from './lib/talentService'
import { resolveUserRole, setUserRole, clearUserRole, type UserRole } from './lib/roleService'
import { sanitizeReturnToPath } from './lib/analytics'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Disambiguates /jobs/:state (state directory) vs /jobs/:jobId (UUID job detail). */
const JobsSingleSegmentRouter: FC = () => {
  const { state } = useParams<{ state?: string }>()
  if (state && UUID_REGEX.test(state)) {
    return <JobAppFallback />
  }
  return <PublicJobDirectory />
}

/** Single-hop canonical redirect for legacy /resources/:slug links to /blog/:slug. */
const ResourcesPostRedirect: FC = () => {
  const { slug } = useParams<{ slug?: string }>()
  return <Navigate to={slug ? `/blog/${slug}` : '/blog'} replace />
}

function App() {
  const { user, loading, signOut } = useAuth()
  const { toasts, dismissToast, addToast, showSuccess, showInfo } = useToast()
  const navigate = useNavigate()

  const consumeSafeReturnTo = (): string | null => {
    const raw = sessionStorage.getItem('castallio_return_to')
    const safe = sanitizeReturnToPath(raw)
    if (raw) sessionStorage.removeItem('castallio_return_to')
    return safe
  }

  const handleSignInSuccess = async (
    type: UserRole,
    signedInUser?: { id: string; user_metadata?: Record<string, unknown> } | null
  ) => {
    const activeUser = signedInUser ?? user
    const metaRole =
      typeof activeUser?.user_metadata?.role === 'string'
        ? activeUser.user_metadata.role
        : undefined
    const resolvedType = activeUser?.id ? await resolveUserRole(activeUser.id, metaRole) : type
    setUserRole(resolvedType)

    if (resolvedType === 'employers') {
      if (activeUser?.id) {
        const { exists, needsOnboarding } = await checkUserProfile(activeUser.id)
        if (!exists || needsOnboarding) {
          showInfo('Please complete your company profile to access enterprise tools.', 'Profile Required')
          navigate('/company-setup', { replace: true })
          return
        }
      }
      showSuccess('Signed in successfully!', 'Welcome Back')
      const returnTo = consumeSafeReturnTo()
      navigate(returnTo || '/employer/dashboard', { replace: true })
    } else {
      if (activeUser?.id) {
        const { exists, needsOnboarding } = await checkTalentProfile(activeUser.id)
        if (!exists || needsOnboarding) {
          showInfo('Please complete your talent profile onboarding to explore opportunities.', 'Profile Required')
          navigate('/talent-setup', { replace: true })
          return
        }
      } else {
        navigate('/talent-setup', { replace: true })
        return
      }
      showSuccess('Signed in successfully!', 'Welcome Back')
      const returnTo = consumeSafeReturnTo()
      navigate(returnTo || '/talent/dashboard', { replace: true })
    }
  }

  const handleSignUpSuccess = (type: 'talent' | 'employers') => {
    setUserRole(type)
    if (type === 'employers') {
      showSuccess('Enterprise account created! Please complete your company verification.', 'Account Created')
      navigate('/company-setup')
    } else {
      showSuccess('Account created successfully! Please complete your talent profile setup.', 'Welcome')
      navigate('/talent-setup')
    }
  }

  const handleCompanySetupSuccess = () => {
    setUserRole('employers')
    localStorage.setItem('castallio_enterprise_profile_completed', 'true')
    localStorage.removeItem('castallio_oauth_intent')
    localStorage.removeItem('castallio_signup_provider')
    localStorage.removeItem('castallio_signup_role')
    const returnTo = consumeSafeReturnTo()
    navigate(returnTo || '/employer/dashboard', { replace: true })
  }

  const handleTalentSetupSuccess = () => {
    setUserRole('talent')
    localStorage.removeItem('castallio_talent_profile_completed')
    localStorage.removeItem('castallio_talent_profile_completeness')
    localStorage.removeItem('castallio_talent_profile_data')
    localStorage.removeItem('castallio_oauth_intent')
    localStorage.removeItem('castallio_signup_provider')
    localStorage.removeItem('castallio_signup_role')
    const returnTo = consumeSafeReturnTo()
    navigate(returnTo || '/talent/dashboard', { replace: true })
  }

  const handleLogout = async () => {
    clearUserRole()
    await signOut()
    showInfo('You have been logged out.', 'Signed Out')
    window.location.replace('/signin')
  }

  return (
    <>
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />

      <Routes>
        {/* Public Homepage (accessible to anonymous visitors and crawlers) */}
        <Route path="/" element={<PublicHome />} />

        {/* Public Auth Routes */}
        <Route
          path="/signin"
          element={
            !loading && user ? (
              <RootRedirect showToast={addToast} />
            ) : (
              <SignIn onSignInSuccess={handleSignInSuccess} />
            )
          }
        />
        <Route
          path="/signup"
          element={
            !loading && user ? (
              <RootRedirect showToast={addToast} />
            ) : (
              <SignUp onSignUpSuccess={handleSignUpSuccess} />
            )
          }
        />
        <Route path="/reset-password" element={<ResetPassword />} />

        {/* Public Multidisciplinary AEC Job Directories & Search */}
        <Route path="/find-jobs" element={<PublicJobDirectory />} />
        <Route path="/jobs" element={<PublicJobDirectory />} />
        <Route path="/jobs/discipline/:discipline" element={<PublicJobDirectory />} />
        <Route path="/jobs/role/:role" element={<PublicJobDirectory />} />
        <Route path="/jobs/job/:slug" element={<JobAppFallback />} />
        <Route path="/jobs/:state/:city/:role" element={<PublicJobDirectory />} />
        <Route path="/jobs/:state/:city" element={<PublicJobDirectory />} />
        <Route path="/jobs/:state" element={<JobsSingleSegmentRouter />} />

        {/* Public Employer Hiring Service Pages (separate intent from vacancy search) */}
        <Route path="/hire" element={<HireTalent />} />
        <Route path="/hire/:role" element={<HireTalent />} />

        {/* Public Blog (canonical) & single-hop /resources redirect */}
        <Route path="/blog" element={<BlogList />} />
        <Route path="/blog/:slug" element={<BlogPostPage />} />
        <Route path="/resources" element={<Navigate to="/blog" replace />} />
        <Route path="/resources/:slug" element={<ResourcesPostRedirect />} />

        {/* Public Legal Pages */}
        <Route path="/terms" element={<TermsConditions />} />
        <Route path="/terms/" element={<TermsConditions />} />
        <Route path="/terms-and-conditions" element={<TermsConditions />} />
        <Route path="/terms-and-conditions/" element={<TermsConditions />} />
        <Route path="/termsconditions" element={<Navigate to="/terms" replace />} />

        <Route path="/privacy" element={<PrivacyPolicy />} />
        <Route path="/privacy/" element={<PrivacyPolicy />} />
        <Route path="/privacy-policy" element={<PrivacyPolicy />} />
        <Route path="/privacy-policy/" element={<PrivacyPolicy />} />
        <Route path="/privacypolicy" element={<Navigate to="/privacy" replace />} />

        <Route path="/app-privacy" element={<AppPrivacyPolicy />} />
        <Route path="/app-privacy/" element={<AppPrivacyPolicy />} />
        <Route path="/app-privacy-policy" element={<AppPrivacyPolicy />} />
        <Route path="/app-privacy-policy/" element={<AppPrivacyPolicy />} />
        <Route path="/appprivacy" element={<Navigate to="/app-privacy" replace />} />
        <Route path="/appprivacy/" element={<Navigate to="/app-privacy" replace />} />
        <Route path="/app_privacy" element={<Navigate to="/app-privacy" replace />} />
        <Route path="/app_privacy/" element={<Navigate to="/app-privacy" replace />} />
        <Route path="/app/privacy" element={<Navigate to="/app-privacy" replace />} />
        <Route path="/privacy/app" element={<Navigate to="/app-privacy" replace />} />
        <Route path="/privacy-app" element={<Navigate to="/app-privacy" replace />} />

        {/* Android Mobile App Fallback Routes */}
        <Route path="/job-app-fallback" element={<JobAppFallback />} />
        <Route path="/job-app-fallback/:id" element={<JobAppFallback />} />
        <Route path="/job-fallback" element={<JobAppFallback />} />
        <Route path="/job-fallback/:id" element={<JobAppFallback />} />

        <Route path="/walk-in-drives/:driveId" element={<WalkInDriveAppFallback />} />
        <Route path="/walk-in-drive-app-fallback" element={<WalkInDriveAppFallback />} />
        <Route path="/walk-in-drive-app-fallback/:id" element={<WalkInDriveAppFallback />} />
        <Route path="/walk-in-fallback" element={<WalkInDriveAppFallback />} />
        <Route path="/walk-in-fallback/:id" element={<WalkInDriveAppFallback />} />
        <Route path="/walkin-fallback" element={<WalkInDriveAppFallback />} />
        <Route path="/walkin-fallback/:id" element={<WalkInDriveAppFallback />} />

        {/* Protected Onboarding / Company Setup */}
        <Route
          path="/company-setup"
          element={
            <ProtectedRoute requiredRole="employers">
              <CompanyProfileSetup
                userId={user?.id}
                onSetupSuccess={handleCompanySetupSuccess}
                onLogout={handleLogout}
                showToast={(message, type, title) => addToast(message, type, title)}
              />
            </ProtectedRoute>
          }
        />

        {/* Protected Onboarding / Talent Profile Setup */}
        <Route
          path="/talent-setup"
          element={
            <ProtectedRoute requiredRole="talent">
              <TalentProfileSetup
                userId={user?.id}
                userEmail={user?.email}
                userName={user?.user_metadata?.full_name || user?.user_metadata?.name}
                onSetupSuccess={handleTalentSetupSuccess}
                onLogout={handleLogout}
                showToast={(message, type, title) => addToast(message, type, title)}
              />
            </ProtectedRoute>
          }
        />
        <Route path="/talent-onboarding" element={<Navigate to="/talent-setup" replace />} />

        {/* Protected Dashboard Routes */}
        <Route path="/employer" element={<Navigate to="/employer/dashboard" replace />} />
        <Route
          path="/employer/*"
          element={
            <ProtectedRoute requiredRole="employers" requireCompletedProfile={true}>
              <EmployerDashboard onLogout={handleLogout} />
            </ProtectedRoute>
          }
        />
        <Route path="/talent" element={<Navigate to="/talent/dashboard" replace />} />
        <Route
          path="/talent/*"
          element={
            <ProtectedRoute requiredRole="talent" requireCompletedProfile={true}>
              <TalentDashboard onLogout={handleLogout} />
            </ProtectedRoute>
          }
        />

        {/* Dedicated Standalone Talent Profile Route */}
        <Route
          path="/talent-profile/:id"
          element={
            <ProtectedRoute requiredRole="employers">
              <TalentProfile />
            </ProtectedRoute>
          }
        />
        <Route
          path="/employer/talent/:id"
          element={
            <ProtectedRoute requiredRole="employers">
              <TalentProfile />
            </ProtectedRoute>
          }
        />

        {/* Backwards-compatible internal aliases */}
        <Route path="/employer-dashboard" element={<Navigate to="/employer" replace />} />
        <Route path="/company-dashboard" element={<Navigate to="/employer/subscription" replace />} />
        <Route path="/subscription" element={<Navigate to="/employer/subscription" replace />} />
        <Route path="/talent-dashboard" element={<Navigate to="/talent" replace />} />
        <Route path="/applications" element={<Navigate to="/talent?tab=applications" replace />} />
        <Route path="/my-applications" element={<Navigate to="/talent?tab=applications" replace />} />

        {/* Protected Admin Operations Console */}
        <Route path="/admin/operations" element={<AdminOperations />} />

        {/* Explicit 404 Not Found (never blindly redirects unknown URLs to homepage) */}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </>
  )
}

export default App
