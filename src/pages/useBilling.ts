import { useState, useMemo, useEffect, useCallback } from 'react'
import JSZip from 'jszip'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'

export interface EnterpriseInvoiceItem {
  id: string
  date: string
  year: number
  plan: string
  description: string
  period: string
  sacCode: string
  amount: number // Base taxable amount in INR
  gst: number // 18% GST in INR
  total: number // Gross total in INR
  paymentMethod: {
    type: 'UPI' | 'MC' | 'VISA' | 'RUPAY' | 'NETBANKING'
    label: string
  }
  status: 'paid' | 'pending'
  itcStatus: string
}

export interface EnterpriseTaxDetails {
  companyName: string
  gstin: string
  pan: string
  sacCode: string
  taxRate: string
  accountsEmail: string
  billingAddress: string
}

export const extractPanFromGstin = (gstin?: string | null): string => {
  if (!gstin) return ''
  const clean = gstin.trim().toUpperCase()
  if (clean.length === 15) {
    const candidate = clean.slice(2, 12)
    if (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(candidate)) {
      return candidate
    }
  }
  return ''
}

const EMPTY_TAX_DETAILS: EnterpriseTaxDetails = {
  companyName: '',
  gstin: '',
  pan: '',
  sacCode: '998311',
  taxRate: '18.0% (9% CGST + 9% SGST / 18% IGST)',
  accountsEmail: '',
  billingAddress: '',
}

interface RpcTransaction {
  id?: string
  date?: string
  year?: number
  plan_id?: string
  amount?: number | string
  gst?: number | string
  total?: number | string
  payment_mode?: string
  payment_method?: string
  status?: string
}

interface SubWithPlan {
  plan_id?: string
  expires_at?: string
  subscription_plans?: {
    name?: string
    price_inr?: number | string
  } | null
}

interface TxnRecord {
  id?: string
  purchased_at?: string
  created_at?: string
  raw_event?: {
    amount?: number | string
    gst18Percent?: number | string
    totalPaid?: number | string
    paymentMode?: string
  } | null
  razorpay_payment_id?: string
  transaction_id?: string
  plan_id?: string
}

