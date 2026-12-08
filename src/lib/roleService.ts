import { supabase } from './supabase'

export type UserRole = 'talent' | 'employers'

/**
 * Normalizes role strings from query parameters, metadata, or storage into a canonical UserRole.
 */
export function normalizeRoleParam(raw?: string | null): UserRole | null {
  if (!raw) return null
  const normalized = raw.trim().toLowerCase()
  if (
    normalized === 'employers' ||
    normalized === 'employer' ||
    normalized === 'company' ||
    normalized === 'recruiter' ||
    normalized === 'hr'
  ) {
    return 'employers'
  }
  if (
    normalized === 'talent' ||
    normalized === 'professional' ||
    normalized === 'candidate' ||
    normalized === 'jobseeker' ||
    normalized === 'job-seeker'
  ) {
    return 'talent'
  }
  return null
}

/**
 * Resolves the role of the user with database truth prioritized for existing accounts:
 * 1. Supabase database (companies, student_profile, and user_profiles) — prevents accidental tab/URL overrides
 * 2. Explicit signup intent from URL (?role=...), user_metadata, or OAuth signup state for brand-new accounts
 * 3. localStorage cached keys ('castallio_signup_role', 'castallio_user_role', profile cache flags)
 * 4. Default fallback: 'talent'
 */
export async function resolveUserRole(userId?: string, userMetadataRole?: string): Promise<UserRole> {
  let urlRole: UserRole | null = null
  try {
    const urlParams = new URLSearchParams(window.location.search)
    urlRole = normalizeRoleParam(urlParams.get('role') || urlParams.get('type'))
  } catch (e) {
    console.warn('URL params check skipped:', e)
  }

  const metaRole = normalizeRoleParam(userMetadataRole)
  let signupIntentRole: UserRole | null = null
  let isOAuthSignup = false

  try {
    isOAuthSignup = localStorage.getItem('castallio_oauth_intent') === 'signup'
    signupIntentRole = normalizeRoleParam(localStorage.getItem('castallio_signup_role'))
  } catch (e) {
    console.warn('Signup intent storage check skipped:', e)
  }

  // 1. Check Supabase database FIRST if userId is provided (authoritative for existing accounts)
  if (userId) {
    try {
      const [{ data: profile }, { data: company }, { data: student }] = await Promise.all([
        supabase
          .from('user_profiles')
          .select('role, onboarding_complete')
          .eq('id', userId)
          .maybeSingle(),
        supabase
          .from('companies')
          .select('id')
          .eq('owner_id', userId)
          .maybeSingle(),
        supabase
          .from('student_profile')
          .select('id')
          .or(`user_id.eq.${userId},id.eq.${userId}`)
          .limit(1)
          .maybeSingle(),
      ])

      // Verified company record or company role in user_profiles always wins
      if (company || profile?.role === 'company') {
        setUserRole('employers')
        return 'employers'
      }

      // Completed professional onboarding or existing student_profile row always wins
      if (student || (profile?.role === 'professional' && profile.onboarding_complete === true)) {
        setUserRole('talent')
        return 'talent'
      }

      // Edge case: brand-new OAuth employer signup where a DB trigger pre-created an un-onboarded
      // 'professional' row before company onboarding started
      const explicitNewEmployerIntent =
        metaRole === 'employers' ||
        (isOAuthSignup && (urlRole === 'employers' || signupIntentRole === 'employers'))

      if (profile?.role === 'professional' && !profile.onboarding_complete) {
        if (explicitNewEmployerIntent) {
          await supabase
            .from('user_profiles')
            .upsert({ id: userId, role: 'company', onboarding_complete: false }, { onConflict: 'id' })
          setUserRole('employers')
          return 'employers'
        }
        setUserRole('talent')
        return 'talent'
      }
    } catch (err) {
      console.warn('Error querying role from Supabase:', err)
    }
  }

  // 2. Check explicit URL query param (for brand-new OAuth callbacks or direct role links)
  if (urlRole) {
    setUserRole(urlRole)
    return urlRole
  }

  // 3. Check user_metadata
  if (metaRole) {
    setUserRole(metaRole)
    return metaRole
  }

  // 4. Check localStorage cache
  try {
    if (signupIntentRole) {
      setUserRole(signupIntentRole)
      return signupIntentRole
    }

    const cachedRole = normalizeRoleParam(localStorage.getItem('castallio_user_role'))
    if (cachedRole) {
      return cachedRole
    }

    if (
      localStorage.getItem('castallio_enterprise_profile_completed') === 'true' ||
      localStorage.getItem('castallio_enterprise_profile')
    ) {
      setUserRole('employers')
      return 'employers'
    }

    if (
      localStorage.getItem('castallio_talent_profile_completed') === 'true' ||
      localStorage.getItem('castallio_talent_profile_data')
    ) {
      setUserRole('talent')
      return 'talent'
    }
  } catch (storageErr) {
    console.warn('LocalStorage role check warning:', storageErr)
  }

  // 5. Default fallback to 'talent'
  return 'talent'
}

/**
 * Allows an un-onboarded user who accidentally chose the wrong account type
 * to switch between Candidate ('talent') and Employer ('employers') setup cleanly.
 */
export async function switchOnboardingRole(userId: string | undefined, targetRole: UserRole): Promise<void> {
  setUserRole(targetRole)
  try {
    localStorage.setItem('castallio_signup_role', targetRole)
  } catch (err) {
    console.warn('Failed to persist signup role during role switch:', err)
  }

  if (!userId) return

  const dbRole = targetRole === 'employers' ? 'company' : 'professional'

  try {
    await supabase
      .from('user_profiles')
      .upsert(
        {
          id: userId,
          role: dbRole,
          onboarding_complete: false,
        },
        { onConflict: 'id' }
      )

    await supabase.auth.updateUser({
      data: {
        role: dbRole,
        user_role: targetRole,
      },
    })
  } catch (err) {
    console.warn('Failed to update onboarding role in Supabase:', err)
  }
}

export function setUserRole(role: UserRole): void {
  try {
    localStorage.setItem('castallio_user_role', role)
  } catch (err) {
    console.warn('Failed to set user role in localStorage:', err)
  }
}

export function clearUserRole(): void {
  try {
    localStorage.removeItem('castallio_user_role')
    localStorage.removeItem('castallio_signup_role')
  } catch (err) {
    console.warn('Failed to clear user role from localStorage:', err)
  }
}
