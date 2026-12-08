#!/usr/bin/env node
import { exportJobs } from './export-jobs.mjs'
import { generatePages } from './generate-seo-pages.mjs'
import { exportBlogs } from './export-blogs.mjs'
import { generateBlogPages } from './generate-blog-pages.mjs'
import { runDataAudit } from './audit-and-backfill.mjs'
import { getIndexingApiConfigStatus } from './indexing-api.mjs'
import { checkAssetLinksStatus } from './verify-assetlinks.mjs'

async function runPipeline() {
  console.log('==============================================')
  console.log('🚀 Castallio One Multidisciplinary SEO & Discovery Pipeline')
  console.log('==============================================\n')

  try {
    await exportJobs()
  } catch (err) {
    console.warn('⚠️ Supabase jobs export notice:', err.message)
    console.log('👉 Proceeding with existing jobs.json snapshot...')
  }

  try {
    await exportBlogs()
  } catch (err) {
    console.warn('⚠️ Supabase blogs export notice:', err.message)
    console.log('👉 Proceeding with existing blogs.json snapshot...')
  }

  // 1. Dry-run data accuracy audit
  const audit = runDataAudit()
  console.log(
    `🔎 Data audit: ${audit.summary.indexableUniqueListings} active listings, ${audit.summary.locationCorrectionsCount} location flags, ${audit.summary.salaryFlagsCount} salary flags.`
  )

  // 2. Generate normalized job directories, individual job pages & sitemaps (prunes stale paths)
  const jobResult = generatePages()
  console.log(
    `✅ Job pages: ${jobResult.generatedPages.size} generated (${jobResult.uniqueListings} active listings, ${jobResult.closedArchivedCount} closed archives).`
  )

  // 3. Generate canonical /blog/ pages & blog sitemap (removes duplicate /resources copies)
  const blogResult = generateBlogPages()
  console.log(`✅ Blog pages: ${blogResult.generatedCount} canonical articles generated under public/blog/.`)

  // 4. Honest operational configuration status checks
  const idxStatus = getIndexingApiConfigStatus()
  const appLinksStatus = checkAssetLinksStatus()
  console.log(`ℹ️ Google Indexing API configured: ${idxStatus.configured ? 'YES' : `NO (missing: ${idxStatus.missingEnvVars.join(', ')})`}`)
  console.log(`ℹ️ Android App Links status: ${appLinksStatus.status}`)

  console.log('\n==============================================')
  console.log('✅ Pipeline Completed Cleanly!')
  console.log('==============================================')
}

runPipeline()
