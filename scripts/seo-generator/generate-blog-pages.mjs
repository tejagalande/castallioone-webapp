#!/usr/bin/env node
/**
 * Castallio One — Static Blog Page & Sitemap Generator
 * ----------------------------------------------------
 * Generates clean, crawlable static HTML pages for published articles from the
 * EXISTING `blogs` database export (`blogs.json`) into `public/blog/`:
 *   - public/blog/index.html
 *   - public/blog/{slug}/index.html
 *   - public/sitemap-blogs.xml
 *   - Updates public/sitemap-index.xml & public/llms.txt
 *
 * Fixes applied:
 *   - Single canonical URL (`https://www.castallioone.com/blog/{slug}`), removing duplicate `/resources/` static copies (handled by 301 in .htaccess).
 *   - Removes broken `<script type="module" src="/src/main.tsx">` and stale `/assets/index-*.css` links.
 *   - Strips raw markdown (`**`) from excerpts and meta descriptions.
 *   - Normalizes legacy `/jobs/india/{state}/{city}` internal links to valid `/jobs/{state}/{city}/`.
 *   - Emits BlogPosting + BreadcrumbList JSON-LD ONLY (zero JobPosting markup on blog pages).
 *   - Never submits blog URLs to Google's Indexing API.
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { SITE_BASE_URL, getTaxonomy } from '../../src/lib/normalization/index.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const rootDir = path.resolve(__dirname, '../../')

const DEFAULT_BASE_URL = (process.env.SITE_BASE_URL || SITE_BASE_URL).replace(/\/$/, '')

function escapeHtml(str) {
  if (!str) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

function stripMarkdown(str) {
  return String(str || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeInternalLink(url) {
  if (!url) return '/jobs/'
  if (url.startsWith('/jobs/india/')) {
    const fixed = url.replace('/jobs/india/', '/jobs/')
    return fixed.endsWith('/') ? fixed : `${fixed}/`
  }
  return url
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
  } catch {
    return String(iso || '')
  }
}

function safeJsonLd(obj) {
  return JSON.stringify(obj, null, 2).replace(/</g, '\\u003c')
}

function renderMarkdownToHtml(markdown) {
  if (!markdown) return ''
  const lines = markdown.split('\n')
  const out = []
  let inUl = false
  let inOl = false

  function closeLists() {
    if (inUl) {
      out.push('</ul>')
      inUl = false
    }
    if (inOl) {
      out.push('</ol>')
      inOl = false
    }
  }

  function inlineFormat(text) {
    return text
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/__(.+?)__/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|\/[^)\s]*)\)/g, (_, label, href) => {
        const cleanHref = href.startsWith('/') ? normalizeInternalLink(href) : href
        const rel = href.startsWith('http') ? ' target="_blank" rel="noopener noreferrer"' : ''
        return `<a href="${cleanHref}"${rel}>${label}</a>`
      })
      .replace(/`([^`]+)`/g, '<code>$1</code>')
  }

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) {
      closeLists()
      continue
    }
    if (line.startsWith('### ')) {
      closeLists()
      out.push(`<h3>${inlineFormat(escapeHtml(line.slice(4)))}</h3>`)
      continue
    }
    if (line.startsWith('## ')) {
      closeLists()
      out.push(`<h2>${inlineFormat(escapeHtml(line.slice(3)))}</h2>`)
      continue
    }
    if (line.startsWith('# ')) {
      closeLists()
      continue
    }
    if (line.startsWith('- ') || line.startsWith('* ')) {
      if (inOl) {
        out.push('</ol>')
        inOl = false
      }
      if (!inUl) {
        out.push('<ul>')
        inUl = true
      }
      out.push(`<li>${inlineFormat(escapeHtml(line.slice(2).trim()))}</li>`)
      continue
    }
    const olMatch = line.match(/^\d+\.\s+(.+)$/)
    if (olMatch) {
      if (inUl) {
        out.push('</ul>')
        inUl = false
      }
      if (!inOl) {
        out.push('<ol>')
        inOl = true
      }
      out.push(`<li>${inlineFormat(escapeHtml(olMatch[1]))}</li>`)
      continue
    }
    if (line.startsWith('> ')) {
      closeLists()
      out.push(`<blockquote><p>${inlineFormat(escapeHtml(line.slice(2)))}</p></blockquote>`)
      continue
    }
    closeLists()
    out.push(`<p>${inlineFormat(escapeHtml(line))}</p>`)
  }
  closeLists()
  return out.join('\n')
}

function buildCleanExcerpt(post) {
  const raw = stripMarkdown(post.excerpt || '')
  // If excerpt uses the old repetitive boilerplate opening, extract a more specific summary from body headings/paragraphs
  if (raw.startsWith('If you are exploring ') && raw.includes('begin by understanding the responsibilities behind the title')) {
    const bodyParagraphs = String(post.content || '')
      .split(/\r?\n\r?\n/)
      .map((p) => stripMarkdown(p))
      .filter((p) => p.length > 50 && !p.startsWith('#') && !p.startsWith('If you are exploring '))
    if (bodyParagraphs.length > 0) {
      return bodyParagraphs[0].slice(0, 200)
    }
  }
  return raw
}

export function renderPostHtml(post, allPosts, baseUrl = DEFAULT_BASE_URL) {
  const canonicalUrl = `${baseUrl}/blog/${post.slug}`
  const baseTitle = post.seo_title || post.title
  const seoTitle = baseTitle.includes('Castallio One') ? baseTitle : `${baseTitle} | Castallio One`
  const cleanExcerpt = buildCleanExcerpt(post)
  const metaDesc = stripMarkdown(post.meta_description || cleanExcerpt).slice(0, 158)
  const isUpdated =
    post.updated_at &&
    post.published_at &&
    new Date(post.updated_at).getTime() - new Date(post.published_at).getTime() > 86400000

  const graph = [
    {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: post.title,
      description: metaDesc,
      image: post.featured_image_url || `${baseUrl}/favicon-512x512.png`,
      author: {
        '@type': 'Organization',
        name: post.author_name || 'Castallio One Editorial Team',
      },
      publisher: {
        '@type': 'Organization',
        name: 'Castallio One',
        url: `${baseUrl}/`,
        logo: {
          '@type': 'ImageObject',
          url: `${baseUrl}/favicon-512x512.png`,
        },
      },
      datePublished: post.published_at,
      dateModified: post.updated_at || post.published_at,
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': canonicalUrl,
      },
      keywords: [post.primary_keyword, ...(post.secondary_keywords || [])].filter(Boolean).join(', '),
      wordCount: post.word_count || undefined,
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${baseUrl}/` },
        { '@type': 'ListItem', position: 2, name: 'Blog', item: `${baseUrl}/blog` },
        { '@type': 'ListItem', position: 3, name: post.title, item: canonicalUrl },
      ],
    },
  ]

  const contentHtml = renderMarkdownToHtml(post.content)

  let faqHtml = ''
  if (Array.isArray(post.faq) && post.faq.length > 0) {
    faqHtml = `<section class="blog-faq" aria-labelledby="blog-faq-title">
      <h2 id="blog-faq-title">Frequently asked questions</h2>
      ${post.faq
        .map(
          (f) => `<details class="blog-faq-item">
            <summary>${escapeHtml(f.question)}</summary>
            <p>${escapeHtml(f.answer)}</p>
          </details>`
        )
        .join('')}
    </section>`
  }

  let internalLinksHtml = ''
  if (Array.isArray(post.internal_links) && post.internal_links.length > 0) {
    internalLinksHtml = `<section class="blog-links-section" aria-labelledby="blog-related-title">
      <h3 id="blog-related-title">Related Job Directories on Castallio One</h3>
      <ul>${post.internal_links
        .map((l) => `<li><a href="${escapeHtml(normalizeInternalLink(l.url))}">${escapeHtml(l.label)}</a></li>`)
        .join('')}</ul>
    </section>`
  }

  let externalLinksHtml = ''
  if (Array.isArray(post.external_links) && post.external_links.length > 0) {
    externalLinksHtml = `<section class="blog-links-section" aria-labelledby="blog-sources-title">
      <h3 id="blog-sources-title">Authoritative Sources &amp; References</h3>
      <ul>${post.external_links
        .map((l) => `<li><a href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label)}</a></li>`)
        .join('')}</ul>
    </section>`
  }

  const sameCat = allPosts.filter((p) => p.slug !== post.slug && p.category === post.category)
  const otherCat = allPosts.filter((p) => p.slug !== post.slug && p.category !== post.category)
  const relatedPosts = [...sameCat, ...otherCat].slice(0, 3)

  const relatedHtml = relatedPosts.length
    ? `<section class="blog-related-articles">
        <h3>More AEC Career Guides</h3>
        <div class="blog-related-grid">
          ${relatedPosts
            .map(
              (rp) => `<a href="/blog/${escapeHtml(rp.slug)}" class="blog-related-card">
                <span class="blog-related-cat">${escapeHtml(rp.category)}</span>
                <h4>${escapeHtml(rp.title)}</h4>
                <span class="blog-related-time">${rp.reading_time_minutes || 5} min read →</span>
              </a>`
            )
            .join('')}
        </div>
      </section>`
    : ''

  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(seoTitle)}</title>
  <meta name="description" content="${escapeHtml(metaDesc)}">
  <meta name="robots" content="${escapeHtml(post.robots || 'index, follow')}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <meta property="og:type" content="article">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta property="og:title" content="${escapeHtml(seoTitle)}">
  <meta property="og:description" content="${escapeHtml(metaDesc)}">
  <meta property="og:image" content="${escapeHtml(post.featured_image_url || `${baseUrl}/favicon-512x512.png`)}">
  <meta property="og:site_name" content="Castallio One">
  <meta property="article:published_time" content="${escapeHtml(post.published_at)}">
  <meta property="article:modified_time" content="${escapeHtml(post.updated_at || post.published_at)}">
  <meta name="twitter:card" content="summary_large_image">
  <script type="application/ld+json">${safeJsonLd(graph)}</script>
  <link rel="icon" type="image/png" href="/favicon-48x48.png">
  <style>
    body{margin:0;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;background:#fdfdfd;color:#1e293b;line-height:1.65}
    .blog-header{background:#fff;border-bottom:1px solid #e2e8f0;padding:14px 20px;position:sticky;top:0;z-index:50}
    .blog-header-inner{max-width:1040px;margin:0 auto;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px}
    .blog-brand{display:flex;align-items:center;gap:8px;text-decoration:none;color:#00418f;font-weight:700;font-size:17px}
    .blog-brand-icon{width:28px;height:28px;border-radius:6px}
    .blog-nav{display:flex;flex-wrap:wrap;gap:14px;align-items:center;font-size:14px;font-weight:600}
    .blog-nav a{color:#0f172a;text-decoration:none}
    .blog-signin-btn{background:#00418f;color:#fff !important;padding:8px 16px;border-radius:6px}
    .blog-article-wrap{max-width:840px;margin:0 auto;padding:28px 18px 60px}
    .blog-breadcrumb{font-size:13px;color:#64748b;margin-bottom:20px;display:flex;flex-wrap:wrap;gap:6px}
    .blog-breadcrumb a{color:#00418f;text-decoration:none}
    .blog-category-chip{display:inline-block;font-size:12px;font-weight:700;color:#00418f;background:#e8f0fb;padding:4px 10px;border-radius:6px;text-transform:uppercase;margin-bottom:12px}
    h1{font-size:30px;line-height:1.25;color:#0f172a;margin:0 0 14px}
    .blog-article-meta{display:flex;flex-wrap:wrap;gap:8px;font-size:13.5px;color:#64748b;margin-bottom:24px;padding-bottom:18px;border-bottom:1px solid #e2e8f0}
    .blog-article-body{font-size:16px;color:#334155;line-height:1.75}
    .blog-article-body h2{font-size:22px;color:#0f172a;margin:32px 0 12px}
    .blog-article-body h3{font-size:18px;color:#1e293b;margin:22px 0 10px}
    .blog-article-body a{color:#00418f}
    .blog-faq{margin:36px 0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:20px}
    .blog-faq-item{margin-bottom:10px;background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px}
    .blog-faq-item summary{font-weight:600;cursor:pointer;color:#0f172a}
    .blog-links-section{margin-top:20px;padding:16px 18px;background:#fff;border:1px solid #e2e8f0;border-radius:10px}
    .blog-links-section a{color:#00418f;text-decoration:none;font-weight:600}
    .blog-cta{background:#00418f;color:#fff;border-radius:12px;padding:28px 22px;text-align:center;margin:36px 0}
    .blog-cta-btn{display:inline-block;background:#fff;color:#00418f;font-weight:700;font-size:14px;padding:10px 22px;border-radius:8px;text-decoration:none}
    .blog-related-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px}
    .blog-related-card{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:14px;text-decoration:none;color:inherit}
    .blog-related-cat{font-size:11px;font-weight:700;color:#00418f;text-transform:uppercase}
    .blog-related-card h4{margin:6px 0 8px;font-size:14px;color:#0f172a}
    .blog-related-time{font-size:12px;color:#0284c7;font-weight:600}
    .blog-footer{background:#f8fafc;border-top:1px solid #e2e8f0;padding:24px 18px;text-align:center;font-size:13px;color:#64748b}
    .blog-footer a{color:#475569;text-decoration:none;margin:0 8px}
  </style>
</head>
<body>
  <header class="blog-header">
    <div class="blog-header-inner">
      <a href="/" class="blog-brand">
        <img src="/app_icon.png" alt="Castallio One" class="blog-brand-icon">
        <span>Castallio One</span>
      </a>
      <nav class="blog-nav" aria-label="Primary navigation">
        <a href="/jobs/">Find Jobs</a>
        <a href="/hire/">Hire Talent</a>
        <a href="/blog">Career Guides</a>
        <a href="/signin" class="blog-signin-btn">Sign In</a>
      </nav>
    </div>
  </header>
  <main class="blog-article-wrap">
    <nav class="blog-breadcrumb" aria-label="Breadcrumb">
      <a href="/">Home</a><span>/</span><a href="/blog">Blog</a><span>/</span><span>${escapeHtml(post.category)}</span>
    </nav>
    <article>
      <span class="blog-category-chip">${escapeHtml(post.category)}</span>
      <h1>${escapeHtml(post.title)}</h1>
      <div class="blog-article-meta">
        <span>By <strong>${escapeHtml(post.author_name || 'Castallio One Editorial Team')}</strong></span>
        <span>•</span>
        <span>Published <time datetime="${escapeHtml(post.published_at)}">${formatDate(post.published_at)}</time></span>
        ${isUpdated ? `<span>•</span><span>Updated <time datetime="${escapeHtml(post.updated_at)}">${formatDate(post.updated_at)}</time></span>` : ''}
        <span>•</span>
        <span>${post.reading_time_minutes || 5} min read</span>
      </div>
      <div class="blog-article-body">${contentHtml}</div>
      ${faqHtml}
      ${internalLinksHtml}
      ${externalLinksHtml}
      <aside class="blog-cta">
        <h3>Explore Active Architecture, Engineering &amp; Construction Jobs</h3>
        <p>Browse current openings across Civil, Architecture, Interior Design, Mechanical, Electrical, MEP, Project Management, and BIM.</p>
        <a href="/jobs/" class="blog-cta-btn">Browse Active Jobs</a>
      </aside>
      ${relatedHtml}
    </article>
  </main>
  <footer class="blog-footer">
    <p>&copy; ${new Date().getFullYear()} Castallio One. Multidisciplinary hiring for Architecture, Engineering &amp; Construction.</p>
    <div>
      <a href="/jobs/">Jobs Directory</a>
      <a href="/hire/">Hire Talent</a>
      <a href="/blog">Blog</a>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms</a>
    </div>
  </footer>
</body>
</html>`
}

function renderBlogListHtml(posts, baseUrl = DEFAULT_BASE_URL) {
  const canonicalUrl = `${baseUrl}/blog`
  const title = 'Castallio One Blog | Architecture, Engineering & Construction Career Guides'
  const description =
    'Practical career guides, portfolio checklists, and interview preparation across Civil, Architecture, Interior Design, Mechanical, Electrical, MEP, Project Management, and BIM.'

  const schema = [
    {
      '@context': 'https://schema.org',
      '@type': 'Blog',
      '@id': `${canonicalUrl}#blog`,
      name: 'The Castallio One AEC Blog',
      description,
      url: canonicalUrl,
      publisher: {
        '@type': 'Organization',
        name: 'Castallio One',
        url: `${baseUrl}/`,
      },
      blogPost: posts.slice(0, 15).map((p) => ({
        '@type': 'BlogPosting',
        headline: p.title,
        url: `${baseUrl}/blog/${p.slug}`,
        datePublished: p.published_at,
        description: buildCleanExcerpt(p),
      })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${baseUrl}/` },
        { '@type': 'ListItem', position: 2, name: 'Blog', item: canonicalUrl },
      ],
    },
  ]

  const cards = posts
    .map(
      (p) => `<article class="blog-card">
        <span class="blog-category-chip">${escapeHtml(p.category)}</span>
        <h2><a href="/blog/${escapeHtml(p.slug)}">${escapeHtml(p.title)}</a></h2>
        <p>${escapeHtml(buildCleanExcerpt(p))}</p>
        <div class="blog-card-footer">
          <span>${formatDate(p.published_at)} · ${p.reading_time_minutes || 5} min read</span>
          <a href="/blog/${escapeHtml(p.slug)}" class="blog-read-link">Read Guide →</a>
        </div>
      </article>`
    )
    .join('')

  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <meta name="robots" content="index, follow">
  <script type="application/ld+json">${safeJsonLd(schema)}</script>
  <link rel="icon" type="image/png" href="/favicon-48x48.png">
  <style>
    body{margin:0;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;background:#f8fafc;color:#0f172a;line-height:1.6}
    .blog-header{background:#fff;border-bottom:1px solid #e2e8f0;padding:14px 20px}
    .blog-header-inner{max-width:1080px;margin:0 auto;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px}
    .blog-brand{display:flex;align-items:center;gap:8px;text-decoration:none;color:#00418f;font-weight:700;font-size:17px}
    .blog-brand-icon{width:28px;height:28px;border-radius:6px}
    .blog-nav{display:flex;flex-wrap:wrap;gap:14px;align-items:center;font-size:14px;font-weight:600}
    .blog-nav a{color:#0f172a;text-decoration:none}
    .blog-signin-btn{background:#00418f;color:#fff !important;padding:8px 16px;border-radius:6px}
    .blog-hero{background:#fff;border-bottom:1px solid #e2e8f0;padding:44px 18px;text-align:center}
    .blog-hero h1{font-size:32px;margin:8px 0 10px}
    .blog-hero p{max-width:660px;margin:0 auto;color:#475569}
    .blog-container{max-width:1080px;margin:0 auto;padding:36px 18px 64px}
    .blog-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:20px}
    .blog-card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:20px;display:flex;flex-direction:column}
    .blog-category-chip{align-self:flex-start;font-size:11px;font-weight:700;color:#00418f;background:#e8f0fb;padding:3px 8px;border-radius:5px;text-transform:uppercase;margin-bottom:10px}
    .blog-card h2{font-size:18px;margin:0 0 8px;line-height:1.35}
    .blog-card h2 a{color:#0f172a;text-decoration:none}
    .blog-card p{font-size:14px;color:#475569;margin:0 0 14px;flex:1}
    .blog-card-footer{display:flex;justify-content:space-between;align-items:center;font-size:12.5px;color:#64748b;border-top:1px solid #f1f5f9;padding-top:12px}
    .blog-read-link{color:#00418f;font-weight:700;text-decoration:none}
    .blog-footer{background:#fff;border-top:1px solid #e2e8f0;padding:24px 18px;text-align:center;font-size:13px;color:#64748b}
    .blog-footer a{color:#475569;text-decoration:none;margin:0 8px}
  </style>
</head>
<body>
  <header class="blog-header">
    <div class="blog-header-inner">
      <a href="/" class="blog-brand">
        <img src="/app_icon.png" alt="Castallio One" class="blog-brand-icon">
        <span>Castallio One</span>
      </a>
      <nav class="blog-nav" aria-label="Primary navigation">
        <a href="/jobs/">Find Jobs</a>
        <a href="/hire/">Hire Talent</a>
        <a href="/blog">Career Guides</a>
        <a href="/signin" class="blog-signin-btn">Sign In</a>
      </nav>
    </div>
  </header>
  <main>
    <section class="blog-hero">
      <h1>The Castallio One AEC Career &amp; Technical Blog</h1>
      <p>Practical guides across Civil Engineering, Architecture, Interior Design, Mechanical, Electrical, MEP, Project Management, and BIM.</p>
    </section>
    <section class="blog-container" aria-label="Published articles">
      <div class="blog-grid">${cards}</div>
    </section>
  </main>
  <footer class="blog-footer">
    <p>&copy; ${new Date().getFullYear()} Castallio One. Multidisciplinary hiring for Architecture, Engineering &amp; Construction.</p>
    <div>
      <a href="/jobs/">Jobs Directory</a>
      <a href="/hire/">Hire Talent</a>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms</a>
    </div>
  </footer>
</body>
</html>`
}

function generateBlogSitemapXml(posts, baseUrl = DEFAULT_BASE_URL) {
  const latestPostDate =
    posts
      .map((p) => (p.updated_at || p.published_at || '').slice(0, 10))
      .filter(Boolean)
      .sort()
      .pop() || new Date().toISOString().slice(0, 10)

  const urls = [
    `  <url>\n    <loc>${baseUrl}/blog</loc>\n    <lastmod>${latestPostDate}</lastmod>\n  </url>`,
    ...posts.map((p) => {
      const lastmod = (p.updated_at || p.published_at || latestPostDate).slice(0, 10)
      return `  <url>\n    <loc>${baseUrl}/blog/${p.slug}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`
    }),
  ]

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
}

function updateLlmsTxt(posts, outDir, baseUrl = DEFAULT_BASE_URL) {
  const taxonomy = getTaxonomy()
  const lines = [
    '# Castallio One — Architecture, Engineering & Construction Hiring Platform',
    '',
    '> Castallio One is a multidisciplinary AEC hiring platform serving Civil Engineering, Architecture, Interior Design, Mechanical, Electrical, MEP & Building Services, Project & Construction Management, Quality/Safety, and BIM & Digital Delivery.',
    '',
    '## Core URLs',
    `- Homepage: ${baseUrl}/`,
    `- Active Jobs Directory: ${baseUrl}/jobs/`,
    `- Employer Hiring Portal: ${baseUrl}/hire/`,
    `- Career Guides & Blog: ${baseUrl}/blog`,
    `- Sitemap Index: ${baseUrl}/sitemap-index.xml`,
    '',
    '## Disciplines Supported',
    ...taxonomy.disciplines.map((d) => `- [${d.name}](${baseUrl}/jobs/discipline/${d.slug}/): ${d.description}`),
    '',
    '## Published Career Guides',
    ...posts.map((p) => `- [${p.title}](${baseUrl}/blog/${p.slug}): ${buildCleanExcerpt(p).slice(0, 140)}`),
    '',
  ]
  fs.writeFileSync(path.join(outDir, 'llms.txt'), lines.join('\n'), 'utf8')
}

export function generateBlogPages({
  posts = null,
  blogsFile = path.join(__dirname, 'blogs.json'),
  outDir = path.join(rootDir, 'public'),
  baseUrl = DEFAULT_BASE_URL,
} = {}) {
  let loadedPosts = posts
  if (!loadedPosts) {
    if (!fs.existsSync(blogsFile)) {
      throw new Error(`blogs.json not found at ${blogsFile}`)
    }
    loadedPosts = JSON.parse(fs.readFileSync(blogsFile, 'utf8')).filter((p) => p.is_published !== false)
  }

  // Prune old blog directory and remove duplicate /resources static mirrors (301-redirected in .htaccess)
  const blogDir = path.join(outDir, 'blog')
  fs.rmSync(blogDir, { recursive: true, force: true })
  fs.mkdirSync(blogDir, { recursive: true })

  const legacyResourcesDir = path.join(outDir, 'resources')
  if (fs.existsSync(legacyResourcesDir)) {
    fs.rmSync(legacyResourcesDir, { recursive: true, force: true })
  }

  fs.writeFileSync(path.join(blogDir, 'index.html'), renderBlogListHtml(loadedPosts, baseUrl), 'utf8')

  for (const post of loadedPosts) {
    const postDir = path.join(blogDir, post.slug)
    fs.mkdirSync(postDir, { recursive: true })
    fs.writeFileSync(path.join(postDir, 'index.html'), renderPostHtml(post, loadedPosts, baseUrl), 'utf8')
  }

  fs.writeFileSync(path.join(outDir, 'sitemap-blogs.xml'), generateBlogSitemapXml(loadedPosts, baseUrl), 'utf8')
  updateLlmsTxt(loadedPosts, outDir, baseUrl)

  return { generatedCount: loadedPosts.length }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const res = generateBlogPages()
  console.log(`✅ Generated ${res.generatedCount} canonical static blog pages under public/blog/ and updated sitemap-blogs.xml.`)
}
