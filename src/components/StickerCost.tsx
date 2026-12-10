import { COST_BASIS_SHORT } from '../lib/cost-basis'
import { RESIDENCY_LABELS, stickerCost, type TuitionSchool } from '../lib/tuition'
import { fmtMoney } from '../lib/utils'

/**
 * A school's cost of attendance, with the applicable rate leading and the other
 * one named beneath it.
 *
 * One component for all three read sites — the compare table on `/app/schools`,
 * the Aid table, and the school page's "By the numbers" — for the same reason
 * `DatedRow` and `collapseDay()` are single copies: three renderings of the same
 * figure will disagree about which rate they are showing, and this is a figure
 * where disagreeing is expensive. The rule itself is in `lib/tuition.ts`; this
 * only prints what comes out.
 *
 * `showLabel` puts the rate on the leading figure too. The school page's `<dt>`
 * already carries it, so it passes false there; a bare table cell does not, so
 * everywhere else passes true.
 *
 * It also names what the figure MEASURES, which is a different question from
 * which rate applies: the catalog holds a full cost of attendance for its 398
 * deep rows and tuition-and-fees-only for the other 1,573, and a table that
 * calls both "Sticker cost" shows a $71,000 gap between Michigan and Ferris
 * State that is mostly units (000058). The unit rides with every figure for the
 * same reason the rate does — one component, so the three read sites cannot
 * disagree about what their number counts.
 */
export function StickerCost({
  school,
  homeState,
  showLabel = true,
}: {
  school: TuitionSchool
  homeState: string | null
  showLabel?: boolean
}) {
  const sc = stickerCost(school, homeState)
  if (!sc) return <>—</>
  return (
    <span>
      {fmtMoney(sc.amount)}
      {showLabel && sc.residency && (
        <span className="u-xs u-faint" style={{ marginLeft: 5 }}>
          {sc.residency === 'in_state' ? 'in-state' : 'out-of-state'}
        </span>
      )}
      {sc.other && (
        <span className="rsub">
          {fmtMoney(sc.other.amount)} {RESIDENCY_LABELS[sc.other.residency].toLowerCase()}
        </span>
      )}
      {showLabel && (
        <span className="rsub">
          {sc.basis ? COST_BASIS_SHORT[sc.basis] : 'basis unknown'}
        </span>
      )}
    </span>
  )
}
