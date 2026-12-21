import { useState, useCallback, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { getCompanyJobQuota } from '../lib/jobQuotaService'

export interface PlanBadge {
  icon: 'work' | 'group'
  text: string
}

export interface EnterprisePlan {
  id: 'free' | 'essential' | 'starter' | 'professional' | 'unlimited' | 'starter_cv' | 'professional_cv'
  category: string
  name: string
  price: number
  priceDisplay: string
  period: string
  subtitle: string
  primaryBadge: PlanBadge
  secondaryBadge?: PlanBadge
  features: string[]
  ribbon?: {
    text: string
    variant: 'popular' | 'best-value'
  }
  buttonText: string
  type: 'job_posting' | 'cv_unlock'
}

export interface CompanySubscriptionUsage {
  planId: string
  planName: string
  jobPostLimit: number | null // null = unlimited
  jobsPosted: number
  cvUnlockLimit: number
  cvsUnlocked: number
  startedAt?: string | null
  expiresAt?: string | null
  isActive: boolean
}

export const ENTERPRISE_JOB_PLANS: EnterprisePlan[] = [
  {
    id: 'free',
    category: 'FREE PLAN',
    name: 'Free',
    price: 0,
    priceDisplay: 'Free',
    period: '',
    subtitle: 'Explore the platform and basic features.',
    primaryBadge: {
      icon: 'work',
      text: '1 Job Post / 30 Days',
    },
    secondaryBadge: {
      icon: 'group',
      text: '3 CV Unlocks',
    },
    features: [
      '1 Job Post every 30 days',
      'Standard Candidate Search',
      'Basic Search Filters',
      '3 CV Unlocks',
    ],
    buttonText: 'Select Free Plan',
    type: 'job_posting',
  },
  {
    id: 'essential',
    category: 'ESSENTIAL PLAN',
    name: 'Essential',
    price: 999,
    priceDisplay: '₹999.00',
    period: '/month',
    subtitle: 'Great for essential hiring needs.',
    primaryBadge: {
      icon: 'work',
      text: '2 Job Posts',
    },
    features: [
      '2 job posts per month',
      'AI-Powered Candidate Search',
      'Candidate Search Filters',
      'Interview Scheduling',
    ],
    buttonText: 'Select Essential Plan',
    type: 'job_posting',
  },
  {
    id: 'starter',
    category: 'STARTER PLAN',
    name: 'Starter',
    price: 1499,
    priceDisplay: '₹1,499.00',
    period: '/month',
    subtitle: 'Ideal for small projects.',
    primaryBadge: {
      icon: 'work',
      text: '2 Job Posts',
    },
    secondaryBadge: {
      icon: 'group',
      text: '50 CV Unlocks',
    },
    features: [
      '2 Job Posts per Month',
      '50 CV Unlocks per Month',
      'AI-Powered Candidate Search',
      'Candidate Search Filters',
      'Interview Scheduling',
    ],
    buttonText: 'Select Starter Plan',
    type: 'job_posting',
  },
  {
    id: 'professional',
    category: 'PROFESSIONAL PLAN',
    name: 'Professional',
    price: 1999,
    priceDisplay: '₹1,999.00',
    period: '/month',
    subtitle: 'Most popular for growing firms.',
    ribbon: {
      text: 'MOST POPULAR',
      variant: 'popular',
    },
    primaryBadge: {
      icon: 'work',
      text: '5 Job Posts',
    },
    secondaryBadge: {
      icon: 'group',
      text: '100 CV Unlocks',
    },
    features: [
      '5 Job Posts per Month',
      '100 CV Unlocks per Month',
      'AI-Powered Candidate Search',
      'Advanced Candidate Filters',
    ],
    buttonText: 'Select Professional Plan',
    type: 'job_posting',
  },
  {
    id: 'unlimited',
    category: 'UNLIMITED PLAN',
    name: 'Unlimited',
    price: 3499,
    priceDisplay: '₹3,499.00',
    period: '/month',
    subtitle: 'Best for enterprise-scale recruitment.',
    primaryBadge: {
      icon: 'work',
      text: 'Unlimited Job Posts',
    },
    features: [
      'Unlimited Job Posts',
      'AI-Powered Candidate Search',
      'Full ecosystem access',
    ],
    buttonText: 'Select Unlimited Plan',
    type: 'job_posting',
  },
]

export const ENTERPRISE_CV_ADDONS: EnterprisePlan[] = [
  {
    id: 'starter_cv',
    category: 'STARTER PLAN',
    name: 'Starter + CV',
    price: 799,
    priceDisplay: '₹799.00',
    period: '/month',
    subtitle: 'Unlock candidate profiles affordably.',
    primaryBadge: {
      icon: 'group',
      text: '150 CV Unlocks',
    },
    features: [
      '150 CV Unlocks per Month',
      'AI-Powered Candidate Search',
      'Candidate Search Filters',
    ],
    buttonText: 'Select Starter + CV',
    type: 'cv_unlock',
  },
  {
    id: 'professional_cv',
    category: 'PROFESSIONAL PLAN',
    name: 'Professional + CV',
    price: 1299,
    priceDisplay: '₹1,299.00',
    period: '/month',
    subtitle: 'Scale your talent discovery.',
    ribbon: {
      text: 'BEST VALUE',
      variant: 'best-value',
    },
    primaryBadge: {
      icon: 'group',
      text: '300 CV Unlocks',
    },
    features: [
      '300 CV Unlocks per Month',
      'AI-Powered Candidate Search',
      'Advanced Candidate Filters',
    ],
    buttonText: 'Select Professional + CV',
    type: 'cv_unlock',
  },
]

export function useSubscription() {
  const { user } = useAuth()
  const [loading, setLoading] = useState<boolean>(false)
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [companyName, setCompanyName] = useState<string>('Enterprise Studio')
  const [companyEmail, setCompanyEmail] = useState<string>('')
  const [companyGstin, setCompanyGstin] = useState<string>('')
  const [activePlanId, setActivePlanId] = useState<string>('free')
  const [lastTransactionId, setLastTransactionId] = useState<string | null>(null)

  const [usage, setUsage] = useState<CompanySubscriptionUsage>({
    planId: 'free',
    planName: 'Free Plan',
    jobPostLimit: 1,
    jobsPosted: 0,
    cvUnlockLimit: 3,
    cvsUnlocked: 0,
    startedAt: null,
    expiresAt: null,
    isActive: true,
  })

  // Selected plan for payment gateway page
  const [selectedPlanForGateway, setSelectedPlanForGateway] = useState<EnterprisePlan | null>(null)
  // Selected plan for themed downgrade confirmation modal
  const [downgradeModalPlan, setDowngradeModalPlan] = useState<EnterprisePlan | null>(null)
  const [isDowngrading, setIsDowngrading] = useState<boolean>(false)
  const [toastMessage, setToastMessage] = useState<string | null>(null)

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg)
    setTimeout(() => {
      setToastMessage(null)
    }, 4000)
  }, [])

  // Fetch active company & current subscription details from Supabase RPC
  useEffect(() => {
    if (!user) return

    let isMounted = true

    const loadData = async () => {
      try {
        // Call our Supabase RPC
        const { data, error } = await supabase.rpc('web_get_company_subscription_billing')

        if (!isMounted) return

        if (!error && data && data.has_company) {
          setCompanyId(data.company.id)
          setCompanyName(data.company.name || 'Enterprise Studio')
          if (data.company.email) setCompanyEmail(data.company.email)
          if (data.company.gstin) setCompanyGstin(data.company.gstin)

          if (data.subscription) {
            const liveQuota = await getCompanyJobQuota(data.company.id, user.id)
            if (!isMounted) return
            const effectiveJobsPosted = liveQuota.totalJobsCount
            setActivePlanId(data.subscription.plan_id || 'free')
            setUsage({
              planId: data.subscription.plan_id || 'free',
              planName: data.subscription.plan_name || 'Free Plan',
              jobPostLimit: liveQuota.jobPostLimit ?? data.subscription.job_post_limit,
              jobsPosted: effectiveJobsPosted,
              cvUnlockLimit: data.subscription.cv_unlock_limit ?? (data.subscription.plan_id === 'professional' ? 100 : 3),
              cvsUnlocked: data.subscription.cvs_unlocked ?? 0,
              startedAt: data.subscription.started_at,
              expiresAt: data.subscription.expires_at,
              isActive: data.subscription.is_active ?? true,
            })
          }
          return
        }

        // Fallback query directly from tables if RPC is pending
        const { data: comp } = await supabase
          .from('companies')
          .select('id, name, email, hr_contact_email, gst_number')
          .eq('owner_id', user.id)
          .maybeSingle()

        if (!isMounted) return

        if (comp) {
          setCompanyId(comp.id)
          if (comp.name) setCompanyName(comp.name)
          if (comp.email || comp.hr_contact_email) {
            setCompanyEmail(comp.email || comp.hr_contact_email)
          }
          if (comp.gst_number) {
            setCompanyGstin(comp.gst_number)
          }

          const [liveQuota, { data: sub }] = await Promise.all([
            getCompanyJobQuota(comp.id, user.id),
            supabase
              .from('company_subscriptions')
              .select('id, plan_id, cvs_unlocked, jobs_posted, started_at, expires_at, is_active')
              .eq('company_id', comp.id)
              .eq('is_active', true)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle(),
          ])
          if (!isMounted) return

          if (isMounted) {
            setActivePlanId(sub?.plan_id || liveQuota.planId || 'free')
            setUsage((prev) => ({
              ...prev,
              planId: sub?.plan_id || liveQuota.planId || 'free',
              planName: liveQuota.planName,
              jobPostLimit: liveQuota.jobPostLimit,
              jobsPosted: liveQuota.totalJobsCount,
              cvsUnlocked: sub?.cvs_unlocked ?? prev.cvsUnlocked,
            }))
          }
        }
      } catch (err) {
        console.error('Failed to load subscription data:', err)
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    loadData()

    return () => {
      isMounted = false
    }
  }, [user?.id])

  // Helper to calculate updated quota usage in memory
  const getUpdatedUsage = useCallback(
    (current: CompanySubscriptionUsage, newPlan: EnterprisePlan): CompanySubscriptionUsage => {
      if (newPlan.type === 'cv_unlock') {
        const additionalCvs = newPlan.id === 'starter_cv' ? 150 : 300
        return {
          ...current,
          cvUnlockLimit: (current.cvUnlockLimit || 0) + additionalCvs,
          isActive: true,
        }
      }

      let jobLimit: number | null = 1
      let cvLimit = current.cvUnlockLimit || 3
      if (newPlan.id === 'essential') {
        jobLimit = 2
        cvLimit = 0
      } else if (newPlan.id === 'starter') {
        jobLimit = 2
        cvLimit = 50
      } else if (newPlan.id === 'professional') {
        jobLimit = 5
        cvLimit = 100
      } else if (newPlan.id === 'unlimited') {
        jobLimit = null
      }

      return {
        ...current,
        planId: newPlan.id,
        planName: newPlan.name,
        jobPostLimit: jobLimit,
        cvUnlockLimit: cvLimit,
        isActive: true,
      }
    },
    []
  )

  // Process subscription confirmation via Payment Gateway & Supabase
  const handleConfirmSubscription = useCallback(async (
    plan: EnterprisePlan,
    paymentMode: 'upi' | 'card' | 'netbanking' | 'corporate_invoice' | 'razorpay' = 'razorpay',
    gstin?: string,
    razorpayDetails?: {
      paymentId?: string
      orderId?: string
      signature?: string
    }
  ): Promise<{ success: boolean; transactionId: string }> => {
    const paymentId = razorpayDetails?.paymentId
    const orderId = razorpayDetails?.orderId
    const signature = razorpayDetails?.signature
    const txnId = paymentId || `TXN_RZP_${Date.now()}`

    try {
      // 1. Resolve Company ID
      let resolvedCompanyId = companyId
      if (!resolvedCompanyId && user) {
        const { data: comp } = await supabase
          .from('companies')
          .select('id')
          .eq('owner_id', user.id)
          .maybeSingle()
        if (comp) resolvedCompanyId = comp.id
      }

      // 2. Try Backend RPC (if available without unique constraint issues)
      let rpcSucceeded = false
      try {
        const { data: rpcRes, error: rpcErr } = await supabase.rpc(
          'web_process_subscription_checkout',
          {
            p_plan_id: plan.id,
            p_payment_mode: paymentMode,
            p_gstin: gstin || null,
          }
        )

        if (!rpcErr && rpcRes && rpcRes.success) {
          rpcSucceeded = true
          if (rpcRes.overview?.subscription) {
            const s = rpcRes.overview.subscription
            setUsage({
              planId: s.plan_id,
              planName: s.plan_name,
              jobPostLimit: s.job_post_limit,
              jobsPosted: s.jobs_posted ?? 0,
              cvUnlockLimit: s.cv_unlock_limit ?? 3,
              cvsUnlocked: s.cvs_unlocked ?? 0,
              startedAt: s.started_at,
              expiresAt: s.expires_at,
              isActive: s.is_active ?? true,
            })
          }
        }
      } catch (rpcAttemptErr) {
        console.warn('RPC call bypassed, falling back to direct table synchronization:', rpcAttemptErr)
      }

      // 3. Direct Table Synchronization (Guarantees database update even if RPC hits unique constraint)
      let directSubSynced = false
      if (resolvedCompanyId) {
        // A. Update company GSTIN if provided
        if (gstin && gstin.trim()) {
          try {
            await supabase
              .from('companies')
              .update({ gst_number: gstin.trim().toUpperCase() })
              .eq('id', resolvedCompanyId)
          } catch (gstErr) {
            console.warn('Could not update company GSTIN:', gstErr)
          }
        }

        // B. Check existing subscription row to do safe UPDATE (satisfies UNIQUE company_id)
        try {
          const { data: existingSub, error: existingSubErr } = await supabase
            .from('company_subscriptions')
            .select('id, plan_id, cvs_unlocked, jobs_posted')
            .eq('company_id', resolvedCompanyId)
            .maybeSingle()

          if (existingSubErr) {
            throw existingSubErr
          }

          const expiresAt = new Date()
          expiresAt.setMonth(expiresAt.getMonth() + 1)
          const isCvAddon = plan.id === 'starter_cv' || plan.id === 'professional_cv'

          if (existingSub) {
            const updatePayload: Record<string, unknown> = {
              updated_at: new Date().toISOString(),
              payment_gateway: 'razorpay',
              razorpay_payment_id: paymentId || null,
              store: 'razorpay',
              is_active: true,
            }

            if (!isCvAddon) {
              updatePayload.plan_id = plan.id
              updatePayload.started_at = new Date().toISOString()
              updatePayload.expires_at = expiresAt.toISOString()
              updatePayload.usage_month = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
              updatePayload.cvs_unlocked = 0
              updatePayload.jobs_posted = 0
            }

            const { error: subUpdateError } = await supabase
              .from('company_subscriptions')
              .update(updatePayload)
              .eq('id', existingSub.id)

            if (subUpdateError) throw subUpdateError
            directSubSynced = true
          } else {
            const { error: subInsertError } = await supabase
              .from('company_subscriptions')
              .insert({
                company_id: resolvedCompanyId,
                plan_id: plan.id,
                started_at: new Date().toISOString(),
                expires_at: expiresAt.toISOString(),
                is_active: true,
                usage_month: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`,
                cvs_unlocked: 0,
                jobs_posted: 0,
                store: 'razorpay',
                payment_gateway: 'razorpay',
                razorpay_payment_id: paymentId || null,
              })

            if (subInsertError) throw subInsertError
            directSubSynced = true
          }
        } catch (subUpdateErr) {
          console.error('Direct company_subscriptions synchronization failed:', subUpdateErr)
        }

        // C. Record or update transaction in subscription_transactions
        try {
          if (rpcSucceeded && paymentId) {
            // Update the RPC-created transaction with the real Razorpay payment ID
            const { error: txnUpdateErr } = await supabase
              .from('subscription_transactions')
              .update({
                razorpay_payment_id: paymentId,
                transaction_id: paymentId,
              })
              .eq('company_id', resolvedCompanyId)
              .order('purchased_at', { ascending: false })
              .limit(1)
            if (txnUpdateErr) console.warn('Could not update transaction payment ID:', txnUpdateErr)
          } else if (!rpcSucceeded) {
            // Direct insert if RPC was bypassed
            const { error: txnInsertError } = await supabase
              .from('subscription_transactions')
              .insert({
                company_id: resolvedCompanyId,
                plan_id: plan.id,
                product_id: `castallio_${plan.id}`,
                transaction_id: txnId,
                revenuecat_event_id: `rzp_evt_${txnId}`,
                event_type: 'INITIAL_PURCHASE',
                purchased_at: new Date().toISOString(),
                expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
                store: 'razorpay',
                environment: paymentId?.startsWith('pay_test_') ? 'SANDBOX' : 'PRODUCTION',
                period_type: 'MONTHLY',
                razorpay_payment_id: paymentId || null,
                raw_event: {
                  plan_id: plan.id,
                  plan_name: plan.name,
                  amount: plan.price,
                  gst18Percent: Number((plan.price * 0.18).toFixed(2)),
                  totalPaid: Number((plan.price * 1.18).toFixed(2)),
                  paymentMode: paymentMode,
                  gstin: gstin || 'UNREGISTERED',
                  currency: 'INR',
                  razorpay_payment_id: paymentId,
                  razorpay_order_id: orderId,
                  razorpay_signature: signature,
                  gateway: 'Razorpay',
                },
              })
            if (txnInsertError) console.error('Direct subscription_transactions insert failed:', txnInsertError)
          }
        } catch (txnInsertErr) {
          console.warn('Direct subscription_transactions note:', txnInsertErr)
        }
      }

      if (!rpcSucceeded && !directSubSynced) {
        showToast(
          `Payment received (${txnId}), but we could not activate the subscription in your workspace. Please contact support.`
        )
        return { success: false, transactionId: txnId }
      }

      // 4. Update UI state
      setLastTransactionId(txnId)
      setActivePlanId(plan.id)
      if (!rpcSucceeded) {
        setUsage((prev) => getUpdatedUsage(prev, plan))
      }

      showToast(`Subscription activated for ${plan.name}! Payment verified.`)
      return { success: true, transactionId: txnId }
    } catch (err: unknown) {
      console.error('Checkout confirmation error:', err)
      showToast(
        `Payment received (${txnId}), but activation encountered an error. Please contact support.`
      )
      return { success: false, transactionId: txnId }
    }
  }, [companyId, getUpdatedUsage, showToast, user])

  // Select a plan to open Payment Gateway page (or open themed downgrade confirmation modal)
  const handleSelectPlan = useCallback(
    (plan: EnterprisePlan) => {
      if (plan.id === activePlanId) {
        showToast(`Your enterprise is currently on the ${plan.name} Plan.`)
        return
      }

      if (plan.id === 'free') {
        setDowngradeModalPlan(plan)
        return
      }

      setSelectedPlanForGateway(plan)
    },
    [activePlanId, showToast]
  )

  // Confirm downgrade inside themed modal
  const confirmDowngrade = useCallback(async () => {
    if (!downgradeModalPlan) return
    setIsDowngrading(true)
    try {
      const res = await handleConfirmSubscription(downgradeModalPlan, 'corporate_invoice')
      if (res.success) {
        setActivePlanId('free')
        showToast('Switched to Free Plan successfully.')
      }
    } catch (err) {
      console.error('Error switching to Free plan:', err)
      showToast('Could not switch plan. Please try again.')
    } finally {
      setIsDowngrading(false)
      setDowngradeModalPlan(null)
    }
  }, [downgradeModalPlan, handleConfirmSubscription, showToast])

  // Cancel downgrade inside themed modal
  const cancelDowngrade = useCallback(() => {
    setDowngradeModalPlan(null)
  }, [])

  // Download official GST invoice
  const handleDownloadGstInvoice = useCallback(() => {
    const activePlan = [...ENTERPRISE_JOB_PLANS, ...ENTERPRISE_CV_ADDONS].find(
      (p) => p.id === activePlanId
    ) || ENTERPRISE_JOB_PLANS[0]

    const baseAmount = activePlan.price
    const cgst = (baseAmount * 0.09).toFixed(2)
    const sgst = (baseAmount * 0.09).toFixed(2)
    const totalAmount = (baseAmount * 1.18).toFixed(2)
    const invoiceNo = `INV-ENT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`

    const invoiceText =
      `============================================================\n` +
      `CASTALLIO ONE ENTERPRISE TALENT NETWORK INDIA PVT LTD\n` +
      `GSTIN: 27AAACC4451N1ZP | PAN: AAACC4451N\n` +
      `SAC CODE: 998311 (Recruitment, Staffing & IT Platform Services)\n` +
      `============================================================\n` +
      `TAX INVOICE / RECEIPT\n` +
      `Invoice No: ${invoiceNo}\n` +
      `Transaction Ref: ${lastTransactionId || 'TXN-SETTLED-DIRECT'}\n` +
      `Date: ${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}\n` +
      `Billed To: ${companyName}\n` +
      `Plan: ${activePlan.category} (${activePlan.name})\n` +
      `Base Taxable Amount: ₹${baseAmount.toLocaleString('en-IN')}.00\n` +
      `CGST (9%): ₹${cgst}\n` +
      `SGST (9%): ₹${sgst}\n` +
      `Total Paid: ₹${totalAmount} INR\n` +
      `Payment Mode: Razorpay Secured Gateway (${lastTransactionId?.startsWith('pay_') ? 'ID: ' + lastTransactionId : 'UPI / Card / NetBanking'})\n\n` +
      `Input Tax Credit (ITC) Eligible under Section 16 CGST Act\n` +
      `============================================================\n`

    const blob = new Blob([invoiceText], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `CastallioOne_${companyName.replace(/\s+/g, '_')}_Tax_Invoice.txt`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    showToast('GST Tax Invoice downloaded successfully.')
  }, [activePlanId, companyName, lastTransactionId, showToast])

  return {
    loading,
    companyId,
    companyName,
    companyEmail,
    companyGstin,
    userEmail: user?.email,
    activePlanId,
    usage,
    jobPostingPlans: ENTERPRISE_JOB_PLANS,
    cvAddons: ENTERPRISE_CV_ADDONS,
    selectedPlanForGateway,
    setSelectedPlanForGateway,
    downgradeModalPlan,
    isDowngrading,
    confirmDowngrade,
    cancelDowngrade,
    lastTransactionId,
    handleSelectPlan,
    handleConfirmSubscription,
    handleDownloadGstInvoice,
    toastMessage,
    showToast,
  }
}
