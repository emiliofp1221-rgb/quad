import { useId, type RefObject } from 'react'
import { GRADE_COPY } from '../lib/auth-copy'
import { GRADES, classYearFor, type Grade } from '../lib/school-year'

/**
 * The grade select (#87), shared by self-signup's "Name your workspace" step and
 * the invited student's class-year step (#170), so the label, placeholder,
 * options and class years can't drift between the two.
 */
export function GradeField({
  value,
  onChange,
  error,
  errorSeq,
  selectRef,
}: {
  value: Grade | null
  onChange: (grade: Grade) => void
  error: boolean
  /** Bumped on every press with no grade, so the alert is spoken again. */
  errorSeq: number
  selectRef: RefObject<HTMLSelectElement | null>
}) {
  const errorId = useId()
  const today = new Date()
  return (
    <label className="field">
      <span className="field-label">{GRADE_COPY.label}</span>
      <select
        ref={selectRef}
        className="select"
        value={value ?? ''}
        aria-invalid={error || undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => onChange(Number(e.target.value) as Grade)}
      >
        <option value="" disabled>
          {GRADE_COPY.placeholder}
        </option>
        {GRADES.map((g) => (
          <option key={g} value={g}>
            {GRADE_COPY.option(g, classYearFor(today, g))}
          </option>
        ))}
      </select>
      {/* Always present so it is announced; re-keyed per press (AuthPage's age error). */}
      <span id={errorId} role="alert" className={error ? 'field-error' : 'visually-hidden'}>
        {error && <span key={errorSeq}>{GRADE_COPY.error}</span>}
      </span>
    </label>
  )
}
