import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowDown,
  ArrowUp,
  Award,
  Check,
  ExternalLink,
  GraduationCap,
  ClipboardList,
  Medal,
  Pencil,
  Plus,
  Target,
  Trash2,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import { cls, debounce, fmtDate } from '../lib/utils'
import {
  LEVEL_CLASS,
  LEVEL_LABELS,
  TERM_LABELS,
  TERM_SHORT,
  TEST_KIND_LABELS,
  bestScore,
  ensureActivityEssays,
  formatGradeRange,
  formatScoreValue,
  formatTotalTime,
  satSuperscore,
} from '../lib/profile'
import { SAT_SECTION_LABELS, TEST_DATE_LABEL, TEST_SCORE_RANGES, testScoreError } from '../lib/sat-copy'
import {
  AG_AREAS, COMMON_APP_ACTIVITY_SLOTS, UC_ACTIVITY_CATEGORIES, UC_ACTIVITY_SLOTS,
  UC_HONORS_CAP_TOTAL, UC_MIN_GPA_NONRESIDENT, UC_MIN_GPA_RESIDENT,
  agCoverage, ucCategoryGuess, ucGpa, ucSchools,
} from '../lib/uc'
import { spell } from '../lib/brief-copy'
import { ConfirmDialog, Dialog, EmptyState, useToast } from '../components/ui'
import { ENTRY_ROW_NAMES, PROFILE_DELETE_COPY, SCORE_ROW_NAMES } from './row-actions-copy'
import { ucGpaBasisNote, ucGpaEmptyNote } from './uc-view-copy'
import { CA_LIMITS, ENTRY_OVER_LIMIT, overLimitFields } from './entry-limits'
import type {
  AcademicProfile,
  ActivityEntry,
  Course,
  CourseLevel,
  CourseTerm,
  ListSchool,
  TestKind,
  TestScore,
} from '../lib/types'

/* ============================ Activities & honors ============================ */

