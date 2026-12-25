import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowRight,
  CalendarClock,
  Check,
  CircleDollarSign,
  Compass,
  FileText,
  Inbox,
  Layers,
  MessagesSquare,
  MousePointerClick,
  PenLine,
  ShieldCheck,
} from 'lucide-react'
import { CounselorDesk } from './CounselorDesk'
import { useReveal } from './useReveal'
import { COUNSELOR_FREE_THROUGH, PRICING, money } from '../lib/billing-prices'
import { ROSTER_NEXT_DEADLINE, lowerFirst } from '../lib/brief-copy'
import { nextDeadlineEmpty } from '../lib/caseload-signals'

/**
 * For counselors — rebuilt on the `ed-*` edition shell (2026-07-31), off the
 * `.mk-*` vocabulary it had shared with the pre-v0.28.0 students page.
 *
 * The product moved and the page had to move with it. `/app` for an advisor is
 * not a Morning Brief — it is THE LEDGER (v0.28.0), and the reason it isn't is
 * the most interesting thing this page can say: the brief caps a dashboard at
 * three items, one per lane, which is protective for a student with one
 * application to write and dangerous for an adult carrying thirty, because the
 * cap is exactly what hides the other twenty-nine.
 *
 * Two rules, the same two the students rework held to:
 *
 *  1. HONEST, NOT ASPIRATIONAL. Every claim was checked against the code.
 *     Casualties: the old page said the roster "flags the ones about to slip",
 *     which blurred two different things the dashboard keeps apart —
 *     `next_deadline` is filtered to today-or-later and is therefore NEVER
 *     late, and lateness is its own column (`overdue_*`, migration 000048). It
 *     also sold "no surprises on deadline eve" as prophecy; what Quad actually
 *     does is put the date and the past-due count on one screen. Prices now
 *     come from `lib/billing-prices.ts` instead of three hardcoded "$10"s.
 *  2. THE SCREENSHOT IS THE APP. The ledger section renders real `.cboard` /
 *     `.clanes` / `.cfigs` / `.table.ledger` classes from app.css, and the
 *     wording of its headline, lanes and figures follows what
 *     `composeCounselorBrief()` actually composes — including its tone gates,
 *     which is why no sentence below characterises a student or uses a gendered
 *     pronoun. If the ledger's type changes, this page changes with it.
 */

/* ---------------- the desk: five stops, five honest claims ----------------
   The ids are the CounselorDesk scene's zone ids — renaming one silently
   detaches the illustration from the copy. `time` keys the scene's light. */

interface CSpot {
  id: string
  time: string
  place: string
  title: string
  blurb: string
  icon: React.ReactNode
  mock: 'roster' | 'margins' | 'queue' | 'deadlines' | 'plus'
}

const CSPOTS: CSpot[] = [
  {
    id: 'roster',
    time: '8:05 AM',
    place: 'The folders',
    title: 'Open the day knowing where to start',
    blurb:
      'Every student on one table — status, essays done, what is waiting on you, what is past due, the next date, how long since they last touched anything. It sorts itself by who needs you, and the figures above it are the filter: click “Past due” and the table narrows to those students.',
    icon: <Layers />,
    mock: 'roster',
  },
  {
    id: 'margins',
    time: '12:40 PM',
    place: 'In the margins',
    title: 'Feedback beside the sentence it’s about',
    blurb:
      'Highlight a line, leave a note, suggest a rewrite. Your comment sits in the margin of their draft until they accept it. You start at Comment, so you suggest and they decide. You can edit their words only if they give you Edit, and the permission system enforces the level they chose. Every version stays, side by side.',
    icon: <PenLine />,
    mock: 'margins',
  },
  {
    id: 'queue',
    time: '3:15 PM',
    place: 'The letter tray',
    title: 'A queue that refills itself',
    blurb:
      'When a student asks for feedback they pick the version they mean, and that one lands in your tray. Sign off and it clears. Keep writing and it comes back — a sign-off older than the latest edit goes stale on its own, so “reviewed” never vouches for a draft that has moved on.',
    icon: <Inbox />,
    mock: 'queue',
  },
  {
    id: 'deadlines',
    time: 'The night before',
    place: 'The calendar',
    title: 'The date and the damage on one screen',
    blurb:
      'ED, ED II, EA, REA, RD, rolling — the next commitment for every student, plus a separate count of what has already gone past its date. Quad keeps those two apart on purpose: a deadline that has passed is not a deadline any more, and folding them together is how a late thing goes quiet.',
    icon: <CalendarClock />,
    mock: 'deadlines',
  },
  {
    id: 'plus',
    time: 'Pinned to the desk',
    place: 'The note card',
    title: `Free this season. Then ${money(PRICING.counselorBase)} + ${money(PRICING.counselorSeat)} a student.`,
    blurb:
      'Your students don’t pay. Every student you add gets Quad Plus, on you. Counselors are free at least through the 2026–27 application season; after that it is a flat monthly base plus a few dollars per student, and nothing else. No tiers.',
    icon: <CircleDollarSign />,
    mock: 'plus',
  },
]