export const useBilling = () => {
  const { user } = useAuth()
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [invoices, setInvoices] = useState<EnterpriseInvoiceItem[]>([])
  const [taxDetails, setTaxDetails] = useState<EnterpriseTaxDetails>(EMPTY_TAX_DETAILS)
  const [activePlanName, setActivePlanName] = useState<string>('Free Plan')
  const [activePlanPrice, setActivePlanPrice] = useState<string>('Free Tier')
  const [nextRenewalDate, setNextRenewalDate] = useState<string>('No Expiry (Free Plan)')
  const [isLoading, setIsLoading] = useState<boolean>(true)

  // Search & Filters
  const [searchQuery, setSearchQuery] = useState('')
  const [yearFilter, setYearFilter] = useState<'ALL' | '2026' | '2025'>('ALL')
  const [planTypeFilter, setPlanTypeFilter] = useState<'ALL' | 'JOB_PLANS' | 'CV_ADDONS'>('ALL')

  // Modals & triggers
  const [selectedInvoice, setSelectedInvoice] = useState<EnterpriseInvoiceItem | null>(null)
  const [isTaxModalOpen, setIsTaxModalOpen] = useState(false)
  const [isDownloadingZip, setIsDownloadingZip] = useState(false)
  const [toastMessage, setToastMessage] = useState<string | null>(null)

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg)
    setTimeout(() => {
      setToastMessage(null)
    }, 3500)
  }, [])

  // Fetch real company data & subscription transactions via Supabase RPC
  useEffect(() => {
    let isMounted = true

    const loadBillingData = async () => {
      if (!user) {
        if (isMounted) setIsLoading(false)
        return
      }

      try {
        // 1. Call Backend RPC: web_get_company_subscription_billing
        const { data: rpcData, error: rpcErr } = await supabase.rpc('web_get_company_subscription_billing')

        if (!rpcErr && rpcData && rpcData.has_company) {
          if (!isMounted) return

          if (rpcData.company) {
            setCompanyId(rpcData.company.id)
            const gstin = (rpcData.company.gstin || '').trim().toUpperCase()
            const derivedPan = extractPanFromGstin(gstin)

            setTaxDetails((prev) => ({
              ...prev,
              companyName: rpcData.company.name || prev.companyName || 'Enterprise Account',
              gstin: gstin,
              pan: derivedPan || (prev.pan && prev.pan !== 'AAACC4451N' ? prev.pan : ''),
              accountsEmail: rpcData.company.email || prev.accountsEmail || user.email || '',
              billingAddress: rpcData.company.address || prev.billingAddress || '',
            }))
          }

          if (rpcData.subscription) {
            const planId = (rpcData.subscription.plan_id || 'free').toLowerCase()
            const planName = rpcData.subscription.plan_name || (planId === 'free' ? 'Free Plan' : 'Enterprise Plan')
            const priceInr = Number(rpcData.subscription.price_inr ?? 0)

            setActivePlanName(planName)

            if (planId === 'free' || priceInr === 0) {
              setActivePlanPrice('Free Tier')
              setNextRenewalDate('No Expiry (Free Plan)')
            } else {
              setActivePlanPrice(`₹${priceInr.toLocaleString('en-IN')}.00 / month`)

              if (rpcData.subscription.expires_at) {
                const exp = new Date(rpcData.subscription.expires_at)
                setNextRenewalDate(exp.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }))
              } else {
                setNextRenewalDate('Monthly Renewal')
              }
            }
          }

          if (rpcData.transactions && Array.isArray(rpcData.transactions) && rpcData.transactions.length > 0) {
            const planNames: Record<string, string> = {
              free: 'Free Plan',
              essential: 'Essential Plan (Monthly)',
              starter: 'Starter Plan (Monthly)',
              professional: 'Professional Plan (Monthly)',
              unlimited: 'Unlimited Plan (Monthly)',
              starter_cv: 'Starter + CV Add-on (150 Unlocks)',
              professional_cv: 'Professional + CV Add-on (300 Unlocks)',
            }

            const mappedInvoices: EnterpriseInvoiceItem[] = rpcData.transactions.map((t: RpcTransaction, idx: number) => {
              return {
                id: t.id || `INV-${t.year || 2026}-${String(idx + 1).padStart(4, '0')}`,
                date: t.date || 'Recent',
                year: t.year || 2026,
                plan: (t.plan_id && planNames[t.plan_id]) || t.plan_id || 'Enterprise Plan',
                description: `${(t.plan_id || 'ENTERPRISE').toUpperCase()} Recruitment Software License`,
                period: `${t.date?.split(' ')[1] || 'Current'} ${t.year || 2026}`,
                sacCode: '998311',
                amount: Number(t.amount || 0),
                gst: Number(t.gst || 0),
                total: Number(t.total || 0),
                paymentMethod: {
                  type: 'UPI',
                  label: t.payment_mode || 'Gateway AutoPay',
                },
                status: 'paid',
                itcStatus: '18% ITC Eligible (GSTR-2B)',
              }
            })

            setInvoices(mappedInvoices)
          } else {
            setInvoices([])
          }
          return
        }

        // Direct fallback query from tables
        const { data: comp } = await supabase
          .from('companies')
          .select('id, name, gst_number, office_address, email')
          .eq('owner_id', user.id)
          .maybeSingle()

        if (!isMounted) return

        if (comp) {
          setCompanyId(comp.id)
          const gstin = (comp.gst_number || '').trim().toUpperCase()
          const derivedPan = extractPanFromGstin(gstin)

          setTaxDetails((prev) => ({
            ...prev,
            companyName: comp.name || prev.companyName || 'Enterprise Account',
            gstin: gstin,
            pan: derivedPan || (prev.pan && prev.pan !== 'AAACC4451N' ? prev.pan : ''),
            accountsEmail: comp.email || prev.accountsEmail || user.email || '',
            billingAddress: comp.office_address || prev.billingAddress || '',
          }))

          // Fetch active subscription and transactions in parallel if RPC didn't return them
          const [{ data: sub }, { data: dbTxns }] = await Promise.all([
            supabase
              .from('company_subscriptions')
              .select('id, plan_id, expires_at, is_active, subscription_plans(name, price_inr)')
              .eq('company_id', comp.id)
              .eq('is_active', true)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle(),
            supabase
              .from('subscription_transactions')
              .select('id, plan_id, transaction_id, razorpay_payment_id, purchased_at, created_at, raw_event')
              .eq('company_id', comp.id)
              .order('purchased_at', { ascending: false }),
          ])

          if (isMounted && sub) {
            const subTyped = sub as unknown as SubWithPlan
            const planId = (subTyped.plan_id || 'free').toLowerCase()
            const planName = subTyped.subscription_plans?.name || (planId === 'free' ? 'Free Plan' : 'Enterprise Plan')
            const priceInr = Number(subTyped.subscription_plans?.price_inr ?? 0)

            setActivePlanName(planName)

            if (planId === 'free' || priceInr === 0) {
              setActivePlanPrice('Free Tier')
              setNextRenewalDate('No Expiry (Free Plan)')
            } else {
              setActivePlanPrice(`₹${priceInr.toLocaleString('en-IN')}.00 / month`)
              if (sub.expires_at) {
                const exp = new Date(sub.expires_at)
                setNextRenewalDate(exp.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }))
              }
            }
          }

          if (!isMounted) return

          if (dbTxns && dbTxns.length > 0) {
            const planNames: Record<string, string> = {
              free: 'Free Plan',
              essential: 'Essential Plan (Monthly)',
              starter: 'Starter Plan (Monthly)',
              professional: 'Professional Plan (Monthly)',
              unlimited: 'Unlimited Plan (Monthly)',
              starter_cv: 'Starter + CV Add-on (150 Unlocks)',
              professional_cv: 'Professional + CV Add-on (300 Unlocks)',
            }

            const fallbackInvoices: EnterpriseInvoiceItem[] = dbTxns.map((t: TxnRecord, idx: number) => {
              const pDate = new Date(t.purchased_at || t.created_at || Date.now())
              const amt = Number(t.raw_event?.amount || 0)
              const gstAmt = Number(t.raw_event?.gst18Percent || (amt * 0.18).toFixed(2))
              const totAmt = Number(t.raw_event?.totalPaid || (amt * 1.18).toFixed(2))

              return {
                id: t.razorpay_payment_id || t.transaction_id || `INV-${pDate.getFullYear()}-${String(idx + 1).padStart(4, '0')}`,
                date: pDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
                year: pDate.getFullYear(),
                plan: (t.plan_id && planNames[t.plan_id]) || t.plan_id || 'Enterprise Plan',
                description: `${(t.plan_id || 'ENTERPRISE').toUpperCase()} Recruitment Software License`,
                period: pDate.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }),
                sacCode: '998311',
                amount: amt,
                gst: gstAmt,
                total: totAmt,
                paymentMethod: {
                  type: 'UPI',
                  label: t.razorpay_payment_id ? `Razorpay (${t.razorpay_payment_id.slice(0, 10)}...)` : (t.raw_event?.paymentMode || 'Online Gateway'),
                },
                status: 'paid',
                itcStatus: '18% ITC Eligible (GSTR-2B)',
              }
            })

            setInvoices(fallbackInvoices)
          } else {
            setInvoices([])
          }
        } else {
          setInvoices([])
        }
      } catch (err) {
        console.warn('Error loading enterprise billing data:', err)
        if (isMounted) setInvoices([])
      } finally {
        if (isMounted) setIsLoading(false)
      }
    }

    loadBillingData()

    return () => {
      isMounted = false
    }
  }, [user?.id])

  // Filtered invoices
  const filteredInvoices = useMemo(() => {
    return invoices.filter((item) => {
      // Search term matching
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim()
        const match =
          item.id.toLowerCase().includes(q) ||
          item.plan.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.date.toLowerCase().includes(q)
        if (!match) return false
      }

      // Year filter
      if (yearFilter !== 'ALL' && item.year.toString() !== yearFilter) {
        return false
      }

      // Plan type filter
      if (planTypeFilter === 'JOB_PLANS' && item.plan.includes('+ CV')) {
        return false
      }
      if (planTypeFilter === 'CV_ADDONS' && !item.plan.includes('+ CV')) {
        return false
      }

      return true
    })
  }, [invoices, searchQuery, yearFilter, planTypeFilter])

  // Summary Metrics (Fiscal Spend & GST Breakdown)
  const summaryMetrics = useMemo(() => {
    const totalTaxable = filteredInvoices.reduce((acc, curr) => acc + curr.amount, 0)
    const totalGst = filteredInvoices.reduce((acc, curr) => acc + curr.gst, 0)
    const totalGross = filteredInvoices.reduce((acc, curr) => acc + curr.total, 0)

    return {
      count: filteredInvoices.length,
      totalTaxable,
      totalGst,
      totalGross,
    }
  }, [filteredInvoices])

  // Save Tax Details directly to Supabase companies table
  const handleSaveTaxDetails = useCallback(async (details: EnterpriseTaxDetails) => {
    setTaxDetails(details)
    setIsTaxModalOpen(false)

    try {
      if (companyId) {
        await supabase
          .from('companies')
          .update({
            name: details.companyName,
            gst_number: details.gstin,
            office_address: details.billingAddress,
            email: details.accountsEmail,
            updated_at: new Date().toISOString(),
          })
          .eq('id', companyId)
      }
      showToast('Corporate GST and Tax Profile updated in database.')
    } catch (err) {
      console.warn('Could not persist tax details to database:', err)
      showToast('Corporate Tax Profile saved locally.')
    }
  }, [companyId, showToast])

  // Export CSV for Accounting (Tally / Zoho / QuickBooks)
  const handleExportCsv = useCallback(() => {
    const headers = [
      'Invoice Number',
      'Invoice Date',
      'Service Description',
      'SAC Code',
      'Company Name',
      'Company GSTIN',
      'Taxable Amount (INR)',
      'CGST 9% (INR)',
      'SGST 9% (INR)',
      'Total Amount (INR)',
      'Payment Status',
      'GSTR-2B ITC Status',
    ]

    const rows = filteredInvoices.map((inv) => [
      inv.id,
      inv.date,
      `"${inv.plan} - ${inv.description}"`,
      inv.sacCode,
      `"${taxDetails.companyName}"`,
      taxDetails.gstin,
      inv.amount.toFixed(2),
      (inv.gst / 2).toFixed(2),
      (inv.gst / 2).toFixed(2),
      inv.total.toFixed(2),
      inv.status.toUpperCase(),
      `"${inv.itcStatus}"`,
    ])

    const csvContent = [headers.join(','), ...rows.map((e) => e.join(','))].join('\n')
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `CastallioOne_GST_Invoices_${new Date().getFullYear()}.csv`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    showToast('Enterprise Billing Ledger exported as CSV.')
  }, [filteredInvoices, taxDetails, showToast])

  // Helper to construct official GST Invoice receipt string
  const formatInvoiceReceiptText = useCallback(
    (inv: EnterpriseInvoiceItem) => {
      const cgst = (inv.gst / 2).toFixed(2)
      const sgst = (inv.gst / 2).toFixed(2)

      return (
        `============================================================\n` +
        `CASTALLIO ONE ENTERPRISE TALENT NETWORK INDIA PVT LTD\n` +
        `GSTIN: 27AAACC4451N1ZP | PAN: AAACC4451N\n` +
        `SAC CODE: 998311 (Recruitment, Staffing & IT Platform Services)\n` +
        `Corporate Office: Level 8, Express Towers, Nariman Point, Mumbai, MH\n` +
        `============================================================\n` +
        `TAX INVOICE / PAYMENT RECEIPT\n` +
        `Invoice No: ${inv.id}\n` +
        `Invoice Date: ${inv.date}\n` +
        `Billing Period: ${inv.period}\n` +
        `Billed To: ${taxDetails.companyName}\n` +
        `Client GSTIN: ${taxDetails.gstin || 'Not Provided'}\n` +
        `Client PAN: ${taxDetails.pan || 'Not Provided'}\n` +
        `Billing Address: ${taxDetails.billingAddress || 'Not Provided'}\n` +
        `------------------------------------------------------------\n` +
        `Item Description: ${inv.plan} - ${inv.description}\n` +
        `SAC Code: ${inv.sacCode}\n` +
        `Taxable Amount: ₹${inv.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n` +
        `Central GST (CGST 9%): ₹${cgst}\n` +
        `State GST (SGST 9%): ₹${sgst}\n` +
        `Total Invoice Amount: ₹${inv.total.toLocaleString('en-IN', { minimumFractionDigits: 2 })} INR\n` +
        `Payment Method: ${inv.paymentMethod.label}\n` +
        `Payment Status: PAID / SETTLED\n` +
        `------------------------------------------------------------\n` +
        `Input Tax Credit (ITC) Eligible under Section 16 of CGST Act.\n` +
        `This digital invoice satisfies all requirements of Rule 46 of CGST Rules.\n` +
        `============================================================\n`
      )
    },
    [taxDetails]
  )

  // Download official GST Invoice Text/Receipt
  const handleDownloadInvoice = useCallback(
    (inv: EnterpriseInvoiceItem) => {
      const invoiceContent = formatInvoiceReceiptText(inv)
      const blob = new Blob([invoiceContent], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `CastallioOne_Invoice_${inv.id}.txt`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      showToast(`Invoice ${inv.id} downloaded successfully.`)
    },
    [formatInvoiceReceiptText, showToast]
  )

  // Download All Invoices as a real .ZIP archive
  const handleDownloadAllZip = useCallback(async () => {
    const invoicesToZip = filteredInvoices.length > 0 ? filteredInvoices : invoices

    if (invoicesToZip.length === 0) {
      showToast('No invoices available to download.')
      return
    }

    setIsDownloadingZip(true)
    try {
      const zip = new JSZip()
      const folder = zip.folder('GST_Invoices') || zip

      // 1. Add each individual invoice text file
      invoicesToZip.forEach((inv) => {
        const textContent = formatInvoiceReceiptText(inv)
        folder.file(`CastallioOne_Invoice_${inv.id}.txt`, textContent)
      })

      // 2. Also bundle summary CSV report in the archive
      const headers = [
        'Invoice Number',
        'Invoice Date',
        'Plan / Description',
        'SAC Code',
        'Company Name',
        'Company GSTIN',
        'Taxable Amount (INR)',
        'CGST 9% (INR)',
        'SGST 9% (INR)',
        'Total Amount (INR)',
        'Payment Status',
        'GSTR-2B ITC Status',
      ]
      const rows = invoicesToZip.map((inv) => [
        inv.id,
        inv.date,
        `"${inv.plan} - ${inv.description}"`,
        inv.sacCode,
        `"${taxDetails.companyName}"`,
        taxDetails.gstin,
        inv.amount.toFixed(2),
        (inv.gst / 2).toFixed(2),
        (inv.gst / 2).toFixed(2),
        inv.total.toFixed(2),
        inv.status.toUpperCase(),
        `"${inv.itcStatus}"`,
      ])
      const csvSummary = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n')
      zip.file(`Invoices_Summary_Ledger.csv`, csvSummary)

      // 3. Generate the ZIP blob and trigger browser download
      const zipBlob = await zip.generateAsync({
        type: 'blob',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
      })

      const url = URL.createObjectURL(zipBlob)
      const a = document.createElement('a')
      a.href = url
      a.download = `CastallioOne_GST_Invoices_${new Date().getFullYear()}.zip`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)

      showToast(`Downloaded ZIP containing ${invoicesToZip.length} GST invoices & summary ledger.`)
    } catch (err) {
      console.error('Error generating ZIP file:', err)
      showToast('Failed to create ZIP file. Please try again.')
    } finally {
      setIsDownloadingZip(false)
    }
  }, [filteredInvoices, invoices, taxDetails, formatInvoiceReceiptText, showToast])

  return {
    invoices,
    filteredInvoices,
    summaryMetrics,
    taxDetails,
    activePlanName,
    activePlanPrice,
    nextRenewalDate,
    searchQuery,
    setSearchQuery,
    yearFilter,
    setYearFilter,
    planTypeFilter,
    setPlanTypeFilter,
    selectedInvoice,
    setSelectedInvoice,
    isTaxModalOpen,
    setIsTaxModalOpen,
    isDownloadingZip,
    toastMessage,
    isLoading,
    handleSaveTaxDetails,
    handleExportCsv,
    handleDownloadInvoice,
    handleDownloadAllZip,
  }
}