function EntryDialog({
  entry,
  kind,
  count,
  showUCCategory,
  onClose,
}: {
  entry: ActivityEntry | null
  kind: 'activity' | 'honor'
  count: number
  /** Ask for UC's category only when the student is applying to a UC. */
  showUCCategory: boolean
  onClose: () => void
}) {
  const { wsId, isSupportingAdult } = useWorkspace()
  const toast = useToast()
  const [title, setTitle] = useState(entry?.title ?? '')
  const [organization, setOrganization] = useState(entry?.organization ?? '')
  const [description, setDescription] = useState(entry?.description ?? '')
  const [grades, setGrades] = useState(entry?.grades ?? '')
  const [hours, setHours] = useState(entry?.hours_per_week?.toString() ?? '')
  const [weeks, setWeeks] = useState(entry?.weeks_per_year?.toString() ?? '')
  const [ucCategory, setUCCategory] = useState<ActivityEntry['uc_category']>(
    entry?.uc_category ?? ucCategoryGuess({ kind }),
  )
  const [saving, setSaving] = useState(false)

  async function save() {
    if (!wsId || !title.trim() || saving) return
    setSaving(true)
    const fields = {
      title: title.trim(),
      organization,
      description,
      grades,
      hours_per_week: hours ? Number(hours) : null,
      weeks_per_year: weeks ? Number(weeks) : null,
      uc_category: ucCategory,
    }
    if (entry) {
      const { error } = await supabase.from('activities_entries').update(fields).eq('id', entry.id)
      if (error) {
        toast('Could not save')
        setSaving(false)
        return
      }
      onClose()
      return
    }
    const { data, error } = await supabase
      .from('activities_entries')
      .insert({ workspace_id: wsId, kind, position: count, ...fields })
      .select()
      .single()
    if (error || !data) {
      toast('Could not save')
      setSaving(false)
      return
    }
    // Spin up the linked drafting space so it appears in the writing tab.
    void ensureActivityEssays({ wsId, entry: data as ActivityEntry })
    onClose()
  }

  const counter = (v: string, max: number) => (
    <span className={cls('u-xs u-tabular', v.length > max ? 'req-overdue' : 'u-faint')}>
      {v.length}/{max}
    </span>
  )

  return (
    <Dialog
      title={entry ? 'Edit entry' : kind === 'activity' ? 'Add activity' : 'Add honor'}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!title.trim() || saving}>
            {entry ? 'Save changes' : 'Add'}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label u-spread">
          {kind === 'activity' ? 'Position / role' : 'Honor title'}
          {counter(title, CA_LIMITS.title)}
        </span>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </label>
      {kind === 'activity' && (
        <label className="field">
          <span className="field-label u-spread">
            Organization {counter(organization, CA_LIMITS.organization)}
          </span>
          <input className="input" value={organization} onChange={(e) => setOrganization(e.target.value)} />
        </label>
      )}
      <label className="field">
        <span className="field-label u-spread">
          Description {counter(description, CA_LIMITS.description)}
        </span>
        <textarea
          className="textarea"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={kind === 'activity' ? (isSupportingAdult ? 'What they did, Common-App style — punchy fragments.' : 'What you did, Common-App style — punchy fragments.') : 'Level of recognition, year received…'}
        />
      </label>
      <div className="u-row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: 1, minWidth: 100 }}>
          <span className="field-label">Grades</span>
          <input className="input" value={grades} onChange={(e) => setGrades(e.target.value)} placeholder="9, 10, 11, 12" />
        </label>
        {kind === 'activity' && (
          <>
            <label className="field" style={{ width: 100 }}>
              <span className="field-label">Hrs/week</span>
              <input className="input" type="number" min={0} value={hours} onChange={(e) => setHours(e.target.value)} />
            </label>
            <label className="field" style={{ width: 100 }}>
              <span className="field-label">Wks/year</span>
              <input className="input" type="number" min={0} value={weeks} onChange={(e) => setWeeks(e.target.value)} />
            </label>
          </>
        )}
      </div>
      {/* UC sorts every entry into one of six categories; the Common App has no
          equivalent, so this is mapping work the student has to do anyway. An
          honor defaults to "Award or honor" — everything else starts unset
          rather than guessed wrong. */}
      {showUCCategory && (
        <label className="field">
          <span className="field-label">UC category</span>
          <select
            className="select"
            value={ucCategory ?? ''}
            onChange={(e) =>
              setUCCategory((e.target.value || null) as ActivityEntry['uc_category'])
            }
          >
            <option value="">Not classified</option>
            {UC_ACTIVITY_CATEGORIES.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="u-xs u-faint">
        {kind === 'activity'
          ? 'Total time is calculated from hours/week × weeks/year × the grades you list. '
          : ''}
        Counters match Common App limits ({CA_LIMITS.title}/{CA_LIMITS.organization}/{CA_LIMITS.description}
        &nbsp;characters) so nothing gets truncated at submission time.
      </p>
    </Dialog>
  )
}

/* ============================ Test scores ============================ */

const TEST_KIND_ORDER: TestKind[] = ['sat', 'act', 'ap', 'psat']

function TestScoreDialog({ score, count, onClose }: { score: TestScore | null; count: number; onClose: () => void }) {
  const { wsId } = useWorkspace()
  const toast = useToast()
  const [kind, setKind] = useState<TestKind>(score?.kind ?? 'sat')
  const [subject, setSubject] = useState(score?.subject ?? '')
  const [s1, setS1] = useState(score?.section1?.toString() ?? '')
  const [s2, setS2] = useState(score?.section2?.toString() ?? '')
  const [date, setDate] = useState(score?.test_date ?? '')
  const [planned, setPlanned] = useState(score?.planned ?? false)
  const [saving, setSaving] = useState(false)

  const num = (v: string) => (v.trim() === '' ? null : Number(v))
  // Field errors under each score box (#148): the browser never enforces
  // min/max here, because Add is a button, not a form submit.
  const [s1Error, setS1Error] = useState<string | null>(null)
  const [s2Error, setS2Error] = useState<string | null>(null)
  const [errorSeq, setErrorSeq] = useState(0)
  const s1Ref = useRef<HTMLInputElement>(null)
  const s2Ref = useRef<HTMLInputElement>(null)
  const s1ErrorId = useId()
  const s2ErrorId = useId()

  async function save() {
    if (!wsId || saving) return
    const e1 = testScoreError(kind, s1, s1Ref.current?.validity.badInput)
    const e2 = kind === 'sat' ? testScoreError(kind, s2, s2Ref.current?.validity.badInput) : null
    if (e1 || e2) {
      setS1Error(e1)
      setS2Error(e2)
      setErrorSeq((n) => n + 1)
      ;(e1 ? s1Ref : s2Ref).current?.focus()
      return
    }
    if (kind === 'ap' && !subject.trim() && !planned) {
      toast('Add the AP subject', 'error')
      return
    }
    setSaving(true)
    const fields = {
      kind,
      subject: kind === 'ap' ? subject.trim() : '',
      section1: num(s1),
      section2: kind === 'sat' ? num(s2) : null,
      test_date: date || null,
      planned,
    }
    const res = score
      ? await supabase.from('test_scores').update(fields).eq('id', score.id)
      : await supabase.from('test_scores').insert({ workspace_id: wsId, position: count, ...fields })
    if (res.error) {
      toast('Could not save')
      setSaving(false)
      return
    }
    onClose()
  }

  const s1Label =
    kind === 'sat' ? SAT_SECTION_LABELS.readingWriting : kind === 'act' ? 'Composite' : kind === 'psat' ? 'Total' : 'Score (1–5)'
  const range = TEST_SCORE_RANGES[kind]

  return (
    <Dialog
      title={score ? 'Edit test score' : 'Add test score'}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={saving}>
            {score ? 'Save changes' : 'Add'}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">Test</span>
        <select
          className="select"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as TestKind)
            setS1Error(null)
            setS2Error(null)
          }}
        >
          <option value="sat">SAT</option>
          <option value="act">ACT</option>
          <option value="ap">AP</option>
          <option value="psat">PSAT / NMSQT</option>
        </select>
      </label>
      {kind === 'ap' && (
        <label className="field">
          <span className="field-label">Subject</span>
          <input
            className="input"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Calculus BC, U.S. History…"
            autoFocus
          />
        </label>
      )}
      <div className="u-row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <ScoreBox
          label={s1Label}
          min={range.min}
          max={range.max}
          value={s1}
          onChange={(v) => {
            setS1(v)
            setS1Error(null)
          }}
          inputRef={s1Ref}
          error={s1Error}
          errorId={s1ErrorId}
          errorSeq={errorSeq}
        />
        {kind === 'sat' && (
          <ScoreBox
            label={SAT_SECTION_LABELS.math}
            min={range.min}
            max={range.max}
            value={s2}
            onChange={(v) => {
              setS2(v)
              setS2Error(null)
            }}
            inputRef={s2Ref}
            error={s2Error}
            errorId={s2ErrorId}
            errorSeq={errorSeq}
          />
        )}
        <label className="field" style={{ width: 170 }}>
          <span className="field-label">{planned ? TEST_DATE_LABEL.planned : TEST_DATE_LABEL.taken}</span>
          <input className="input" type="date" value={date ?? ''} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      <label className="u-row" style={{ gap: 8, marginTop: 4, cursor: 'pointer' }}>
        <input type="checkbox" checked={planned} onChange={(e) => setPlanned(e.target.checked)} />
        <span className="u-sm">Upcoming test — the scores above are my goal</span>
      </label>
      {kind === 'sat' && (
        <p className="u-xs u-faint" style={{ marginTop: 8 }}>
          Log every SAT sitting — Quad superscores them automatically (your best{' '}
          {SAT_SECTION_LABELS.readingWriting} + best {SAT_SECTION_LABELS.math} across all dates).
        </p>
      )}
    </Dialog>
  )
}

