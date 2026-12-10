/**
 * Rendering pieces for the Morning Brief.
 *
 * The composer (`src/lib/brief.ts`) decides *what* the page says; this file
 * decides how it looks. Keeping them apart is what lets the counselor and
 * parent editions reuse the same shell with different sentences — the register
 * lives in the prose, not in new chrome.
 */
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Brief, BriefAction, BriefItem, Segment } from '../../lib/brief'

/** Prose with in-line links. Segments are data, never HTML — nothing here
    goes near dangerouslySetInnerHTML. */
export function Prose({ body }: { body: Segment[] }) {
  return (
    <p>
      {body.map((seg, i) =>
        typeof seg === 'string' ? (
          <span key={i}>{seg}</span>
        ) : (
          <Link key={i} to={seg.to}>
            {seg.text}
          </Link>
        ),
      )}
    </p>
  )
}

function Action({ action, onAct }: { action: BriefAction; onAct?: (act: string) => void }) {
  const cls = action.spotlight ? 'btn btn-accent' : 'golink'
  if (action.to) {
    return (
      <Link className={cls} to={action.to}>
        {action.label}
      </Link>
    )
  }
  return (
    <button className={cls} onClick={() => action.act && onAct?.(action.act)}>
      {action.label}
    </button>
  )
}

export function BriefItemBlock({
  item,
  index,
  onAct,
}: {
  item: BriefItem
  index: number
  onAct?: (act: string) => void
}) {
  return (
    <section className={`brief-item ${item.done ? 'is-done' : ''}`}>
      <div className="eyebrow">
        {index + 1} — {item.eyebrow}
      </div>
      <Prose body={item.body} />
      {(item.action || item.alt) && (
        <div className="act">
          {item.action && <Action action={item.action} onAct={onAct} />}
          {item.alt && (
            <Link className="linkish" to={item.alt.to ?? '#'}>
              {item.alt.label}
            </Link>
          )}
        </div>
      )}
    </section>
  )
}

/** The dated header every edition shares. */
export function Dateline({ brief }: { brief: Brief }) {
  return (
    <div className="dateline">
      <span>
        {brief.dateline} — {brief.conditions}
      </span>
      {brief.season && <span className="season">{brief.season}</span>}
    </div>
  )
}

export function BriefHead({ brief }: { brief: Brief }) {
  return (
    <>
      <Dateline brief={brief} />
      <h1 className="brief-headline page-title">{brief.headline}</h1>
      <p className="brief-deck">{brief.deck}</p>
    </>
  )
}

export function BriefBlock({
  title,
  action,
  children,
}: {
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="brief-block">
      <div className="rule-head">
        <span>{title}</span>
        {action}
      </div>
      {children}
    </section>
  )
}

/** The table of contents at the foot — counts live here, deliberately small. */
export function BriefIndex({
  title = 'The rest of the desk',
  rows,
}: {
  title?: string
  rows: Array<{ mod: string; fact: string; to: string }>
}) {
  return (
    <section className="brief-index">
      <div className="rule-head">
        <span>{title}</span>
      </div>
      <div className="brief-index-grid">
        {rows.map((r) => (
          <Link key={r.mod} to={r.to}>
            <span className="mod">{r.mod}</span>
            <span className="fact">{r.fact}</span>
          </Link>
        ))}
      </div>
    </section>
  )
}

/**
 * Remember the last day a flourish fired, so the rare line never lands twice
 * running. Deliberately local storage: this is presentation memory, not user
 * data, and it must not cost a round trip on every dashboard load.
 */
const FLOURISH_KEY = 'quad.brief.flourish'

export function lastFlourishOn(userId: string): string | null {
  try {
    return localStorage.getItem(`${FLOURISH_KEY}.${userId}`)
  } catch {
    return null
  }
}

export function rememberFlourish(userId: string, day: string): void {
  try {
    localStorage.setItem(`${FLOURISH_KEY}.${userId}`, day)
  } catch {
    /* private mode — the gate simply relaxes to once-per-session */
  }
}
