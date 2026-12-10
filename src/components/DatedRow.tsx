import { Link } from 'react-router-dom'
import { Pencil, Trash2 } from 'lucide-react'
import {
  isCalendarEvent,
  itemLabel,
  KIND_TAG,
  type DatedItem,
} from '../lib/deadlines'
import { cls, fmtDate } from '../lib/utils'
import { Avatar } from './ui'

/**
 * One dated thing, on one line, in the sheet's vocabulary — `.row-line > .row`
 * with a `.tag` naming what it is.
 *
 * This used to be three near-identical components: the Planner's schedule row,
 * the calendar's agenda row, and the day sheet's. The agenda pair rendered a
 * bare colour `.dot` and left the reader to decode it against a legend at the
 * foot of the page, which is exactly the habit the Morning Brief replaced with
 * words. One component now, so they cannot drift apart again — the same reason
 * `collapseDay()` lives in one place.
 *
 * Only the calendar's OWN rows (`events`) get edit and remove controls; the
 * other four kinds are projections of rows that live — and are edited — on the
 * page that owns them. See `isCalendarEvent()` for why that matters.
 */
export function DatedRow({
  it,
  showDate = false,
  assigneeName,
  editable = false,
  armed = false,
  nested = false,
  trailing,
  onEdit,
  onRemove,
}: {
  it: DatedItem
  /** Prefix the row with its date — for lists that span more than one day. */
  showDate?: boolean
  assigneeName?: string | null
  /** Whether the viewer may edit `planning`. Controls are hidden without it. */
  editable?: boolean
  /** Keep the row's controls visible instead of revealing them on hover. */
  armed?: boolean
  nested?: boolean
  /** An extra trailing note — "four days ago" on the overdue list. */
  trailing?: React.ReactNode
  onEdit?: (it: DatedItem) => void
  onRemove?: (it: DatedItem) => void
}) {
  const own = editable && isCalendarEvent(it)
  const columns = [
    showDate && '92px',
    'minmax(0,1fr)',
    assigneeName && 'auto',
    'auto',
    trailing && 'auto',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={cls('row-line', nested && 'nested', armed && 'armed')}>
      <Link
        to={it.link}
        className={cls('row hoverable', it.done && 'is-done')}
        style={{ gridTemplateColumns: columns }}
      >
        {showDate && <span className="meta">{fmtDate(it.date, false)}</span>}
        <span className="rname">
          {it.title}
          {it.schoolName && it.kind !== 'round' && <span className="rsub">{it.schoolName}</span>}
        </span>
        {assigneeName && <Avatar name={assigneeName} size="sm" />}
        <span className={cls('tag', KIND_TAG[it.kind])} style={{ justifySelf: 'end' }}>
          {itemLabel(it).toLowerCase()}
        </span>
        {trailing}
      </Link>
      {own && onEdit && (
        <button
          className="btn-icon btn-icon-sm row-act"
          aria-label={`Edit ${it.title}`}
          title="Edit this event"
          onClick={() => onEdit(it)}
        >
          <Pencil />
        </button>
      )}
      {own && onRemove && (
        <button
          className="btn-icon btn-icon-sm row-del"
          aria-label={`Remove ${it.title}`}
          title="Remove this event"
          onClick={() => onRemove(it)}
        >
          <Trash2 />
        </button>
      )}
    </div>
  )
}
