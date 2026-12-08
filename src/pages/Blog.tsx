import React, { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  fetchBlogPosts,
  fetchBlogPostBySlug,
  formatBlogDate,
  type BlogPost,
} from '../lib/blogService'
import { fetchPublicJobs } from '../lib/publicJobsService'
import { useSchema } from '../hooks/useSchema'
import { SITE_BASE_URL, type NormalizedJobRecord } from '../lib/normalization'
import { trackAnalyticsEvent } from '../lib/analytics'
import './Blog.css'

const SITE_NAME = 'Castallio One'

function stripMarkdownTokens(text: string): string {
  return String(text || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim()
}

function normalizeInternalJobLink(url: string): string {
  if (!url) return '/jobs/'
  if (url.startsWith('/jobs/india/')) {
    const cleaned = url.replace('/jobs/india/', '/jobs/')
    return cleaned.endsWith('/') ? cleaned : `${cleaned}/`
  }
  return url
}

/** Renders safe inline markdown (**bold**, *italic*, [text](url), `code`) into React elements. */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = []
  const tokenRegex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    const key = `tok-${match.index}`

    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>)
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={key}>{token.slice(1, -1)}</em>)
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(<code key={key}>{token.slice(1, -1)}</code>)
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      if (linkMatch) {
        const [, label, rawHref] = linkMatch
        const isSafeExternal = /^https?:\/\//i.test(rawHref)
        const isSafeInternal = rawHref.startsWith('/')
        if (isSafeInternal) {
          parts.push(
            <Link key={key} to={normalizeInternalJobLink(rawHref)}>
              {label}
            </Link>
          )
        } else if (isSafeExternal) {
          parts.push(
            <a key={key} href={rawHref} target="_blank" rel="noopener noreferrer">
              {label}
            </a>
          )
        } else {
          parts.push(label)
        }
      }
    }
    lastIndex = tokenRegex.lastIndex
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex))
  }

  return parts
}

