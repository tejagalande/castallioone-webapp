import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createClient } from '@supabase/supabase-js'
import { normalizeJobRecord } from '../../src/lib/normalization/index.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const rootDir = path.resolve(__dirname, '../../')

function loadEnv() {
  const envPath = path.join(rootDir, '.env')
  const envVars = {}
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n')
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eqIdx = trimmed.indexOf('=')
      if (eqIdx !== -1) {
        envVars[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim()
      }
    }
  }
  return { ...process.env, ...envVars }
}

/**
 * Exports jobs from Supabase using the safe `get_public_jobs_catalog` RPC (which exposes
 * real employer names without relaxing companies RLS), preserving all raw salary/location
 * fields for accurate downstream normalization.
 */
export async function exportJobs() {
  const env = loadEnv()
  const supabaseUrl = env.VITE_SUPABASE_URL
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY || env.VITE_SUPABASE_ANON_KEY

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Supabase credentials missing in environment (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)')
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false },
  })

  console.log('🔄 Fetching jobs catalog from Supabase...')

  let rawRows = []
  const rpcRes = await supabase.rpc('get_public_jobs_catalog', {
    p_limit: 500,
    p_offset: 0,
    p_include_closed: true,
  })

  if (!rpcRes.error && Array.isArray(rpcRes.data)) {
    rawRows = rpcRes.data
    console.log(`📋 Loaded ${rawRows.length} job records via get_public_jobs_catalog() RPC.`)
  } else {
    console.warn('⚠️ get_public_jobs_catalog RPC unavailable; falling back to create_job_post query.')
    const { data, error } = await supabase
      .from('create_job_post')
      .select(
        'id, company_id, title, category, project_type, project_types, experience, work_type, location, locations, employment_type, salary_min, salary_max, salary_period, number_of_openings, job_description, technical_requirements, responsibilities, about_us, status, expires_at, created_at, updated_at'
      )
      .in('status', ['active', 'closed', 'expired'])
      .order('created_at', { ascending: false })
      .limit(500)

    if (error) {
      throw new Error(`Error querying create_job_post: ${error.message}`)
    }
    rawRows = data || []

    // Attempt company name enrichment if service role key is configured
    const companyIds = Array.from(new Set(rawRows.map((j) => j.company_id).filter(Boolean)))
    if (companyIds.length > 0) {
      const { data: comps } = await supabase
        .from('companies')
        .select('id, name, logo_url, website, size')
        .in('id', companyIds)
      if (comps && comps.length > 0) {
        const compMap = new Map(comps.map((c) => [c.id, c]))
        rawRows = rawRows.map((j) => {
          const c = compMap.get(j.company_id)
          return c
            ? {
                ...j,
                company_name: c.name,
                company_logo_url: c.logo_url,
                company_website: c.website,
              }
            : j
        })
      }
    }
  }

  // Validate normalization summary before writing raw export snapshot
  const normalizedPreview = rawRows.map((row) => normalizeJobRecord(row))
  const eligibleCount = normalizedPreview.filter((j) => j.isIndexableJob).length
  const reviewCount = normalizedPreview.filter((j) => j.needsReview).length
  console.log(`✅ Normalized ${rawRows.length} records (${eligibleCount} eligible active, ${reviewCount} flagged for review).`)

  const outFilePath = path.join(__dirname, 'jobs.json')
  fs.writeFileSync(outFilePath, JSON.stringify(rawRows, null, 2), 'utf8')
  console.log(`💾 Exported snapshot to ${outFilePath}`)
  return rawRows
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  exportJobs().catch((err) => {
    console.error('❌ export-jobs failed:', err.message)
    process.exit(1)
  })
}