const SPOT_LABELS = Object.fromEntries(CSPOTS.map((s) => [s.id, s.place]))

/* ---------------- dock mockups, in the app's own row vocabulary ---------- */

function CMock({ kind }: { kind: CSpot['mock'] }) {
  switch (kind) {
    case 'roster':
      return (
        <div className="rows">
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--clay-550)' }}>M</span>
            <span>Marcus D.</span>
            <span className="tag tag-clay">needs you</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--sun-750)' }}>P</span>
            <span>Priya R.</span>
            <span className="tag tag-sun">watch</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--ivy-500)' }}>A</span>
            <span>Amara J.</span>
            <span className="tag tag-stone">moving</span>
          </div>
        </div>
      )
    case 'margins':
      return (
        <div className="sm-mock-essay">
          <p>
            The scoreboard read 0–14, and I’d thrown both interceptions.{' '}
            <mark>What I did next mattered more than either of them.</mark>
          </p>
          <div className="sm-mock-note">
            <span className="ed-ava" style={{ background: 'var(--ivy-600)' }}>C</span>
            <p>
              <strong>You</strong> — strong pivot. Try leading with this line.
            </p>
          </div>
        </div>
      )
    case 'queue':
      return (
        <div className="rows">
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--sky-700)' }}>S</span>
            <span>
              Sofia — “Why us” <span className="rsub">v3</span>
            </span>
            <span className="meta">2d</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--clay-550)' }}>M</span>
            <span>
              Marcus — Common App essay <span className="rsub">asked you</span>
            </span>
            <span className="meta">1d</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--ivy-500)' }}>A</span>
            <span className="sm-settled">Amara — supplement</span>
            <span className="tag tag-ivy">signed off</span>
          </div>
        </div>
      )
    case 'deadlines':
      return (
        <div className="rows">
          <div className="row" style={{ gridTemplateColumns: '70px minmax(0,1fr) auto' }}>
            <span className="meta strong">NOV 1</span>
            <span>Leo — Cornell</span>
            <span className="tag tag-clay">ED</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: '70px minmax(0,1fr) auto' }}>
            <span className="meta strong">NOV 1</span>
            <span>Sofia — Michigan</span>
            <span className="tag tag-sky">EA</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: '70px minmax(0,1fr) auto' }}>
            <span className="meta strong">PAST</span>
            <span>Marcus — transcript request</span>
            <span className="tag tag-clay">9d late</span>
          </div>
        </div>
      )
    case 'plus':
      return (
        <div className="rows">
          <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <span>Monthly base</span>
            <span className="meta strong">{money(PRICING.counselorBase)} / mo</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <span>Each student</span>
            <span className="meta strong">{money(PRICING.counselorSeat)} / mo</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <span>
              <strong>Free through the {COUNSELOR_FREE_THROUGH} season</strong>
            </span>
            <span className="tag tag-ivy">$0 now</span>
          </div>
        </div>
      )
  }
}

/* ---------------- a day in the caseload ---------------- */