/**
 * One score box with its field error under it (the a11y field-error pattern:
 * an always-present role="alert", re-keyed per press, so a repeat is heard).
 * The label wraps only the name and the input, so the error is not part of
 * the box's name; aria-describedby reads it instead.
 */
function ScoreBox({
  label, min, max, value, onChange, inputRef, error, errorId, errorSeq,
}: {
  label: string
  min: number
  max: number
  value: string
  onChange: (v: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  error: string | null
  errorId: string
  errorSeq: number
}) {
  return (
    <div className="field" style={{ width: 130 }}>
      <label className="field">
        <span className="field-label">{label}</span>
        <input
          ref={inputRef}
          className="input u-tabular"
          type="number"
          min={min}
          max={max}
          value={value}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      <span id={errorId} role="alert" className={error ? 'field-error' : 'visually-hidden'}>
        {error && <span key={errorSeq}>{error}</span>}
      </span>
    </div>
  )
}

/* ============================ Classes ============================ */

const GRADE_OPTIONS = [12, 11, 10, 9]

function CourseDialog({
  course, count, showSubject, addGradeLevel, onAdded, onClose,
}: {
  course: Course | null
  count: number
  /** Ask for the a-g area only when the student is applying to a UC. */
  showSubject: boolean
  /** Where Grade level starts in Add class ('' = Other). Edit ignores it. */
  addGradeLevel: string
  /** After an Add succeeds: the grade level it saved, and for which workspace. */
  onAdded: (gradeLevel: string, wsId: string) => void
  onClose: () => void
}) {
  const { wsId } = useWorkspace()
  const toast = useToast()
  const [name, setName] = useState(course?.name ?? '')
  const [gradeLevel, setGradeLevel] = useState<string>(
    course ? (course.grade_level?.toString() ?? '') : addGradeLevel,
  )
  const [term, setTerm] = useState<CourseTerm>(course?.term ?? 'full_year')
  const [grade, setGrade] = useState(course?.grade ?? '')
  const [level, setLevel] = useState<CourseLevel>(course?.level ?? 'regular')
  const [subject, setSubject] = useState<Course['subject']>(course?.subject ?? null)
  const [saving, setSaving] = useState(false)

  async function save() {
    if (!wsId || !name.trim() || saving) return
    setSaving(true)
    const fields = {
      name: name.trim(),
      grade_level: gradeLevel ? Number(gradeLevel) : null,
      term,
      grade: grade.trim(),
      level,
      subject,
    }
    const res = course
      ? await supabase.from('courses').update(fields).eq('id', course.id)
      : await supabase.from('courses').insert({ workspace_id: wsId, position: count, ...fields })
    if (res.error) {
      toast('Could not save')
      setSaving(false)
      return
    }
    if (!course) onAdded(gradeLevel, wsId)
    onClose()
  }

  return (
    <Dialog
      title={course ? 'Edit class' : 'Add class'}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!name.trim() || saving}>
            {course ? 'Save changes' : 'Add'}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">Class name</span>
        <input
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="AP Calculus BC, Honors English…"
          autoFocus
        />
      </label>
      <div className="u-row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <label className="field" style={{ width: 130 }}>
          <span className="field-label">Grade level</span>
          <select className="select" value={gradeLevel} onChange={(e) => setGradeLevel(e.target.value)}>
            <option value="">Other</option>
            {GRADE_OPTIONS.map((g) => (
              <option key={g} value={g}>
                Grade {g}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ width: 150 }}>
          <span className="field-label">Level</span>
          <select className="select" value={level} onChange={(e) => setLevel(e.target.value as CourseLevel)}>
            {(Object.keys(LEVEL_LABELS) as CourseLevel[]).map((l) => (
              <option key={l} value={l}>
                {LEVEL_LABELS[l]}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ width: 150 }}>
          <span className="field-label">Term</span>
          <select className="select" value={term} onChange={(e) => setTerm(e.target.value as CourseTerm)}>
            <option value="full_year">Full year</option>
            <option value="s1">Semester 1</option>
            <option value="s2">Semester 2</option>
          </select>
        </label>
        <label className="field" style={{ width: 110 }}>
          <span className="field-label">Grade</span>
          <input
            className="input u-tabular"
            value={grade}
            onChange={(e) => setGrade(e.target.value)}
            placeholder="A, A-, 95"
          />
        </label>
      </div>
      {/* The a-g area. Only asked for when a UC is on the list — for everyone
          else this is a question about somebody else's application. Optional,
          and an unset course is EXCLUDED from the UC GPA rather than scored
          zero: guessing "Statistics" is (c) is safe, but "History of Jazz"
          could be (a) or (f), and a wrong guess moves a real student's number. */}
      {showSubject && (
        <label className="field">
          <span className="field-label">UC subject area (a–g)</span>
          <select
            className="select"
            value={subject ?? ''}
            onChange={(e) => setSubject((e.target.value || null) as Course['subject'])}
          >
            <option value="">Not classified</option>
            {AG_AREAS.map((a) => (
              <option key={a.letter} value={a.letter}>
                {a.letter} — {a.name}
              </option>
            ))}
          </select>
          <span className="field-help">
            UC counts only a–g courses toward its own GPA. Leave it unset if you
            aren’t sure — an unclassified class is left out, not counted as a zero.
          </span>
        </label>
      )}
    </Dialog>
  )
}

/* ============================ Page ============================ */

type PendingDelete = { kind: 'course'; row: Course } | { kind: 'score'; row: TestScore }

function deleteMessage(p: PendingDelete): string {
  if (p.kind === 'course') {
    return PROFILE_DELETE_COPY.course.message(p.row.name, p.row.grade_level, TERM_LABELS[p.row.term])
  }
  const s = p.row
  const label = SCORE_ROW_NAMES.label(TEST_KIND_LABELS[s.kind], s.kind === 'ap' ? s.subject : null, formatScoreValue(s))
  return PROFILE_DELETE_COPY.score.message(label, s.planned, s.test_date ? fmtDate(s.test_date) : null)
}

export default function ProfilePage() {
  const { wsId, isSupportingAdult, ownerName, canEdit } = useWorkspace()
  const toast = useToast()
  const version = useTableVersion('academic_profiles', 'activities_entries', 'test_scores', 'courses', 'list_schools')
  const [ap, setAp] = useState<Partial<AcademicProfile>>({})
  const [entries, setEntries] = useState<ActivityEntry[]>([])
  const [scores, setScores] = useState<TestScore[]>([])
  const [courses, setCourses] = useState<Course[]>([])
  /** Only to answer "is a UC on the list" — the UC panels are gated on it. */
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [entryDialog, setEntryDialog] = useState<{ entry: ActivityEntry | null; kind: 'activity' | 'honor' } | null>(null)
  const [scoreDialog, setScoreDialog] = useState<{ score: TestScore | null } | null>(null)
  const [courseDialog, setCourseDialog] = useState<{ course: Course | null } | null>(null)
  /** The class or score whose delete is waiting for a yes (#217). */
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const deletingRef = useRef(false)
  const addScoreRef = useRef<HTMLButtonElement>(null)
  const addCourseRef = useRef<HTMLButtonElement>(null)
  /* Add class opens at the grade level of the last class added in this visit
     (#115). Kept with the workspace it was saved in, so switching student
     never carries one student's grade to another; leaving Profile drops it.
     No guess from grad_year: the first Add starts at Other ('') as before.
     A workspace change clears the pick (render-time reset), so switching
     away and back starts at Other too; a save that lands after a switch is
     ignored via wsRef. */
  const [lastAdded, setLastAdded] = useState<{ wsId: string; gradeLevel: string } | null>(null)
  const [pickWs, setPickWs] = useState(wsId)
  if (pickWs !== wsId) {
    setPickWs(wsId)
    setLastAdded(null)
    setPendingDelete(null)
  }
  const wsRef = useRef(wsId)
  useEffect(() => { wsRef.current = wsId }, [wsId])
  const addGradeLevel = lastAdded && lastAdded.wsId === wsId ? lastAdded.gradeLevel : ''
  const [apLoaded, setApLoaded] = useState(false)
  const editable = canEdit('profile')

  const load = useCallback(async () => {
    if (!wsId) return
    const [a, e, t, c, s] = await Promise.all([
      supabase.from('academic_profiles').select('*').eq('workspace_id', wsId).maybeSingle(),
      supabase.from('activities_entries').select('*').eq('workspace_id', wsId).order('kind').order('position'),
      supabase.from('test_scores').select('*').eq('workspace_id', wsId).order('kind').order('position'),
      supabase.from('courses').select('*').eq('workspace_id', wsId).order('grade_level', { ascending: false, nullsFirst: false }).order('position'),
      supabase.from('list_schools').select('*').eq('workspace_id', wsId).order('position'),
    ])
    setSchools((s.data as ListSchool[]) ?? [])
    if (a.data) setAp(a.data as AcademicProfile)
    setEntries((e.data as ActivityEntry[]) ?? [])
    setScores((t.data as TestScore[]) ?? [])
    setCourses((c.data as Course[]) ?? [])
    setApLoaded(true)
  }, [wsId])

  useEffect(() => {
    load()
  }, [load, version])

  const persist = useMemo(
    () =>
      debounce(async (workspaceId: string, fields: Partial<AcademicProfile>) => {
        const { error } = await supabase
          .from('academic_profiles')
          .upsert({ workspace_id: workspaceId, ...fields })
        if (error) console.warn('profile save failed', error.message)
      }, 700),
    [],
  )

  function setField<K extends keyof AcademicProfile>(key: K, value: AcademicProfile[K]) {
    const next = { ...ap, [key]: value }
    setAp(next)
    if (wsId) {
      const { workspace_id: _ws, updated_at: _u, ...rest } = next as AcademicProfile
      persist(wsId, rest)
    }
  }

  const numField = (key: keyof AcademicProfile, label: string, opts?: { step?: string; max?: number; width?: number }) => (
    <label className="field" style={{ width: opts?.width ?? 140 }}>
      <span className="field-label">{label}</span>
      <input
        className="input u-tabular"
        type="number"
        step={opts?.step ?? '1'}
        max={opts?.max}
        min={0}
        disabled={!editable}
        value={(ap[key] as number | null) ?? ''}
        onChange={(e) => setField(key, (e.target.value === '' ? null : Number(e.target.value)) as never)}
      />
    </label>
  )

  const activities = entries.filter((e) => e.kind === 'activity')
  const honors = entries.filter((e) => e.kind === 'honor')
  const takenScores = scores.filter((s) => !s.planned)
  const plannedScores = scores.filter((s) => s.planned)
  const superscore = satSuperscore(scores)
  const bestAct = bestScore(scores, 'act')
  const bestPsat = bestScore(scores, 'psat')
  const apCount = takenScores.filter((s) => s.kind === 'ap').length

  const courseGroups = useMemo(() => {
    const groups = new Map<number | null, Course[]>()
    for (const c of courses) {
      const key = c.grade_level ?? null
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(c)
    }
    return [...groups.entries()].sort((a, b) => (b[0] ?? -1) - (a[0] ?? -1))
  }, [courses])

  /* The UC surfaces on this page exist only for a student actually applying to
     a UC. UC's GPA and subject rules are real but they are UC's — showing them
     to everyone turns the Profile tab into a quiz about a system most students
     are not in. */
  const isUCApplicant = useMemo(() => ucSchools(schools).length > 0, [schools])
  const ucgpa = useMemo(() => ucGpa(courses), [courses])
  const agRows = useMemo(() => agCoverage(courses), [courses])
  const ucUnclassified = useMemo(() => entries.filter((e) => !e.uc_category).length, [entries])

  async function moveEntry(entry: ActivityEntry, dir: -1 | 1) {
    const list = entries.filter((e) => e.kind === entry.kind)
    const idx = list.findIndex((e) => e.id === entry.id)
    const swap = list[idx + dir]
    if (!swap) return
    await Promise.all([
      supabase.from('activities_entries').update({ position: swap.position }).eq('id', entry.id),
      supabase.from('activities_entries').update({ position: entry.position }).eq('id', swap.id),
    ])
  }

  async function removeEntry(entry: ActivityEntry) {
    await supabase.from('activities_entries').delete().eq('id', entry.id)
    toast('Removed')
  }

  /** Deletes the one row the confirm named (#217). It asks for the deleted row
      back, because row-level security answers a refused delete with no error
      and 0 rows. */
  async function confirmDelete(target: PendingDelete) {
    if (deletingRef.current) return
    deletingRef.current = true
    const dropRow = () => {
      if (target.kind === 'course') setCourses((list) => list.filter((c) => c.id !== target.row.id))
      else setScores((list) => list.filter((s) => s.id !== target.row.id))
    }
    try {
      const table = target.kind === 'course' ? 'courses' : 'test_scores'
      const { data, error } = await supabase.from(table).delete().eq('id', target.row.id).select('id')
      if (!error && data?.length) {
        dropRow()
        toast(PROFILE_DELETE_COPY.removed)
        return
      }
      toast(PROFILE_DELETE_COPY[target.kind].failed, 'error')
      // Show what is really there: the row may already be gone. If this read
      // fails too, the list stays as it was rather than going empty.
      const left = await supabase.from(table).select('id').eq('id', target.row.id)
      if (!left.error && left.data.length === 0) dropRow()
    } finally {
      deletingRef.current = false
    }
  }

  /* Once the confirm closes, Dialog gives focus back to the delete button. If
     that row is gone, focus would fall to the page body, so it goes to the
     section's Add button instead. Runs after Dialog's own cleanup. */
  const lastDeleteKind = useRef<PendingDelete['kind'] | null>(null)
  useEffect(() => {
    if (pendingDelete) {
      lastDeleteKind.current = pendingDelete.kind
      return
    }
    const kind = lastDeleteKind.current
    lastDeleteKind.current = null
    const active = document.activeElement
    if (!kind || (active && active !== document.body)) return
    ;(kind === 'course' ? addCourseRef : addScoreRef).current?.focus()
  }, [pendingDelete])

  /* ---------- activities / honors list ----------
   * Plain render functions, called as entryList(…) / scoreRow(…), never as
   * <EntryList>: a component declared inside ProfilePage is a new type on every
   * render, which remounts every row and disconnects the Edit button a Dialog
   * gives focus back to on close (#159). */
  function entryList(list: ActivityEntry[], kind: 'activity' | 'honor') {
    return (
      <div className="u-stack" style={{ gap: 8 }}>
        {list.map((e, i) => {
          const time = kind === 'activity' ? formatTotalTime(e) : null
          const years = e.grades.trim() ? formatGradeRange(e.grades) : null
          return (
            <div className="entry-row card" key={e.id}>
              <span className="school-rank u-tabular" style={{ fontSize: 'var(--text-md)' }}>
                {i + 1}
              </span>
              <div className="entry-text">
                <div className="u-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <strong>{e.title}</strong>
                  {e.organization && <span className="u-sm u-muted">· {e.organization}</span>}
                </div>
                {e.description && <p className="u-sm u-muted">{e.description}</p>}
                {overLimitFields(e).map((o) => (
                  <p key={o.field} className="entry-over-limit u-xs req-overdue">
                    {ENTRY_OVER_LIMIT.note(o.field, o.over, kind)}
                  </p>
                ))}
                <span className="u-xs u-faint">
                  {[years, time].filter(Boolean).join(' · ')}
                </span>
                <div style={{ marginTop: 4 }}>
                  <Link to={`/app/essays/activity/${e.id}`} className="draft-link">
                    <ExternalLink /> Draft &amp; get feedback
                  </Link>
                </div>
              </div>
              {editable && (
                <span className="entry-tools">
                  <button className="btn-icon" aria-label={ENTRY_ROW_NAMES.moveUp(e.title, kind)} disabled={i === 0} onClick={() => moveEntry(e, -1)}>
                    <ArrowUp />
                  </button>
                  <button className="btn-icon" aria-label={ENTRY_ROW_NAMES.moveDown(e.title, kind)} disabled={i === list.length - 1} onClick={() => moveEntry(e, 1)}>
                    <ArrowDown />
                  </button>
                  <button className="btn-icon" aria-label={ENTRY_ROW_NAMES.edit(e.title, kind)} onClick={() => setEntryDialog({ entry: e, kind })}>
                    <Pencil />
                  </button>
                  <button className="btn-icon" aria-label={ENTRY_ROW_NAMES.remove(e.title, kind)} onClick={() => removeEntry(e)}>
                    <Trash2 />
                  </button>
                </span>
              )}
            </div>
          )
        })}
      </div>
    )
  }

  /* ---------- one test-score row ---------- */
  function scoreRow(s: TestScore) {
    return (
      <div className="score-row" key={s.id}>
        <span className={cls('test-badge', `test-${s.kind}`)}>{TEST_KIND_LABELS[s.kind]}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="u-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {s.kind === 'ap' && s.subject && <strong className="u-sm">{s.subject}</strong>}
            <span className="u-sm u-tabular">{formatScoreValue(s)}</span>
            {s.planned && <span className="chip chip-goal">Goal</span>}
          </div>
          {s.test_date && <span className="u-xs u-faint">{fmtDate(s.test_date)}</span>}
        </div>
        {editable && (
          <span className="u-row" style={{ gap: 2 }}>
            <button className="btn-icon" aria-label={SCORE_ROW_NAMES.edit(TEST_KIND_LABELS[s.kind], s.kind === 'ap' ? s.subject : null, formatScoreValue(s))}
              onClick={() => setScoreDialog({ score: s })}>
              <Pencil />
            </button>
            <button
              className="btn-icon"
              aria-label={SCORE_ROW_NAMES.remove(TEST_KIND_LABELS[s.kind], s.kind === 'ap' ? s.subject : null, formatScoreValue(s))}
              onClick={() => setPendingDelete({ kind: 'score', row: s })}
            >
              <Trash2 />
            </button>
          </span>
        )}
      </div>
    )
  }

  const sub = isSupportingAdult ? `${ownerName ?? 'This student'}’s` : 'Your'

  return (
    <div className="psheet page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">Profile</h1>
          <p className="ph-sub">
            {sub} academic snapshot — it powers the fit indicators on every school.
          </p>
        </div>
      </div>

      {/* -------- Academics -------- */}
      <section className="card card-pad">
        <h2 className="card-title">Academics</h2>
        {apLoaded && (
          <div className="profile-fields">
            {numField('gpa_uw', 'GPA (unweighted)', { step: '0.01', max: 5, width: 150 })}
            {numField('gpa_w', 'GPA (weighted)', { step: '0.01', max: 6, width: 150 })}
            <label className="field" style={{ width: 140 }}>
              <span className="field-label">Class rank</span>
              <input
                className="input"
                disabled={!editable}
                value={ap.class_rank ?? ''}
                onChange={(e) => setField('class_rank', e.target.value || null)}
                placeholder="12 / 400"
              />
            </label>
          </div>
        )}
      </section>

      {/* -------- Test scores -------- */}
      <section className="card card-pad" style={{ marginTop: 18 }}>
        <div className="u-spread">
          <h2 className="card-title title-icon" style={{ margin: 0 }}>
            <ClipboardList style={{ width: 16, height: 16, color: 'var(--sky-deep)' }} /> Test scores
          </h2>
          {editable && (
            <button ref={addScoreRef} className="btn btn-secondary btn-sm" onClick={() => setScoreDialog({ score: null })}>
              <Plus /> Add score
            </button>
          )}
        </div>

        {(superscore || bestAct != null || bestPsat != null || apCount > 0) && (
          <div className="profile-stats">
            {superscore && (
              <div className="profile-stat stat-brand">
                <span className="stat-cap">SAT superscore</span>
                <span className="stat-val u-tabular">{superscore.total}</span>
                <span className="stat-sub u-tabular">
                  {SAT_SECTION_LABELS.readingWriting} {superscore.ebrw} · {SAT_SECTION_LABELS.math}{' '}
                  {superscore.math}
                  {superscore.sittings > 1 ? ` · ${superscore.sittings} sittings` : ''}
                </span>
              </div>
            )}
            {bestAct != null && (
              <div className="profile-stat">
                <span className="stat-cap">Best ACT</span>
                <span className="stat-val u-tabular">{bestAct}</span>
                <span className="stat-sub">Composite</span>
              </div>
            )}
            {bestPsat != null && (
              <div className="profile-stat">
                <span className="stat-cap">Best PSAT</span>
                <span className="stat-val u-tabular">{bestPsat}</span>
                <span className="stat-sub">Total</span>
              </div>
            )}
            {apCount > 0 && (
              <div className="profile-stat">
                <span className="stat-cap">AP exams</span>
                <span className="stat-val u-tabular">{apCount}</span>
                <span className="stat-sub">reported</span>
              </div>
            )}
          </div>
        )}

        {takenScores.length === 0 && plannedScores.length === 0 ? (
          <p className="u-sm u-muted" style={{ marginTop: 12 }}>
            No scores yet. {editable ? 'Add SAT, ACT, AP, or PSAT results — plus upcoming test dates and goals.' : ''}
          </p>
        ) : (
          <div style={{ marginTop: 14 }}>
            {TEST_KIND_ORDER.map((k) => {
              const rows = takenScores.filter((s) => s.kind === k)
              if (rows.length === 0) return null
              return (
                <div key={k} className="score-group">
                  <div className="u-caps">{TEST_KIND_LABELS[k]}</div>
                  {rows.map((s) => scoreRow(s))}
                </div>
              )
            })}
            {plannedScores.length > 0 && (
              <div className="score-group">
                <div className="u-caps title-icon">
                  <Target style={{ width: 12, height: 12 }} /> Upcoming &amp; goals
                </div>
                {plannedScores.map((s) => scoreRow(s))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* -------- Classes -------- */}
      <section className="card card-pad" style={{ marginTop: 18 }}>
        <div className="u-spread">
          <h2 className="card-title title-icon" style={{ margin: 0 }}>
            <GraduationCap style={{ width: 17, height: 17, color: 'var(--moss-deep)' }} /> Classes
          </h2>
          {editable && (
            <button ref={addCourseRef} className="btn btn-secondary btn-sm" onClick={() => setCourseDialog({ course: null })}>
              <Plus /> Add class
            </button>
          )}
        </div>

        {courses.length === 0 ? (
          <p className="u-sm u-muted" style={{ marginTop: 12 }}>
            No classes yet.{' '}
            {editable ? 'Record each class with its grade level, term, level, and grade — they arrange into a transcript chart here.' : ''}
          </p>
        ) : (
          <div className="classes-chart">
            {courseGroups.map(([lvl, list]) => (
              <div key={lvl ?? 'other'} className="class-group">
                <div className="class-group-head">
                  <span>{lvl != null ? `Grade ${lvl}` : 'Other coursework'}</span>
                  <span className="u-xs u-faint u-tabular">{list.length}</span>
                </div>
                <div className="class-rows">
                  {list.map((c) => (
                    <div key={c.id} className={cls('class-row', editable && 'is-editable')}
                      onClick={editable ? () => setCourseDialog({ course: c }) : undefined}
                    >
                      <span className={cls('lvl-chip', LEVEL_CLASS[c.level])}>{LEVEL_LABELS[c.level]}</span>
                      <span className="class-name">{c.name}</span>
                      <span className="u-xs u-faint" style={{ whiteSpace: 'nowrap' }}>{TERM_SHORT[c.term]}</span>
                      <span className="class-grade u-tabular">{c.grade || '—'}</span>
                      {editable && (
                        <button
                          className="btn-icon class-del"
                          aria-label="Delete class"
                          onClick={(ev) => {
                            ev.stopPropagation()
                            setPendingDelete({ kind: 'course', row: c })
                          }}
                        >
                          <Trash2 />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* -------- The UC view of the transcript --------
          UC computes its OWN GPA and has its own subject requirements, and both
          are numbers a student cannot read off a transcript. Shown only when a
          UC is actually on the list — for everyone else this is arithmetic about
          somebody else's application. */}
      {isUCApplicant && (
        <section className="card card-pad" style={{ marginTop: 18 }}>
          <div className="u-spread">
            <h2 className="card-title title-icon" style={{ margin: 0 }}>
              <GraduationCap style={{ width: 17, height: 17, color: 'var(--moss-deep)' }} /> The UC
              view
            </h2>
            <span className="quiet">a–g courses · grades 10–11</span>
          </div>

          {ucgpa.unweighted == null ? (
            <p className="u-sm u-muted" style={{ marginTop: 12 }}>
              {ucGpaEmptyNote(courses.length, ucgpa)}
            </p>
          ) : (
            <>
              <div className="kv">
                <div>
                  <div className="k">UC unweighted</div>
                  <div className="v u-tabular">{ucgpa.unweighted.toFixed(2)}</div>
                </div>
                <div>
                  <div className="k">UC capped weighted</div>
                  <div className="v u-tabular">{ucgpa.cappedWeighted?.toFixed(2)}</div>
                </div>
                <div>
                  <div className="k">Honors points</div>
                  <div className="v u-tabular">
                    {ucgpa.honorsPoints}
                    <span className="u-sm u-faint"> / {UC_HONORS_CAP_TOTAL}</span>
                  </div>
                </div>
              </div>
              {/* Say what the figure is BUILT FROM. A GPA computed from four of
                  twenty classes must never be shown as if it were the whole
                  transcript — the "not tracked" rule, in a different shape. */}
              <p className="u-xs u-faint" style={{ marginTop: 12 }}>
                {ucGpaBasisNote(ucgpa)}
              </p>
              <p className="u-xs u-faint" style={{ marginTop: 6 }}>
                Assumes California residency — for nonresidents only AP and IB courses earn the
                extra point. UC asks for a minimum {UC_MIN_GPA_RESIDENT.toFixed(1)} in-state,{' '}
                {UC_MIN_GPA_NONRESIDENT.toFixed(1)} out-of-state.
              </p>
            </>
          )}

          <div className="rule-head" style={{ marginTop: 22 }}>
            <span>a–g subject requirements</span>
            <span className="quiet">
              {agRows.filter((a) => a.met).length} of {agRows.length} met
            </span>
          </div>
          <div className="rows">
            {agRows.map((a) => (
              <div
                key={a.letter}
                className="row"
                style={{ gridTemplateColumns: '22px minmax(0,1fr) auto' }}
              >
                <span className={cls('checkbox', a.met && 'on')} aria-hidden="true">
                  {a.met && <Check style={{ width: 12, height: 12 }} />}
                </span>
                <span className="rname">
                  <strong>
                    {a.letter} — {a.name}
                  </strong>
                  {a.recommended && (
                    <span className="rsub">{a.recommended} recommended</span>
                  )}
                </span>
                <span className={cls('meta', !a.met && 'warn')}>
                  {a.done} / {a.years} yr
                </span>
              </div>
            ))}
          </div>
          <p className="u-xs u-faint" style={{ marginTop: 10 }}>
            Counts every grade level, unlike the GPA — a 9th-grade language class counts toward
            the requirement even though its grade is not part of UC's calculation.
          </p>

          {/* ---- Activities & Awards ----
              The verifiable, useful fact is the SLOT COUNT: UC takes twenty
              entries against the Common App's ten, so a student with fourteen
              lists all fourteen for UC and must cut to ten for the Common App.
              No description character limit is stated — see UC_ACTIVITY_SLOTS. */}
          <div className="rule-head" style={{ marginTop: 22 }}>
            <span>Activities &amp; awards</span>
            <span className="quiet">
              {entries.length} of {UC_ACTIVITY_SLOTS} slots
            </span>
          </div>
          {entries.length === 0 ? (
            <p className="u-sm u-muted" style={{ marginTop: 12 }}>
              Nothing listed yet. UC takes up to {UC_ACTIVITY_SLOTS} entries — twice the Common
              App’s {COMMON_APP_ACTIVITY_SLOTS}.
            </p>
          ) : (
            <>
              <div className="uc-cover" style={{ marginTop: 12 }}>
                {UC_ACTIVITY_CATEGORIES.map((c) => {
                  const n = entries.filter((e) => e.uc_category === c.key).length
                  if (n === 0) return null
                  return (
                    <span key={c.key} className="tag tag-ivy">
                      {c.label} · {n}
                    </span>
                  )
                })}
                {ucUnclassified > 0 && (
                  <span className="tag tag-line">{ucUnclassified} not classified</span>
                )}
              </div>
              <p className="u-xs u-faint" style={{ marginTop: 10 }}>
                {entries.length > COMMON_APP_ACTIVITY_SLOTS ? (
                  <>
                    All {spell(entries.length)} fit UC’s {UC_ACTIVITY_SLOTS} slots. The Common App
                    takes {COMMON_APP_ACTIVITY_SLOTS}, so{' '}
                    {spell(entries.length - COMMON_APP_ACTIVITY_SLOTS)} of these will have to come
                    off that list — not this one.
                  </>
                ) : (
                  <>
                    UC takes up to {UC_ACTIVITY_SLOTS} entries, twice the Common App’s{' '}
                    {COMMON_APP_ACTIVITY_SLOTS} — there is room here for things that did not make
                    the Common App list.
                  </>
                )}
              </p>
            </>
          )}
        </section>
      )}

      {/* -------- Activities -------- */}
      <div className="u-spread" style={{ margin: '28px 0 12px' }}>
        <h2 className="section-title title-icon" style={{ margin: 0 }}>
          <Medal style={{ width: 16, height: 16, color: 'var(--gold-deep)' }} /> Activities
        </h2>
        {editable && (
          <button className="btn btn-secondary btn-sm" onClick={() => setEntryDialog({ entry: null, kind: 'activity' })}>
            <Plus /> Add activity
          </button>
        )}
      </div>
      {activities.length === 0 ? (
        <EmptyState icon={<Medal />} title="No activities yet">
          Build {isSupportingAdult ? `${ownerName ?? 'this student'}’s` : 'your'} Common App
          activities list here — each one gets a drafting space in the writing tab, with character
          counters so nothing gets cut off later.
        </EmptyState>
      ) : (
        entryList(activities, 'activity')
      )}

      {/* -------- Honors -------- */}
      <div className="u-spread" style={{ margin: '28px 0 12px' }}>
        <h2 className="section-title title-icon" style={{ margin: 0 }}>
          <Award style={{ width: 16, height: 16, color: 'var(--sky-deep)' }} /> Honors
        </h2>
        {editable && (
          <button className="btn btn-secondary btn-sm" onClick={() => setEntryDialog({ entry: null, kind: 'honor' })}>
            <Plus /> Add honor
          </button>
        )}
      </div>
      {honors.length === 0 ? (
        <EmptyState icon={<Award />} title="No honors yet">
          Awards, distinctions, and recognitions — up to five make the Common App.
        </EmptyState>
      ) : (
        entryList(honors, 'honor')
      )}

      {entryDialog && (
        <EntryDialog
          showUCCategory={isUCApplicant}
          entry={entryDialog.entry}
          kind={entryDialog.kind}
          count={entries.filter((e) => e.kind === entryDialog.kind).length}
          onClose={() => setEntryDialog(null)}
        />
      )}
      {scoreDialog && (
        <TestScoreDialog score={scoreDialog.score} count={scores.length} onClose={() => setScoreDialog(null)} />
      )}
      {courseDialog && (
        <CourseDialog
          course={courseDialog.course}
          count={courses.length}
          showSubject={isUCApplicant}
          addGradeLevel={addGradeLevel}
          onAdded={(gradeLevel, savedWs) => {
            if (savedWs === wsRef.current) setLastAdded({ wsId: savedWs, gradeLevel })
          }}
          onClose={() => setCourseDialog(null)}
        />
      )}
      {pendingDelete && (
        <ConfirmDialog
          title={PROFILE_DELETE_COPY[pendingDelete.kind].title}
          message={deleteMessage(pendingDelete)}
          onConfirm={() => confirmDelete(pendingDelete)}
          // Once Delete is pressed it can't be called off, so the dialog stays
          // until the answer is in; closing early would lose keyboard focus.
          onClose={() => {
            if (!deletingRef.current) setPendingDelete(null)
          }}
        />
      )}
    </div>
  )
}
