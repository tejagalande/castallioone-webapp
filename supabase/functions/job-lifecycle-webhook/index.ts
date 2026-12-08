/**
 * Supabase Edge Function: job-lifecycle-webhook
 * ---------------------------------------------
 * Receives Database Webhook inserts from `public.job_lifecycle_events` and:
 *   1. Verifies shared webhook secret (`JOB_LIFECYCLE_WEBHOOK_SECRET`).
 *   2. Checks `automation_config.emergency_pause` before executing.
 *   3. Dispatches a GitHub Actions `repository_dispatch` (`job_lifecycle_changed`) to refresh
 *      affected static job pages, sitemaps, and eligible Google Indexing API notifications.
 *   4. Records honest status in `automation_audit_logs` (never fakes success when secrets are missing).
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 })
  }

  const webhookSecret = Deno.env.get('JOB_LIFECYCLE_WEBHOOK_SECRET')
  const authHeader = req.headers.get('x-webhook-secret') || ''
  if (!webhookSecret || authHeader !== webhookSecret) {
    return new Response(JSON.stringify({ error: 'Unauthorized webhook call' }), { status: 401 })
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const githubToken = Deno.env.get('GITHUB_DISPATCH_TOKEN')
  const githubRepo = Deno.env.get('GITHUB_REPO') // e.g. "pyrusmedia/castallioone-webapp"

  if (!supabaseUrl || !serviceKey) {
    return new Response(
      JSON.stringify({ status: 'unconfigured', missing: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'] }),
      { status: 503 }
    )
  }

  const supabase = createClient(supabaseUrl, serviceKey)
  const payload = await req.json().catch(() => ({}))
  const record = payload.record || payload

  // Respect emergency pause kill-switch
  const { data: config } = await supabase
    .from('automation_config')
    .select('emergency_pause')
    .eq('id', 'default')
    .maybeSingle()

  if (config?.emergency_pause) {
    await supabase.from('automation_audit_logs').insert({
      subsystem: 'job_lifecycle',
      severity: 'warning',
      action: 'skipped_emergency_pause',
      entity_id: String(record?.job_id || ''),
      details: { event_type: record?.event_type },
    })
    return new Response(JSON.stringify({ status: 'paused' }), { status: 200 })
  }

  if (!githubToken || !githubRepo) {
    await supabase.from('automation_audit_logs').insert({
      subsystem: 'job_lifecycle',
      severity: 'warning',
      action: 'dispatch_unconfigured',
      entity_id: String(record?.job_id || ''),
      details: { missing: ['GITHUB_DISPATCH_TOKEN', 'GITHUB_REPO'] },
    })
    return new Response(
      JSON.stringify({ status: 'unconfigured', missing: ['GITHUB_DISPATCH_TOKEN', 'GITHUB_REPO'] }),
      { status: 202 }
    )
  }

  const dispatchRes = await fetch(`https://api.github.com/repos/${githubRepo}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${githubToken}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      event_type: 'job_lifecycle_changed',
      client_payload: {
        job_id: record?.job_id,
        lifecycle_event: record?.event_type,
      },
    }),
  })

  await supabase.from('automation_audit_logs').insert({
    subsystem: 'job_lifecycle',
    severity: dispatchRes.ok ? 'info' : 'error',
    action: dispatchRes.ok ? 'github_dispatch_triggered' : 'github_dispatch_failed',
    entity_id: String(record?.job_id || ''),
    details: { http_status: dispatchRes.status, event_type: record?.event_type },
  })

  return new Response(
    JSON.stringify({ status: dispatchRes.ok ? 'dispatched' : 'failed', httpStatus: dispatchRes.status }),
    { status: dispatchRes.ok ? 200 : 502 }
  )
})