const CHAPTERS = [
  {
    time: '8:05 AM',
    title: 'Morning triage',
    body: 'The table has already sorted itself by who needs you: Marcus has four things past its date, Priya’s ED is next week, Diego has not touched anything in a fortnight. You did not build that order and you do not maintain it. You open the top row.',
  },
  {
    time: '12:40 PM',
    title: 'In the margins',
    body: 'Sofia asked for eyes on her “Why us” — on version three specifically, because the ask names a version. You highlight one sentence, suggest a sharper opening, and leave the deciding to her. Nothing you write moves a word of hers until she accepts it.',
  },
  {
    time: '3:15 PM',
    title: 'The sign-off',
    body: 'Two essays clear the tray with a mark-reviewed. If either student writes again tonight, that essay comes back — a sign-off older than the newest version goes stale by itself, so the tray tracks what they are actually submitting.',
  },
  {
    time: 'The night before',
    title: 'Deadline eve',
    body: 'Cornell ED closes tomorrow and there is nothing to chase, because the date has been on the same screen as the past-due count since September. Quad does not predict the slip. It just declines to hide it.',
  },
] as const

/* ---------------- what Quad refuses to let you do ---------------- */

const CANT = [
  {
    n: 'One',
    h: 'You can’t overwrite a draft unless they let you.',
    p: 'You start at Comment on essays, so your suggestions sit beside the student’s words until they accept them. You can edit their words only if they give you Edit. The permission system enforces the level they chose.',
  },
  {
    n: 'Two',
    h: 'You can’t see the family’s money.',
    p: 'A counselor’s default permission on Aid & costs is none — not view, none. Fees, waivers, net-price estimates and scholarships are family-only unless the student deliberately grants you more. You coach the work.',
  },
  {
    n: 'Three',
    h: 'You can’t take the work with you.',
    p: 'Leave a workspace, or delete your account outright, and the student keeps every draft, every version, every comment and every plan. Your feedback stays where you left it. The workspace was always theirs.',
  },
]

/* ---------------- page ---------------- */

