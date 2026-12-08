import type { FC } from 'react'
import { Link } from 'react-router-dom'
import { useSchema } from '../hooks/useSchema'

export const NotFound: FC = () => {
  useSchema(null, 'not-found-meta', {
    title: 'Page Not Found (404) | Castallio One',
    description: 'The requested page could not be found on Castallio One.',
    robots: 'noindex, follow',
  })

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        background: '#f8fafc',
        fontFamily: "'Manrope', system-ui, sans-serif",
        color: '#0f172a',
      }}
    >
      <section
        style={{
          maxWidth: '520px',
          width: '100%',
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '14px',
          padding: '32px',
          textAlign: 'center',
        }}
      >
        <p
          style={{
            fontFamily: "'JetBrains Mono', monospace",
            fontSize: '12px',
            color: '#00418f',
            fontWeight: 700,
            marginBottom: '8px',
          }}
        >
          404 · NOT FOUND
        </p>
        <h1 style={{ fontSize: '26px', marginBottom: '10px' }}>Page Not Found</h1>
        <p style={{ fontSize: '14.5px', color: '#475569', marginBottom: '22px' }}>
          The URL you requested does not match an active page, job listing, or directory on
          Castallio One.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '10px' }}>
          <Link
            to="/jobs/"
            style={{
              background: '#00418f',
              color: '#ffffff',
              padding: '10px 18px',
              borderRadius: '8px',
              textDecoration: 'none',
              fontWeight: 700,
              fontSize: '14px',
            }}
          >
            Browse Active Jobs
          </Link>
          <Link
            to="/"
            style={{
              background: '#e8f0fb',
              color: '#00418f',
              padding: '10px 18px',
              borderRadius: '8px',
              textDecoration: 'none',
              fontWeight: 700,
              fontSize: '14px',
            }}
          >
            Go to Homepage
          </Link>
        </div>
      </section>
    </main>
  )
}

export default NotFound
