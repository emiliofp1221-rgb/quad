import { useEffect, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { LEGAL_SUMMARY_HEADING, LEGAL_TOC_LABEL, LEGAL_UPDATED_LABEL } from '../lib/legal-copy'

/**
 * The shared shell for /privacy and /terms (#14): a plain reading column inside
 * MarketingLayout. H1, "Last updated", the "In plain words" summary, an
 * "On this page" list of in-page links, then one <section> per entry.
 *
 * The TOC uses plain <a href="#id">, so the browser updates the hash. The effect
 * below then scrolls to the heading and moves focus to it, which also covers a
 * direct load of /privacy#id: this lazy page mounts after the browser has already
 * tried (and failed) to jump. MarketingLayout skips its scroll-to-top when there
 * is a hash, so it doesn't undo this.
 */

export interface LegalSection {
  id: string
  heading: string
  body: ReactNode
}

export interface LegalPageProps {
  title: string
  docTitle: string
  /** ISO date, e.g. 2026-12-12 */
  updated: string
  summary: ReactNode[]
  sections: LegalSection[]
}

function formatDate(iso: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export default function LegalPage({ title, docTitle, updated, summary, sections }: LegalPageProps) {
  const { hash } = useLocation()

  useEffect(() => {
    const previous = document.title
    document.title = docTitle
    return () => {
      document.title = previous
    }
  }, [docTitle])

  useEffect(() => {
    if (!hash) return
    let id: string
    try {
      id = decodeURIComponent(hash.slice(1))
    } catch {
      return
    }
    const target = document.getElementById(id)
    if (!target || target.tagName !== 'H2') return
    target.scrollIntoView({ behavior: 'instant' })
    target.focus({ preventScroll: true })
  }, [hash])

  return (
    <main className="mk-legal">
      <div className="ed-wrap">
        <div className="mk-legal-col">
          <h1 className="display">{title}</h1>
          <p className="mk-legal-updated u-sm">
            {LEGAL_UPDATED_LABEL} <time dateTime={updated}>{formatDate(updated)}</time>
          </p>

          <section className="mk-legal-summary" aria-labelledby="in-plain-words">
            <h2 id="in-plain-words" className="display" tabIndex={-1}>
              {LEGAL_SUMMARY_HEADING}
            </h2>
            <ul>
              {summary.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </section>

          <nav className="mk-legal-toc" aria-labelledby="legal-toc">
            <p id="legal-toc" className="u-sm u-strong">
              {LEGAL_TOC_LABEL}
            </p>
            <ol>
              {sections.map((s) => (
                <li key={s.id}>
                  <a href={`#${s.id}`}>{s.heading}</a>
                </li>
              ))}
            </ol>
          </nav>

          <div className="mk-legal-body">
            {sections.map((s) => (
              <section key={s.id} aria-labelledby={s.id}>
                <h2 id={s.id} className="display" tabIndex={-1}>
                  {s.heading}
                </h2>
                {s.body}
              </section>
            ))}
          </div>
        </div>
      </div>
    </main>
  )
}