export default function CounselorsMarketing() {
  const [active, setActive] = useState<CSpot>(CSPOTS[0])
  const [touched, setTouched] = useState(false)
  useReveal()

  // The masthead carries today's real date, as the app's own brief does.
  const today = useMemo(
    () =>
      new Date().toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      }),
    [],
  )

  function pick(id: string) {
    const s = CSPOTS.find((sp) => sp.id === id)
    if (!s) return
    setTouched(true)
    setActive(s)
  }

  // The dock is keyed by the stop so it fades in again, which remounts the
  // tabs inside it. A pick made from a tab hands focus to the new tab.
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const focusTab = useRef(false)
  useEffect(() => {
    if (!focusTab.current) return
    focusTab.current = false
    tabRefs.current[active.id]?.focus()
  }, [active.id])

  function pickTab(id: string) {
    // Only a real change remounts the dock; re-picking the current tab must
    // not leave the flag set, or a later desk pick would steal focus.
    if (id !== active.id) focusTab.current = true
    pick(id)
  }

  function onTabKey(e: React.KeyboardEvent<HTMLButtonElement>) {
    // Leave browser shortcuts such as Alt+Left alone.
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const i = CSPOTS.findIndex((s) => s.id === active.id)
    const n = CSPOTS.length
    const next =
      e.key === 'ArrowRight' ? (i + 1) % n
      : e.key === 'ArrowLeft' ? (i - 1 + n) % n
      : e.key === 'Home' ? 0
      : e.key === 'End' ? n - 1
      : -1
    if (next < 0) return
    e.preventDefault()
    pickTab(CSPOTS[next].id)
  }

  // A quiet auto-tour until the visitor takes over.
  useEffect(() => {
    if (touched) return
    const t = setInterval(() => {
      setActive((a) => CSPOTS[(CSPOTS.findIndex((s) => s.id === a.id) + 1) % CSPOTS.length])
    }, 5600)
    return () => clearInterval(t)
  }, [touched])

  return (
    <div className="ed">
      {/* ---------------- masthead ---------------- */}
      <section className="ed-hero">
        <div className="ed-wrap">
          <p className="ed-masthead">
            <span>{today}</span>
            <span className="ed-masthead-r">An edition for counselors</span>
          </p>
          <h1 className="ed-headline display">
            Thirty students,
            <br />
            <em>one ledger.</em>
          </h1>
          <p className="ed-deck">
            A dashboard that names who to start with and then shows you everybody — status,
            essays, what is waiting on you, what is already late, the next date — on one
            sortable table with no cap and no truncation. Breadth when you step back, their
            whole workspace when you drill in.
          </p>
          <div className="ed-cta">
            <Link to="/signup" className="btn btn-accent btn-lg">
              Start with your students <ArrowRight />
            </Link>
            <a href="#ledger" className="ed-jump">
              See what you open at 8am
            </a>
          </div>
          <p className="ed-fine">
            Free for counselors at least through the {COUNSELOR_FREE_THROUGH} application
            season · your students never pay
          </p>
        </div>
      </section>

      {/* ---------------- the ledger itself ---------------- */}
      <section className="ed-sec reveal" id="ledger">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>What you open</span>
            <span>The counselor’s ledger</span>
          </div>
          <h2 className="ed-h2 display">Every dashboard in Quad is three items. Yours isn’t.</h2>
          <p className="ed-lede">
            A student’s dashboard is a dated brief that shows at most three things, one per
            lane — it is what stops a forty-supplement pile from flooding the page on the
            morning they can least afford to read it. Handed to someone carrying thirty
            students, that same cap names one student, one queue and one silence, and hides
            the other twenty-nine. So your edition keeps the brief’s dateline, its headline
            and its voice, and puts the density back underneath.
          </p>

          <figure className="ed-screen is-wide">
            <div className="ed-screen-bar" aria-hidden>
              <span />
              <span />
              <span />
              <em>Quad · counselor</em>
            </div>
            <div className="ed-screen-body">
              <div className="cboard">
                {/* Every string in this replica is one `composeCounselorBrief()`
                    really emits, and the numbers agree with each other: 12
                    students = 3 needing a nudge + 2 quiet + 7 moving; the queue figure (5)
                    is the sum of the To-read column; Marcus is the lead, so the
                    headline takes its short branch — the long one is only
                    composed when the lead has an upcoming deadline, and his row
                    has none: everything dated is past, so it reads "none
                    upcoming" (#77). */}
                <div className="dateline">
                  <span>Wednesday, October 21, 2026 — busy but fair</span>
                  <span className="season">Early Decision in eleven days</span>
                </div>
                <p className="brief-headline">Start with Marcus Delgado.</p>
                <p className="brief-deck">
                  Two more need a nudge today. Five essays sit in your queue, and the other
                  seven students are moving without you.
                </p>

                <div className="clanes">
                  <section className="clane">
                    <div className="eyebrow">Marcus</div>
                    <p>
                      Four things past due and two weeks quiet. Whatever happened, the file
                      will show it.
                    </p>
                  </section>
                  <section className="clane">
                    <div className="eyebrow">The queue</div>
                    <p>
                      Three students asked you directly. Twenty focused minutes clears the
                      stack.
                    </p>
                  </section>
                  <section className="clane">
                    <div className="eyebrow">The quiet</div>
                    <p>Diego and Priya have gone quiet for a fortnight or more.</p>
                  </section>
                </div>

                <div className="cfigs is-four" aria-hidden>
                  <span className="cfig">
                    <span className="n">12</span>
                    <span className="l">Students</span>
                  </span>
                  <span className="cfig cfig-urgent">
                    <span className="n">3</span>
                    <span className="l">Need you</span>
                  </span>
                  <span className="cfig cfig-urgent">
                    <span className="n">5</span>
                    <span className="l">Essays to read</span>
                  </span>
                  {/* No figure is shown pressed: the table underneath is the
                      unfiltered roster ("12 students"), and marking one active
                      while showing everybody would illustrate the filter doing
                      nothing. */}
                  <span className="cfig cfig-urgent">
                    <span className="n">4</span>
                    <span className="l">Past due</span>
                  </span>
                </div>

                <section className="sec">
                  <div className="rule-head">
                    <span>The roster — 12 students</span>
                  </div>
                  <div className="table-scroll">
                    <table className="table ledger">
                      <thead>
                        <tr>
                          <th>Student</th>
                          <th className="is-desc">Status</th>
                          <th>Essays done</th>
                          <th>To read</th>
                          <th>Next deadline</th>
                        </tr>
                      </thead>
                      <tbody>
                        <RosterRow
                          name="Marcus Delgado"
                          year="Class of 2027"
                          tint="var(--clay-550)"
                          status="needs you"
                          tone="st-need"
                          why="four things past due"
                          late={4}
                          done={2}
                          total={9}
                          read={1}
                        />
                        <RosterRow
                          name="Priya Raman"
                          year="Class of 2027"
                          tint="var(--sun-750)"
                          status="watch"
                          tone="st-watch"
                          why="quiet for 16 days"
                          done={5}
                          total={8}
                          read={0}
                          date="Nov 1"
                          what="Michigan — Early Action"
                          soon
                        />
                        <RosterRow
                          name="Diego Ferreira"
                          year="Class of 2027"
                          tint="var(--stone-550)"
                          status="watch"
                          tone="st-watch"
                          why="nothing drafted yet"
                          done={0}
                          total={6}
                          read={0}
                          date="Nov 30"
                          what="UC application"
                        />
                        <RosterRow
                          name="Amara Johnson"
                          year="Class of 2027"
                          tint="var(--ivy-500)"
                          status="moving"
                          tone="st-move"
                          why="nothing overdue"
                          done={7}
                          total={7}
                          read={3}
                          date="Jan 2"
                          what="Regular Decision"
                        />
                        <RosterRow
                          name="Leo Park"
                          year="Class of 2028"
                          tint="var(--sky-700)"
                          status="moving"
                          tone="st-move"
                          why="nothing overdue"
                          done={6}
                          total={9}
                          read={1}
                          date="Nov 15"
                          what="Rolling — Penn State"
                        />
                      </tbody>
                    </table>
                  </div>
                </section>

                <p className="brief-foot">
                  QUAD · COUNSELOR’S EDITION · PRINTED FRESH AT EVERY VISIT
                </p>
              </div>
            </div>
            <figcaption>
              An illustration of a counselor’s first screen, set in the app’s own type and
              built from the same stylesheet — the headline, the three lanes and the figures
              are the shapes Quad actually composes. Five of twelve students are shown here
              for room; the real table shows every one of them, and eight facts each. There
              is no model behind any of the wording — every sentence Quad writes is a
              human-written line chosen by arithmetic.
            </figcaption>
          </figure>

          <p className="ed-aside">
            The figures are not a KPI row — they are the filter. Clicking <em>Past due</em>{' '}
            narrows the table to those students; clicking it again puts everyone back. It is
            the one number a counselor is actually looking for at 8am, and it does something
            when you press it.
          </p>
        </div>
      </section>

      {/* ---------------- the desk tour ----------------
          Deliberately NOT a `.reveal`: it is tall, it is the one thing on this
          page a spec would click, and an illustration fading in under a click
          is a flake waiting to happen. Same reasoning as the students tour. */}
      <section className="ed-sec" id="desk">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>The whole desk</span>
            <span>Five places</span>
          </div>
          <h2 className="ed-h2 display">Walk around it.</h2>
          <p className="ed-lede">
            Behind that one table is the rest of the season — the margins, the tray, the
            dates, and the note card that says what this costs. Pick a spot.
          </p>

          <div className="ed-tour">
            <div className="mk-scene">
              <CounselorDesk active={active.id} onSelect={pick} labels={SPOT_LABELS} />
              {!touched && (
                <p className="mk-scene-hint">
                  <MousePointerClick />
                  <span>
                    <span className="hint-click">Click</span>
                    <span className="hint-tap">Tap</span> a spot on the desk to explore it
                  </span>
                </p>
              )}
            </div>

            <div
              className="ed-dock"
              key={active.id}
              id="desk-stop-panel"
              role="tabpanel"
              aria-labelledby={`desk-stop-tab-${active.id}`}
            >
              <div className="ed-dock-copy">
                <p className="ed-place">
                  {active.icon} <span>{active.place}</span>
                  <i className="mk-time">· {active.time}</i>
                </p>
                <h3 className="display">{active.title}</h3>
                <p className="ed-dock-blurb">{active.blurb}</p>
                <div
                  className="ed-dots"
                  role="tablist"
                  aria-label="Desk stops"
                  onFocus={() => setTouched(true)}
                >
                  {CSPOTS.map((s) => (
                    <button
                      key={s.id}
                      ref={(el) => {
                        tabRefs.current[s.id] = el
                      }}
                      id={`desk-stop-tab-${s.id}`}
                      role="tab"
                      aria-selected={active.id === s.id}
                      aria-controls="desk-stop-panel"
                      tabIndex={active.id === s.id ? 0 : -1}
                      aria-label={s.place}
                      className={active.id === s.id ? 'on' : ''}
                      onClick={() => pickTab(s.id)}
                      onKeyDown={onTabKey}
                    />
                  ))}
                </div>
              </div>
              <div className="ed-dock-mock">
                <CMock kind={active.mock} />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- a day in the caseload ---------------- */}
      <section className="ed-sec reveal" id="day">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>A day in the caseload</span>
            <span>Not a feature list — a Tuesday</span>
          </div>
          <h2 className="ed-h2 display">What the work actually feels like.</h2>
          <div className="ed-numbered">
            {CHAPTERS.map((c) => (
              <div className="ed-num-item" key={c.title}>
                <span className="ed-num">{c.time}</span>
                <div>
                  <h3 className="display">{c.title}</h3>
                  <p>{c.body}</p>
                </div>
              </div>
            ))}
          </div>
          <p className="ed-aside">
            The whole loop lives in one place — no forwarded documents, no
            did-you-see-my-email, no version called FINAL_v3.
          </p>
        </div>
      </section>

      {/* ---------------- the spreadsheet ---------------- */}
      <section className="ed-sec reveal" id="spreadsheet">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>The old way</span>
            <span>Retire the September spreadsheet</span>
          </div>
          <h2 className="ed-h2 display">
            A spreadsheet can answer what you typed into it.
          </h2>
          <p className="ed-lede">
            That is the whole limitation, and it is not a small one. It cannot tell you what
            changed since you last looked, because nothing changes in it unless you change
            it — which means every fact in it is as old as your last free afternoon.
          </p>

          <div className="cm-vs">
            <figure>
              <div className="cm-sheet">
                <span className="cm-sheet-tab">Caseload_2027_FINAL_v3.xlsx</span>
                <table aria-hidden>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Essay??</th>
                      <th>ED/EA/RD</th>
                      <th>Sent??</th>
                      <th>NOTES</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Marcus</td>
                      <td>v2?</td>
                      <td>RD</td>
                      <td>—</td>
                      <td>check w/ mom</td>
                    </tr>
                    <tr>
                      <td>Priya</td>
                      <td>done??</td>
                      <td className="c-red">ED!!</td>
                      <td>?</td>
                      <td>ask about supp</td>
                    </tr>
                    <tr>
                      <td>Sofia</td>
                      <td>y</td>
                      <td>EA</td>
                      <td>y?</td>
                      <td className="c-yellow">RE-CHECK</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <figcaption>
                Rebuilt every fall. Names down the side, deadlines across the top, colours
                that mean something only to you, and a question mark doing the work of a
                status.
              </figcaption>
            </figure>

            <figure>
              <div className="ed-surface">
                <div className="rows">
                  <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
                    <span className="ed-ava" style={{ background: 'var(--clay-550)' }}>M</span>
                    <span>
                      Marcus D. <span className="rsub">4 past due</span>
                    </span>
                    <span className="tag tag-clay">needs you</span>
                  </div>
                  <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
                    <span className="ed-ava" style={{ background: 'var(--sun-750)' }}>P</span>
                    <span>
                      Priya R. <span className="rsub">quiet 16 days</span>
                    </span>
                    <span className="tag tag-sun">watch</span>
                  </div>
                  <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
                    <span className="ed-ava" style={{ background: 'var(--sky-700)' }}>S</span>
                    <span>
                      Sofia R. <span className="rsub">asked for feedback</span>
                    </span>
                    <span className="tag tag-sky">1 to read</span>
                  </div>
                  <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
                    <span className="ed-ava" style={{ background: 'var(--ivy-500)' }}>A</span>
                    <span>
                      Amara J. <span className="rsub">7 of 7 essays final</span>
                    </span>
                    <span className="tag tag-stone">moving</span>
                  </div>
                </div>
              </div>
              <figcaption>
                In Quad the roster is a reading of the work itself — essay status, dates,
                requests for feedback, how long since anyone touched it — recomputed across
                every student each time you open it, and sorted so the top of the table is
                whoever needs you today.
              </figcaption>
            </figure>
          </div>

          <ul className="cm-checks">
            <li>
              <Check /> Triage you didn’t type
            </li>
            <li>
              <Check /> Facts that are as fresh as the student’s last keystroke
            </li>
            <li>
              <Check /> One click into any student’s workspace — and one back
            </li>
          </ul>
        </div>
      </section>

      {/* ---------------- the rest of the desk ---------------- */}
      <section className="ed-sec reveal" id="rest">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>Also on the desk</span>
            <span>Three more</span>
          </div>
          <h2 className="ed-h2 display">The rest of the job, in the same place.</h2>
          <div className="ed-lanes">
            <div className="ed-card">
              <span className="ed-card-icon">
                <FileText />
              </span>
              <h3 className="display">Brag sheets, your way</h3>
              <p>
                Write your own questionnaire or start from a built-in template. The student
                fills it in as a resumable draft and submits it back as a clean PDF, filed in
                their vault: raw material for a letter that sounds like them.
              </p>
            </div>
            <div className="ed-card">
              <span className="ed-card-icon">
                <MessagesSquare />
              </span>
              <h3 className="display">One thread per student</h3>
              <p>
                Every workspace has a team thread with everyone on it, plus direct messages
                for the side conversation. No reply-all archaeology to work out who last said
                what about which essay.
              </p>
            </div>
            <div className="ed-card">
              <span className="ed-card-icon">
                <Compass />
              </span>
              <h3 className="display">Drill in, step out</h3>
              <p>
                Open a name and you are inside that student’s whole workspace — schools,
                essays, planner, materials — working exactly where they work, at exactly the
                access they gave you. One click puts you back at the table.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- three things you can't do ---------------- */}
      <section className="ed-sec reveal" id="trust">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>On purpose</span>
            <span>Three refusals</span>
          </div>
          <h2 className="ed-h2 display">Three things you can’t do on Quad.</h2>
          <p className="ed-lede">
            A student hands you access to the most nerve-racking year of their life. What you
            cannot do with it matters at least as much as what you can.
          </p>
          <div className="ed-numbered">
            {CANT.map((c) => (
              <div className="ed-num-item" key={c.h}>
                <span className="ed-num">{c.n}</span>
                <div>
                  <h3 className="display">{c.h}</h3>
                  <p>{c.p}</p>
                </div>
              </div>
            ))}
          </div>
          <p className="ed-aside">
            Trust isn’t a policy page here. Every read and write is checked in the database
            itself, not merely hidden in the interface.
          </p>
        </div>
      </section>

      {/* ---------------- human, not artificial ---------------- */}
      <section className="ed-sec reveal" id="human">
        <div className="ed-wrap">
          <div className="ed-panel">
            <span className="ed-panel-icon">
              <ShieldCheck />
            </span>
            <div>
              <h2 className="ed-h2 display">The feedback has your name on it.</h2>
              <p>
                Quad never writes, rewrites or polishes a word of a student’s essay. There is
                no model call anywhere in the product — not to draft, not to score, not to
                suggest a sentence, not even to compose the dashboard you just looked at.
                When you mark an essay reviewed, it means a person read it: you. That is
                worth something to the student, and it is worth something to whoever reads
                the essay next.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- FAQ ---------------- */}
      <section className="ed-sec reveal" id="counselor-faq">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>Fair questions</span>
          </div>
          <h2 className="ed-h2 display">Ask the awkward ones.</h2>
          <div className="ed-faq">
            <div className="ed-faq-item">
              <h3>What does it cost?</h3>
              <p>
                Nothing today. Counselors are free at least through the{' '}
                {COUNSELOR_FREE_THROUGH} application season, and nobody is being charged
                while Quad is in beta. At launch it is a flat {money(PRICING.counselorBase)} a
                month plus {money(PRICING.counselorSeat)} per student — no tiers. We will tell
                you well before anything changes.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Do my students pay anything?</h3>
              <p>
                No. Quad is free for students, and every student you add gets Quad Plus with
                you covering it — which, while counselors are free, means nobody pays at all.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>What happens when a student revises after I sign off?</h3>
              <p>
                The essay comes back to your tray. A sign-off older than the newest version
                goes stale automatically, so “reviewed” always refers to the draft they are
                actually submitting rather than one you read a fortnight ago.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Can I see a family’s financial information?</h3>
              <p>
                Not unless they deliberately grant it. A counselor’s default permission on Aid
                &amp; costs is none, and permissions are set per person and per section by the
                student.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Do you support districts, SSO, or roster sync?</h3>
              <p>
                Not today. Quad is built for a counselor and their students — you invite each
                student with a link, and accepting it connects their workspace to your
                caseload. If you need a district-level rollout we are not there yet, and we
                would rather tell you that than sell it to you.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Is there AI feedback on essays?</h3>
              <p>
                No. Quad makes no model calls at all. Every word
                of feedback comes from a human in the margins.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>What if the student already uses Quad?</h3>
              <p>
                One invite link connects the workspace they already have. Nothing moves,
                nothing resets, nothing is re-entered — they accept, and their application
                appears on your table exactly as they left it.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>What if I stop working with a student?</h3>
              <p>
                They keep everything — every draft, every version, every comment, every plan.
                It was always theirs, and that is true whether you leave the workspace or
                delete your account entirely.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- closer ---------------- */}
      <section className="ed-final reveal">
        <div className="ed-wrap">
          <p className="ed-masthead">
            <span>This afternoon</span>
          </p>
          <h2 className="ed-headline display">
            End the day with an <em>empty tray.</em>
          </h2>
          <p className="ed-deck">
            Send your first invite today — accepting it creates or connects the student’s
            workspace and seats them on your plan. Free at least through the{' '}
            {COUNSELOR_FREE_THROUGH} season, and nothing to cancel.
          </p>
          <div className="ed-cta">
            <Link to="/signup" className="btn btn-accent btn-lg">
              Start with your students <ArrowRight />
            </Link>
            <Link to="/pricing" className="ed-jump">
              See the full pricing math
            </Link>
          </div>
        </div>
      </section>
    </div>
  )
}