/** Live inventory widget: displays ONLY current active listings (never advertises closed jobs). */
const LiveJobsWidget: React.FC<{ post: BlogPost }> = ({ post }) => {
  const [liveJobs, setLiveJobs] = useState<NormalizedJobRecord[]>([])
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let isMounted = true
    fetchPublicJobs({ limit: 40 })
      .then((all) => {
        if (!isMounted) return
        const active = all.filter((j) => j.isIndexableJob && j.authenticity.isActive)
        const keywords = `${post.title} ${post.category} ${post.primary_keyword || ''}`.toLowerCase()
        const matched = active.filter((j) => {
          const hay = `${j.originalTitle} ${j.primaryCity || ''} ${j.classification.primaryDiscipline?.name || ''} ${j.classification.primaryRole?.name || ''}`.toLowerCase()
          return keywords
            .split(/\s+/)
            .filter((w) => w.length >= 4)
            .some((w) => hay.includes(w))
        })
        setLiveJobs((matched.length > 0 ? matched : active).slice(0, 3))
      })
      .catch(() => {
        // Non-blocking widget
      })
      .finally(() => {
        if (isMounted) setLoaded(true)
      })

    return () => {
      isMounted = false
    }
  }, [post.title, post.category, post.primary_keyword])

  if (!loaded || liveJobs.length === 0) return null

  return (
    <section
      className="blog-links"
      aria-labelledby="blog-live-jobs-title"
      style={{ marginTop: '28px', padding: '18px 20px', background: '#f8fafc', borderRadius: '10px', border: '1px solid #e2e8f0' }}
    >
      <h3 id="blog-live-jobs-title" style={{ marginBottom: '8px' }}>
        Currently Active Listings on Castallio One
      </h3>
      <p style={{ fontSize: '13.5px', color: '#475569', marginBottom: '12px' }}>
        Live inventory snapshot — closed and expired vacancies are automatically excluded.
      </p>
      <ul style={{ listStyle: 'none', padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {liveJobs.map((job) => (
          <li key={job.id}>
            <Link
              to={`/jobs/${job.id}`}
              onClick={() =>
                trackAnalyticsEvent('blog_to_jobs_click', {
                  blog_slug: post.slug,
                  target_job_id: job.id,
                })
              }
              style={{ color: '#00418f', fontWeight: 600, textDecoration: 'none' }}
            >
              {job.originalTitle}
            </Link>
            <span style={{ color: '#64748b', fontSize: '13px' }}>
              {' '}
              — {job.companyName}
              {job.primaryCity ? ` (${job.primaryCity})` : ''}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Applies per-post SEO: title, description, robots, canonical, Open Graph, Twitter and JSON-LD. */
function useBlogSeo(post: BlogPost | null) {
  const url = post?.canonical_url || (post ? `${SITE_BASE_URL}/blog/${post.slug}` : `${SITE_BASE_URL}/blog`)
  const title = post ? post.seo_title || post.title : ''
  const description = post ? stripMarkdownTokens(post.meta_description || post.excerpt) : ''
  const image = post?.featured_image_url || `${SITE_BASE_URL}/favicon-512x512.png`

  const graph = useMemo(() => {
    if (!post) return null
    const g: Array<Record<string, unknown>> = [
      {
        '@type': 'BlogPosting',
        headline: post.title,
        description,
        image: image || undefined,
        author: {
          '@type': 'Organization',
          name: post.author_name || `${SITE_NAME} Editorial Team`,
        },
        publisher: {
          '@type': 'Organization',
          name: SITE_NAME,
          logo: {
            '@type': 'ImageObject',
            url: `${SITE_BASE_URL}/favicon-512x512.png`,
          },
        },
        datePublished: post.published_at,
        dateModified: post.updated_at || post.published_at,
        mainEntityOfPage: {
          '@type': 'WebPage',
          '@id': url,
        },
        keywords: [post.primary_keyword, ...post.secondary_keywords].filter(Boolean).join(', '),
        wordCount: post.word_count,
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_BASE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Blog', item: `${SITE_BASE_URL}/blog` },
          { '@type': 'ListItem', position: 3, name: post.title, item: url },
        ],
      },
    ]

    return g
  }, [post, url, description, image])

  useSchema(
    graph,
    'blog-article-schema',
    post
      ? {
          title: title.includes(SITE_NAME) ? title : `${title} | ${SITE_NAME}`,
          description,
          canonicalUrl: url,
          ogImage: image,
          ogType: 'article',
          robots: post.robots || 'index, follow',
          keywords: [post.primary_keyword, ...post.secondary_keywords].filter(Boolean).join(', '),
        }
      : undefined
  )
}

const BlogHeader: React.FC = () => (
  <header className="blog-header">
    <div className="blog-header-inner">
      <Link to="/" className="blog-brand" aria-label="Castallio One Home">
        <img src="/app_icon.png" alt="Castallio One" className="blog-brand-icon" />
        <span className="blog-brand-name">Castallio One</span>
        <span className="blog-brand-tag">AEC Guides</span>
      </Link>
      <nav style={{ display: 'flex', alignItems: 'center', gap: '16px' }} aria-label="Blog navigation">
        <Link to="/jobs/" style={{ color: '#0f172a', textDecoration: 'none', fontWeight: 600, fontSize: '14px' }}>
          Find Jobs
        </Link>
        <Link to="/hire/" style={{ color: '#0f172a', textDecoration: 'none', fontWeight: 600, fontSize: '14px' }}>
          Hire Talent
        </Link>
        <Link to="/signin" className="blog-signin-btn">
          Sign In
        </Link>
      </nav>
    </div>
  </header>
)

const BlogFooter: React.FC = () => (
  <footer className="blog-footer">
    <p>© {new Date().getFullYear()} Castallio One. Multidisciplinary hiring for Architecture, Engineering &amp; Construction.</p>
    <nav className="blog-footer-links" aria-label="Footer">
      <Link to="/jobs/">Jobs Directory</Link>
      <Link to="/hire/">Hire Talent</Link>
      <Link to="/terms">Terms</Link>
      <Link to="/privacy">Privacy</Link>
    </nav>
  </footer>
)

const PostMeta: React.FC<{ post: BlogPost }> = ({ post }) => (
  <div className="blog-meta">
    <span>{formatBlogDate(post.published_at)}</span>
    <span className="blog-dot" aria-hidden="true">•</span>
    <span>{post.reading_time_minutes} min read</span>
  </div>
)

/**
 * Renders structured markdown: headings, unordered/ordered lists, blockquotes, and inline bold/italic/links.
 */
const PostContent: React.FC<{ content: string }> = ({ content }) => {
  const nodes = useMemo(() => {
    const out: React.ReactNode[] = []
    let ulItems: string[] = []
    let olItems: string[] = []

    const flush = (key: string) => {
      if (ulItems.length > 0) {
        out.push(
          <ul key={`ul-${key}`}>
            {ulItems.map((b, i) => (
              <li key={i}>{renderInlineMarkdown(b)}</li>
            ))}
          </ul>
        )
        ulItems = []
      }
      if (olItems.length > 0) {
        out.push(
          <ol key={`ol-${key}`}>
            {olItems.map((b, i) => (
              <li key={i}>{renderInlineMarkdown(b)}</li>
            ))}
          </ol>
        )
        olItems = []
      }
    }

    content.split('\n').forEach((raw, i) => {
      const line = raw.trim()
      if (!line) return flush(String(i))
      if (line.startsWith('- ') || line.startsWith('* ')) {
        if (olItems.length > 0) flush(`pre-ul-${i}`)
        ulItems.push(line.slice(2))
        return
      }
      const olMatch = line.match(/^\d+\.\s+(.+)$/)
      if (olMatch) {
        if (ulItems.length > 0) flush(`pre-ol-${i}`)
        olItems.push(olMatch[1])
        return
      }
      flush(String(i))
      if (line.startsWith('### ')) out.push(<h3 key={i}>{renderInlineMarkdown(line.slice(4))}</h3>)
      else if (line.startsWith('## ')) out.push(<h2 key={i}>{renderInlineMarkdown(line.slice(3))}</h2>)
      else if (line.startsWith('> ')) out.push(<blockquote key={i}><p>{renderInlineMarkdown(line.slice(2))}</p></blockquote>)
      else if (!line.startsWith('# ')) out.push(<p key={i}>{renderInlineMarkdown(line)}</p>)
    })
    flush('end')
    return out
  }, [content])

  return <div className="blog-article-body">{nodes}</div>
}

export const BlogList: React.FC = () => {
  const [posts, setPosts] = useState<BlogPost[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [category, setCategory] = useState('All')

  useEffect(() => {
    fetchBlogPosts()
      .then(setPosts)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])

  const categories = useMemo(() => ['All', ...Array.from(new Set(posts.map((p) => p.category)))], [posts])
  const visible = category === 'All' ? posts : posts.filter((p) => p.category === category)
  const blogUrl = `${SITE_BASE_URL}/blog`

  const blogListSchema = useMemo(() => {
    const graph: Array<Record<string, unknown>> = [
      {
        '@type': 'Blog',
        '@id': `${blogUrl}#blog`,
        name: 'The Castallio One Blog',
        description: 'Career guides, portfolio checklists, and interview preparation across Civil, Architecture, Interior Design, Mechanical, Electrical, MEP, Project Management, and BIM.',
        url: blogUrl,
        publisher: {
          '@type': 'Organization',
          name: SITE_NAME,
          logo: {
            '@type': 'ImageObject',
            url: `${SITE_BASE_URL}/favicon-512x512.png`,
          },
        },
        blogPost: posts.slice(0, 15).map((p) => ({
          '@type': 'BlogPosting',
          headline: p.title,
          url: `${SITE_BASE_URL}/blog/${p.slug}`,
          datePublished: p.published_at,
          description: stripMarkdownTokens(p.excerpt),
        })),
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_BASE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Blog', item: blogUrl },
        ],
      },
    ]
    return graph
  }, [posts, blogUrl])

  useSchema(blogListSchema, 'blog-list-schema', {
    title: 'Castallio One Blog | Architecture, Engineering & Construction Career Guides',
    description:
      'Practical career guides, portfolio checklists, and interview preparation across civil, architecture, interior design, mechanical, electrical, MEP, project management, and BIM.',
    canonicalUrl: blogUrl,
    ogImage: `${SITE_BASE_URL}/favicon-512x512.png`,
    ogType: 'website',
  })

  return (
    <div className="blog-page">
      <BlogHeader />
      <main>
        <section className="blog-hero">
          <span className="blog-eyebrow">CAREER GUIDES &amp; TECHNICAL PREPARATION</span>
          <h1>The Castallio One AEC Blog</h1>
          <p>
            Practical guidance across Civil Engineering, Architecture, Interior Design, Mechanical,
            Electrical, MEP, Project Management, and BIM.
          </p>
        </section>

        <section className="blog-container" aria-label="Blog posts">
          {categories.length > 2 && (
            <div className="blog-filters" role="tablist" aria-label="Filter by category">
              {categories.map((c) => (
                <button
                  key={c}
                  id={`blog-filter-${c.toLowerCase().replace(/\s+/g, '-')}`}
                  role="tab"
                  aria-selected={category === c}
                  className={`blog-chip ${category === c ? 'active' : ''}`}
                  onClick={() => setCategory(c)}
                >
                  {c}
                </button>
              ))}
            </div>
          )}

          {loading && (
            <div className="blog-grid">
              {[0, 1, 2].map((n) => (
                <div key={n} className="blog-card blog-skeleton" />
              ))}
            </div>
          )}

          {!loading && error && <p className="blog-state">Unable to load posts right now. Please try again later.</p>}
          {!loading && !error && visible.length === 0 && <p className="blog-state">No posts published yet.</p>}

          {!loading && !error && visible.length > 0 && (
            <div className="blog-grid">
              {visible.map((post) => (
                <Link key={post.id} to={`/blog/${post.slug}`} className="blog-card" id={`blog-card-${post.slug}`}>
                  {post.featured_image_url ? (
                    <img
                      src={post.featured_image_url}
                      alt={post.featured_image_alt || post.title}
                      className="blog-card-cover"
                      loading="lazy"
                    />
                  ) : (
                    <div className="blog-card-cover blog-card-cover-fallback" aria-hidden="true">
                      <span>{post.category}</span>
                    </div>
                  )}
                  <div className="blog-card-body">
                    <span className="blog-category">{post.category}</span>
                    <h2>{post.title}</h2>
                    <p>{stripMarkdownTokens(post.excerpt)}</p>
                    <div className="blog-card-footer">
                      <PostMeta post={post} />
                      <span className="blog-read-more">Read →</span>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      </main>
      <BlogFooter />
    </div>
  )
}

export const BlogPostPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>()
  const [post, setPost] = useState<BlogPost | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!slug) return
    let isMounted = true
    fetchBlogPostBySlug(slug)
      .then((res) => {
        if (isMounted) setPost(res)
      })
      .catch((e: Error) => {
        if (isMounted) setError(e.message)
      })
      .finally(() => {
        if (isMounted) setLoading(false)
      })
    return () => {
      isMounted = false
    }
  }, [slug])

  useEffect(() => {
    if (post) {
      trackAnalyticsEvent(
        'blog_view',
        { blog_slug: post.slug, category: post.category },
        `blog_view:${post.slug}`
      )
    }
  }, [post])

  useBlogSeo(post)

  return (
    <div className="blog-page">
      <BlogHeader />
      <main className="blog-article-wrap">
        <nav className="blog-breadcrumb" aria-label="Breadcrumb">
          <Link to="/">Home</Link>
          <span aria-hidden="true">/</span>
          <Link to="/blog">Blog</Link>
          {post && (
            <>
              <span aria-hidden="true">/</span>
              <span>{post.category}</span>
            </>
          )}
        </nav>

        {loading && <div className="blog-skeleton blog-article-skeleton" />}
        {!loading && error && <p className="blog-state">Unable to load this post right now.</p>}
        {!loading && !error && !post && <p className="blog-state">This post could not be found.</p>}

        {!loading && post && (
          <article className="blog-article">
            <span className="blog-category">{post.category}</span>
            <h1>{post.title}</h1>
            <div className="blog-article-meta">
              <span>By {post.author_name}</span>
              <span className="blog-dot" aria-hidden="true">•</span>
              <span>Published {formatBlogDate(post.published_at)}</span>
              {new Date(post.updated_at).getTime() - new Date(post.published_at).getTime() > 86_400_000 && (
                <>
                  <span className="blog-dot" aria-hidden="true">•</span>
                  <span>Updated {formatBlogDate(post.updated_at)}</span>
                </>
              )}
              <span className="blog-dot" aria-hidden="true">•</span>
              <span>{post.reading_time_minutes} min read</span>
            </div>

            {post.featured_image_url && (
              <img
                src={post.featured_image_url}
                alt={post.featured_image_alt || post.title}
                className="blog-article-cover"
              />
            )}

            <PostContent content={post.content} />

            <LiveJobsWidget post={post} />

            {post.faq.length > 0 && (
              <section className="blog-faq" aria-labelledby="blog-faq-title">
                <h2 id="blog-faq-title">Frequently asked questions</h2>
                {post.faq.map((f, i) => (
                  <details key={i} className="blog-faq-item">
                    <summary>{f.question}</summary>
                    <p>{f.answer}</p>
                  </details>
                ))}
              </section>
            )}

            {(post.internal_links.length > 0 || post.external_links.length > 0) && (
              <div className="blog-links">
                {post.internal_links.length > 0 && (
                  <section aria-labelledby="blog-related-title">
                    <h3 id="blog-related-title">Related on Castallio One</h3>
                    <ul>
                      {post.internal_links.map((l) => {
                        const cleanUrl = normalizeInternalJobLink(l.url)
                        return (
                          <li key={l.url}>
                            <Link
                              to={cleanUrl}
                              onClick={() =>
                                trackAnalyticsEvent('blog_to_jobs_click', {
                                  blog_slug: post.slug,
                                  destination: cleanUrl,
                                })
                              }
                            >
                              {l.label}
                            </Link>
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )}
                {post.external_links.length > 0 && (
                  <section aria-labelledby="blog-sources-title">
                    <h3 id="blog-sources-title">Sources &amp; further reading</h3>
                    <ul>
                      {post.external_links.map((l) => (
                        <li key={l.url}>
                          <a href={l.url} target="_blank" rel="noopener noreferrer">
                            {l.label}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            )}

            {post.tags.length > 0 && (
              <div className="blog-tags" aria-label="Tags">
                {post.tags.map((t) => (
                  <span key={t} className="blog-tag">
                    #{t}
                  </span>
                ))}
              </div>
            )}

            <aside className="blog-cta">
              <h3>Explore Active Architecture, Engineering &amp; Construction Openings</h3>
              <p>Read complete public job descriptions and apply with your Castallio One profile.</p>
              <Link
                to="/jobs/"
                className="blog-cta-btn"
                onClick={() =>
                  trackAnalyticsEvent('blog_to_jobs_click', {
                    blog_slug: post.slug,
                    destination: '/jobs/',
                  })
                }
              >
                Browse Active Jobs
              </Link>
            </aside>
          </article>
        )}
      </main>
      <BlogFooter />
    </div>
  )
}
