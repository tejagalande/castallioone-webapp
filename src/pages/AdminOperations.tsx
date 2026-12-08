import { useEffect, useState, useCallback, type FC } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { useSchema } from '../hooks/useSchema'
import './AdminOperations.css'

interface AutomationConfigRow {
  id: string
  autopublish_enabled: boolean
  emergency_pause: boolean
  monthly_budget_usd: number
  monthly_spend_usd: number
  max_publications_per_week: number
  max_concurrency: number
  indexing_daily_quota: number
  stale_job_reconfirm_days: number
  pilot_articles_reviewed: boolean
}

interface JobReportRow {
  id: string
  job_id: string
  reason_code: string
  details: string | null
  status: string
  created_at: string
}

interface IndexingQueueRow {
  id: string
  target_url: string
  notification_type: string
  status: string
  attempt_count: number
  last_error: string | null
  created_at: string
}

interface BlogPipelineRow {
  id: string
  slug: string
  topic: string
  discipline_slug: string
  state: string
  is_pilot: boolean
  blocking_reasons: string[]
  updated_at: string
}

interface AuditLogRow {
  id: string
  subsystem: string
  severity: string
  action: string
  entity_id: string | null
  created_at: string
}

export const AdminOperations: FC = () => {
  const { user, loading: authLoading } = useAuth()
  const [isAdmin, setIsAdmin] = useState<boolean>(false)
  const [checkingAdmin, setCheckingAdmin] = useState<boolean>(true)
  const [config, setConfig] = useState<AutomationConfigRow | null>(null)
  const [reports, setReports] = useState<JobReportRow[]>([])
  const [indexingQueue, setIndexingQueue] = useState<IndexingQueueRow[]>([])
  const [blogItems, setBlogItems] = useState<BlogPipelineRow[]>([])
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([])
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [schemaPendingNotice, setSchemaPendingNotice] = useState<string | null>(null)

  useSchema(null, 'admin-ops-meta', {
    title: 'Admin Operations & Automation Controls | Castallio One',
    robots: 'noindex, nofollow',
  })

  const loadAdminData = useCallback(async (userId: string) => {
    const { data: adminRow } = await supabase
      .from('admin_users')
      .select('user_id')
      .eq('user_id', userId)
      .maybeSingle()

    if (!adminRow) {
      setIsAdmin(false)
      setCheckingAdmin(false)
      return
    }

    setIsAdmin(true)

    const [cfgRes, repRes, idxRes, blogRes, logRes] = await Promise.all([
      supabase.from('automation_config').select('*').eq('id', 'default').maybeSingle(),
      supabase
        .from('job_reports')
        .select('id, job_id, reason_code, details, status, created_at')
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('indexing_notifications_queue')
        .select('id, target_url, notification_type, status, attempt_count, last_error, created_at')
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('blog_pipeline_items')
        .select('id, slug, topic, discipline_slug, state, is_pilot, blocking_reasons, updated_at')
        .order('updated_at', { ascending: false })
        .limit(20),
      supabase
        .from('automation_audit_logs')
        .select('id, subsystem, severity, action, entity_id, created_at')
        .order('created_at', { ascending: false })
        .limit(25),
    ])

    if (cfgRes.error) {
      setSchemaPendingNotice(
        'Operations tables are awaiting Supabase migration deployment (20261208000001–000003).'
      )
    } else if (cfgRes.data) {
      setSchemaPendingNotice(null)
      setConfig(cfgRes.data as AutomationConfigRow)
    }

    if (repRes.data) setReports(repRes.data as JobReportRow[])
    if (idxRes.data) setIndexingQueue(idxRes.data as IndexingQueueRow[])
    if (blogRes.data) setBlogItems(blogRes.data as BlogPipelineRow[])
    if (logRes.data) setAuditLogs(logRes.data as AuditLogRow[])
    setCheckingAdmin(false)
  }, [])

  useEffect(() => {
    if (authLoading || !user) return
    let active = true
    void Promise.resolve().then(async () => {
      if (!active) return
      await loadAdminData(user.id)
    })
    return () => {
      active = false
    }
  }, [authLoading, user, loadAdminData])

  const updateConfigField = async (patch: Partial<AutomationConfigRow>) => {
    if (!config || !user) return
    setStatusMessage(null)

    // Guardrail: cannot enable autopublish before 3 pilots are marked reviewed
    if (patch.autopublish_enabled && !config.pilot_articles_reviewed && !patch.pilot_articles_reviewed) {
      setStatusMessage(
        'Release gate blocked: Confirm that the 3 pilot drafts have been reviewed before enabling autopublishing.'
      )
      return
    }

    const { error } = await supabase
      .from('automation_config')
      .update({
        ...patch,
        updated_by: user.id,
        updated_at: new Date().toISOString(),
      })
      .eq('id', 'default')

    if (error) {
      setStatusMessage(`Update failed: ${error.message}`)
      return
    }

    await supabase.from('automation_audit_logs').insert({
      subsystem: 'admin_control',
      severity: 'info',
      action: 'automation_config_updated',
      actor_user_id: user.id,
      details: patch,
    })

    setConfig((prev) => (prev ? { ...prev, ...patch } : prev))
    setStatusMessage('Automation settings updated and recorded in audit log.')
  }

  const resolveReport = async (reportId: string, nextStatus: 'resolved' | 'dismissed') => {
    if (!user) return
    const { error } = await supabase
      .from('job_reports')
      .update({ status: nextStatus, resolved_by: user.id, resolved_at: new Date().toISOString() })
      .eq('id', reportId)
    if (!error) {
      setReports((prev) =>
        prev.map((r) => (r.id === reportId ? { ...r, status: nextStatus } : r))
      )
      setStatusMessage(`Report marked ${nextStatus}.`)
    }
  }

  if (authLoading || (user && checkingAdmin)) {
    return (
      <main className="ao-page">
        <div className="ao-container">
          <p>Verifying administrator authorization...</p>
        </div>
      </main>
    )
  }

  if (!user || !isAdmin) {
    return (
      <main className="ao-page">
        <div className="ao-container">
          <section className="ao-card">
            <h1>Administrator Access Required</h1>
            <p>
              This operations dashboard is restricted to authorized accounts in{' '}
              <code>public.admin_users</code>.
            </p>
            <div style={{ display: 'flex', gap: '10px', marginTop: '14px' }}>
              <Link to="/signin?returnTo=/admin/operations" className="ao-btn-primary">
                Sign In
              </Link>
              <Link to="/" className="ao-btn-secondary">
                Return to Homepage
              </Link>
            </div>
          </section>
        </div>
      </main>
    )
  }

  return (
    <div className="ao-page">
      <header className="ao-header">
        <div className="ao-container ao-header-inner">
          <div>
            <h1>Castallio One — Discovery &amp; Publishing Operations</h1>
            <p>Monitor lifecycle automation, Indexing API queue, data review flags, and blog gates.</p>
          </div>
          <div style={{ display: 'flex', gap: '10px' }}>
            <button type="button" className="ao-btn-secondary" onClick={() => user && void loadAdminData(user.id)}>
              Refresh
            </button>
            <Link to="/" className="ao-btn-secondary">
              Public Site
            </Link>
          </div>
        </div>
      </header>

      <main className="ao-container ao-main">
        {schemaPendingNotice && (
          <div className="ao-banner ao-banner-warn" role="status">
            {schemaPendingNotice}
          </div>
        )}
        {statusMessage && (
          <div className="ao-banner ao-banner-info" role="status">
            {statusMessage}
          </div>
        )}

        {/* Controls & Kill Switch */}
        <section className="ao-card" aria-labelledby="ao-controls-title">
          <h2 id="ao-controls-title">Automation Safety Controls &amp; Release Gate</h2>
          {config ? (
            <div className="ao-controls-grid">
              <div className="ao-control-box">
                <h3>Emergency Pause Switch</h3>
                <p>Immediately halts automated lifecycle dispatches and blog scheduling.</p>
                <button
                  type="button"
                  className={config.emergency_pause ? 'ao-btn-danger' : 'ao-btn-secondary'}
                  onClick={() => void updateConfigField({ emergency_pause: !config.emergency_pause })}
                >
                  {config.emergency_pause ? 'PAUSED — Click to Resume' : 'Active — Pause Automation'}
                </button>
              </div>

              <div className="ao-control-box">
                <h3>3 Pilot Articles Reviewed Gate</h3>
                <p>Confirm factual review of all 3 multidisciplinary pilot drafts before enabling autopublish.</p>
                <button
                  type="button"
                  className="ao-btn-secondary"
                  onClick={() =>
                    void updateConfigField({ pilot_articles_reviewed: !config.pilot_articles_reviewed })
                  }
                >
                  {config.pilot_articles_reviewed ? 'Pilots Marked Reviewed ✓' : 'Mark 3 Pilots Reviewed'}
                </button>
              </div>

              <div className="ao-control-box">
                <h3>Validated Blog Autopublishing</h3>
                <p>Disabled by default. Publishes validated non-overlapping guides into existing /blog/.</p>
                <button
                  type="button"
                  className={config.autopublish_enabled ? 'ao-btn-primary' : 'ao-btn-secondary'}
                  onClick={() =>
                    void updateConfigField({ autopublish_enabled: !config.autopublish_enabled })
                  }
                >
                  {config.autopublish_enabled ? 'Autopublish ENABLED' : 'Autopublish DISABLED'}
                </button>
              </div>

              <div className="ao-control-box">
                <h3>Quotas &amp; Budget Limits</h3>
                <ul className="ao-kv-list">
                  <li>Monthly budget: \${config.monthly_budget_usd} (Spend: \${config.monthly_spend_usd})</li>
                  <li>Max weekly publications: {config.max_publications_per_week}</li>
                  <li>Indexing API daily quota: {config.indexing_daily_quota}</li>
                  <li>Stale job reconfirmation: {config.stale_job_reconfirm_days} days</li>
                </ul>
              </div>
            </div>
          ) : (
            <p className="ao-muted">Default safe state: Autopublish DISABLED until migrations are applied.</p>
          )}
        </section>

        {/* Job Reports Queue */}
        <section className="ao-card" aria-labelledby="ao-reports-title">
          <h2 id="ao-reports-title">User Job Reports &amp; Moderation Queue ({reports.length})</h2>
          {reports.length === 0 ? (
            <p className="ao-muted">No open user reports.</p>
          ) : (
            <table className="ao-table">
              <thead>
                <tr>
                  <th>Job ID</th>
                  <th>Reason</th>
                  <th>Details</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {reports.map((r) => (
                  <tr key={r.id}>
                    <td><code>{r.job_id.slice(0, 8)}</code></td>
                    <td>{r.reason_code}</td>
                    <td>{r.details || '—'}</td>
                    <td>{r.status}</td>
                    <td>
                      {r.status === 'open' && (
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button type="button" className="ao-btn-xs" onClick={() => void resolveReport(r.id, 'resolved')}>
                            Resolve
                          </button>
                          <button type="button" className="ao-btn-xs" onClick={() => void resolveReport(r.id, 'dismissed')}>
                            Dismiss
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {/* Indexing Queue */}
        <section className="ao-card" aria-labelledby="ao-indexing-title">
          <h2 id="ao-indexing-title">Google Indexing API Queue — JobPosting URLs Only ({indexingQueue.length})</h2>
          {indexingQueue.length === 0 ? (
            <p className="ao-muted">No indexing notifications queued yet.</p>
          ) : (
            <table className="ao-table">
              <thead>
                <tr>
                  <th>Target Job URL</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Last Error</th>
                </tr>
              </thead>
              <tbody>
                {indexingQueue.map((item) => (
                  <tr key={item.id}>
                    <td><code>{item.target_url}</code></td>
                    <td>{item.notification_type}</td>
                    <td>{item.status}</td>
                    <td>{item.attempt_count}</td>
                    <td>{item.last_error || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {/* Blog Pipeline */}
        <section className="ao-card" aria-labelledby="ao-blog-title">
          <h2 id="ao-blog-title">Blog Publishing Pipeline ({blogItems.length})</h2>
          {blogItems.length === 0 ? (
            <p className="ao-muted">
              3 pilot articles are staged locally in <code>scripts/seo-generator/pilot-articles.json</code> and
              rendered in <code>docs/seo/pilots/</code> for review.
            </p>
          ) : (
            <table className="ao-table">
              <thead>
                <tr>
                  <th>Slug</th>
                  <th>Discipline</th>
                  <th>State</th>
                  <th>Pilot</th>
                  <th>Blocking Reasons</th>
                </tr>
              </thead>
              <tbody>
                {blogItems.map((b) => (
                  <tr key={b.id}>
                    <td><code>{b.slug}</code></td>
                    <td>{b.discipline_slug}</td>
                    <td>{b.state}</td>
                    <td>{b.is_pilot ? 'Yes' : 'No'}</td>
                    <td>{(b.blocking_reasons || []).join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {/* Audit Logs */}
        <section className="ao-card" aria-labelledby="ao-logs-title">
          <h2 id="ao-logs-title">Recent Automation Audit Logs ({auditLogs.length})</h2>
          {auditLogs.length === 0 ? (
            <p className="ao-muted">No audit log entries recorded yet.</p>
          ) : (
            <table className="ao-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Subsystem</th>
                  <th>Severity</th>
                  <th>Action</th>
                  <th>Entity</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((l) => (
                  <tr key={l.id}>
                    <td>{new Date(l.created_at).toLocaleString('en-IN')}</td>
                    <td>{l.subsystem}</td>
                    <td>{l.severity}</td>
                    <td>{l.action}</td>
                    <td><code>{l.entity_id || '—'}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </main>
    </div>
  )
}

export default AdminOperations