/* ---------------- one roster row of the replica ----------------
   Reproduces the cell shapes of `StudentCell` / `EssayMeter` in
   `app/dash/parts.tsx` with plain spans — those components take a real
   `CaseloadRow` and render `Link`s, and a marketing page has neither a row nor
   anywhere for the link to go. The CLASSES are the app's, so the replica
   inherits the real styling. */

function RosterRow(props: {
  name: string
  year: string
  tint: string
  status: string
  tone: string
  why: string
  done: number
  total: number
  read: number
  /** Absent = no upcoming date — `next_deadline` is nullable. */
  date?: string
  /** Things past their date; with no `date`, picks the app's empty wording. */
  late?: number
  what?: string
  soon?: boolean
}) {
  const pct = props.total === 0 ? 0 : Math.round((props.done / props.total) * 100)
  return (
    <tr>
      <td>
        <span className="roster-who">
          <span className="ed-ava" style={{ background: props.tint }}>
            {props.name[0]}
          </span>
          <span className="roster-who-text">
            <strong className="u-truncate">{props.name}</strong>
            <span className="u-xs u-faint">{props.year}</span>
          </span>
        </span>
      </td>
      <td>
        <span className="lstat">
          <strong className={`rstat ${props.tone}`}>{props.status}</strong>
          <span className="u-xs u-faint u-truncate">{props.why}</span>
        </span>
      </td>
      <td>
        <span className="roster-ready">
          <span className={pct === 100 ? 'meter meter-done' : 'meter'}>
            <span style={{ width: `${pct}%` }} />
          </span>
          <span className="u-xs u-faint u-tabular">
            {props.done}/{props.total}
          </span>
        </span>
      </td>
      <td>
        {props.read > 0 ? (
          <span className="chip chip-sky">{props.read}</span>
        ) : (
          <span className="u-xs u-faint">—</span>
        )}
      </td>
      <td>
        {props.date ? (
          <span className="lnext">
            <span className={props.soon ? 'meta warn' : 'meta'}>{props.date}</span>
            <span className="u-xs u-faint u-truncate">{props.what}</span>
          </span>
        ) : (
          <span className="u-xs u-faint">
            {lowerFirst(
              ROSTER_NEXT_DEADLINE[
                nextDeadlineEmpty({
                  next_deadline: props.date ?? null,
                  reqs_overdue: 0,
                  overdue_total: props.late ?? 0,
                }) ?? 'noDate'
              ],
            )}
          </span>
        )}
      </td>
    </tr>
  )
}
