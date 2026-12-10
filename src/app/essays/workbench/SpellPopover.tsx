import { useEffect, useRef } from 'react'
import { BookPlus, EyeOff, School, Repeat } from 'lucide-react'
import type { Finding } from '../../../lib/spellcheck'

export interface SpellTarget {
  finding: Finding
  /** ProseMirror range of the squiggled text, resolved when it was clicked. */
  from: number
  to: number
  /** Position within `.doc-wrap`, from view.coordsAtPos(). */
  top: number
  left: number
}

/**
 * What a squiggle offers when you click it.
 *
 * Built from the shared `.menu` family rather than the `Menu` component in
 * components/ui.tsx: that one is anchored to a trigger with a hard-coded
 * `top: calc(100% + 6px)`, and this has to sit over an arbitrary word. The
 * caller supplies coordinates from ProseMirror's `view.coordsAtPos()`.
 *
 * The copy names the WORD, never the writer — "Not in the dictionary", never
 * "you misspelled". Same rule the brief's tone gates enforce.
 */
export default function SpellPopover({
  target,
  suggestions,
  canTeach,
  onReplace,
  onTeach,
  onIgnore,
  onClose,
}: {
  target: SpellTarget
  suggestions: string[]
  /** Members only — a share-link guest cannot write `workspace_dictionary`. */
  canTeach: boolean
  onReplace: (replacement: string) => void
  onTeach: () => void
  onIgnore: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const { finding } = target

  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    // `mousedown`, matching useClickOutside in components/ui.tsx — a click that
    // starts inside the essay and ends here must not count as "outside".
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [onClose])

  const heading =
    finding.kind === 'school'
      ? 'Check the name'
      : finding.kind === 'doubled'
        ? 'Written twice'
        : 'Not in the dictionary'

  return (
    <div
      ref={ref}
      className="menu spell-pop"
      style={{ top: target.top, left: target.left }}
      role="dialog"
      aria-label={`Spelling: ${finding.word}`}
    >
      <div className="menu-head">{heading}</div>

      {finding.kind === 'school' && finding.note && (
        <div className="spell-note">
          <School className="inline-icon" /> {finding.note}
        </div>
      )}

      {finding.kind === 'doubled' && (
        <button className="menu-item" onClick={() => onReplace(firstWordOf(finding.word))}>
          <Repeat /> Keep one “{firstWordOf(finding.word)}”
        </button>
      )}

      {suggestions.map((s) => (
        <button key={s} className="menu-item" onClick={() => onReplace(s)}>
          {s}
        </button>
      ))}

      {finding.kind === 'spelling' && suggestions.length === 0 && (
        <div className="spell-note quiet">No close match.</div>
      )}

      <div className="menu-sep" />

      {/* Only for a spelling. Teaching Quad a school NAME would be beside the
          point — the flag is not that the word is unknown, it is that this
          essay belongs to a different school. */}
      {canTeach && finding.kind === 'spelling' && (
        <button className="menu-item" onClick={onTeach}>
          <BookPlus /> Add to Quad’s words
        </button>
      )}
      <button className="menu-item" onClick={onIgnore}>
        <EyeOff /> Skip for now
      </button>
    </div>
  )
}

/** "the the" -> "the". Used for the one-click fix on a doubled word. */
function firstWordOf(span: string): string {
  return span.split(/\s+/)[0] ?? span
}
