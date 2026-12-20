import { useState } from 'react'
import { cls } from '../lib/utils'
import { acceptMoneyText, formatMoneyField, parseMoneyText } from '../lib/money-input'

/**
 * A whole-dollar field with a "$" in front (work item #74). At rest it shows
 * the figure with separators ("57,000"); while focused it shows what is being
 * typed. Text that isn't a number is refused, so onValue only ever gets the
 * number typed, or null when the field is cleared.
 *
 * The "$" is aria-hidden: the surrounding <label>'s text stays the name.
 */
export function MoneyInput({
  value,
  onValue,
  onBlur,
  disabled,
  className,
  placeholder,
}: {
  value: number | null | undefined
  onValue: (n: number | null) => void
  /** Called when the field loses focus, e.g. to save what was typed now. */
  onBlur?: () => void
  disabled?: boolean
  className?: string
  placeholder?: string
}) {
  // Non-null only while focused: what the person is typing, kept as typed.
  const [draft, setDraft] = useState<string | null>(null)
  const empty = draft === null && value == null
  return (
    <span className="money-field">
      <span className={cls('money-prefix', empty && 'is-empty')} aria-hidden="true">
        $
      </span>
      <input
        className={cls('input money-input', className)}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        disabled={disabled}
        placeholder={placeholder}
        value={draft ?? formatMoneyField(value)}
        // Start from the text already shown: changing it on focus would drop a
        // Tab-in or select-all selection, and typing would append to the old figure.
        onFocus={() => setDraft(formatMoneyField(value))}
        onBlur={() => {
          setDraft(null)
          onBlur?.()
        }}
        onChange={(e) => {
          const text = e.target.value
          if (!acceptMoneyText(text)) return
          setDraft(text)
          const n = parseMoneyText(text)
          if (n !== undefined && n !== value) onValue(n)
        }}
      />
    </span>
  )
}
