import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowRight,
  Bell,
  CalendarDays,
  CircleDollarSign,
  Eye,
  HeartHandshake,
  Lock,
  MessagesSquare,
  Milestone,
  MousePointerClick,
  PenLine,
  Users,
} from 'lucide-react'
import { QuadScene } from './QuadScene'
import { useReveal } from './useReveal'
import { PEOPLE_COMMENTS } from '../lib/brief-copy'

/** The Today mock's case (#136): it renders the same words the real Today does. */
const MOCK_FEEDBACK = { name: 'Ms. Rivera', fromRivera: 6, total: 8 } as const

/**
 * For students — rebuilt on the Morning Brief (v0.27.0).
 *
 * The old page sold a dashboard: six illustrated buildings, a feature grid, and
 * a hero that promised "together". The app it was selling no longer looks like
 * that. So this page is an *edition* — a dateline, a serif headline, prose in a
 * single column, mono metadata, hard rules instead of a wall of cards, and one
 * clay action per screenful.
 *
 * Two rules held while writing it:
 *
 *  1. HONEST, NOT ASPIRATIONAL. Every claim below was checked against the code.
 *     Casualties of that check: the old page promised students a "live activity
 *     feed" (the `activity` table is only ever read on the adults-only caseload
 *     detail page), a list balanced "reach, target, likely" (the app says
 *     *safety*), deadlines that warn when dates "collide" (the only conflict
 *     check is two schools both set to Early Decision), "encrypted at rest"
 *     (nothing in this repo substantiates that), and "free for students —
 *     always" (`STUDENT_PLUS_FREE` is true *for now*, with a $9.99 price
 *     already wired behind it).
 *  2. NOTHING SHARED GETS RESTYLED. Every class here is either new (`ed-`),
 *     an app primitive that is already global (`.rule-head`, `.rows`, `.row`,
 *     `.tag`, `.meta`, `.quiet`, `.brief-*`, `.btn`), or a marketing class used
 *     verbatim with no rule changes (`.mk-scene`, `.mk-scene-hint`, `.reveal`).
 *     The counselors page shares most of the old `.mk-*` vocabulary and is
 *     being reworked separately — this file must not move it a pixel.
 *
 * The screenshot section deliberately borrows the app's REAL brief classes from
 * app.css rather than re-implementing them. If the brief's type changes, this
 * page changes with it, which is the only way a marketing screenshot stays true.
 */

/* ---------------- the tour: six places, six honest claims ---------------- */

interface Spot {
  id: string
  place: string
  title: string
  blurb: string
  icon: React.ReactNode
  mock: 'deadlines' | 'essay' | 'people' | 'loop' | 'money' | 'decision'
}

const SPOTS: Spot[] = [
  {
    id: 'admissions',
    place: 'Admissions Hall',
    title: 'Deadlines that keep themselves',
    blurb:
      'Every school you add arrives with its own requirement checklist and its round attached — ED, ED II, EA, REA, RD or rolling. One planner holds all of it, counts down the next wave, and says something if two schools are both set to Early Decision.',
    icon: <CalendarDays />,
    mock: 'deadlines',
  },
  {
    id: 'library',
    place: 'The Library',
    title: 'Essays, reviewed in the margins',
    blurb:
      'Keep as many versions of an essay as you like, side by side, each one commentable. The people you invited can highlight a sentence and suggest a rewrite — and the rewrite only touches your draft when you press Accept.',
    icon: <PenLine />,
    mock: 'essay',
  },
  {
    id: 'center',
    place: 'Student Center',
    title: 'Your people, your rules',
    blurb:
      'Invite a parent, a counselor or a teacher with one link. Access is per person and per section, at four levels — none, view, comment, edit — and you can change any of it later. Read-only means read-only.',
    icon: <Users />,
    mock: 'people',
  },
  {
    id: 'kiosk',
    place: 'The Bulletin Board',
    title: 'Everyone stays in the loop',
    blurb:
      'A notification when someone answers you, and a team thread plus direct messages for everything that isn’t feedback on a draft. Chat is open to everyone in the workspace — even an observer who cannot change a thing.',
    icon: <Bell />,
    mock: 'loop',
  },
  {
    id: 'aid',
    place: 'Financial Aid Office',
    title: 'The money, in one place',
    blurb:
      'Application fees and waivers, each school’s own net-price estimate, and scholarships tracked from applied to won. Your family can see and discuss all of it; a counselor cannot, unless you decide otherwise.',
    icon: <CircleDollarSign />,
    mock: 'money',
  },
  {
    id: 'flag',
    place: 'The Flagpole',
    title: 'Decision day, together',
    blurb:
      'Log each answer as it lands. Put the offers side by side on real numbers — cost, grants, work-study, loans, what you would actually pay. Commit, and the enrollment checklist writes itself into your planner.',
    icon: <Milestone />,
    mock: 'decision',
  },
]

/* ---------------- who reviews, in the app's own shapes ---------------- */

interface Person {
  name: string
  initial?: string
  icon?: 'chat'
  tint: string
}

const PEOPLE: Person[] = [
  { name: 'Your counselor', initial: 'C', tint: 'var(--sky-600)' },
  { name: 'Mom', initial: 'M', tint: 'var(--clay-550)' },
  { name: 'Dad', initial: 'D', tint: 'var(--ivy-500)' },
  { name: 'Aunt Betty', initial: 'B', tint: 'var(--plum)' },
  { name: 'Coach Rivera', initial: 'R', tint: 'var(--sun-750)' },
  { name: 'Ms. Chen', initial: 'C', tint: 'var(--sky-700)' },
  { name: 'Your neighbour who majored in this', initial: 'N', tint: 'var(--stone-550)' },
  { name: 'The group chat', icon: 'chat', tint: 'var(--ivy-600)' },
  { name: 'Grandpa', initial: 'G', tint: 'var(--plum)' },
]

/* ---------------- the three lanes, which are the app's shape ---------------- */

const LANES = [
  {
    k: 'People',
    h: 'Your people',
    p: 'Who answered you, and who is still waiting. Feedback is the first thing on the page, and usually the headline — you never have to go hunting for it.',
  },
  {
    k: 'Work',
    h: 'The writing',
    p: 'One late thing, or tonight’s desk, or the size of the pile — whichever is actually true today. Never all three at once, and never a percentage.',
  },
  {
    k: 'Shape',
    h: 'The shape of the list',
    p: 'Whether the list is sorted, and whether it leans somewhere you would defend out loud. Reaches, targets, safeties — counted, not scored.',
  },
]

/* ---------------- quiet mechanics: the redesign's actual decisions -------- */

const QUIET = [
  {
    n: 'One',
    h: 'Forty supplements, one evening',
    p: 'The Essays page names the pile out loud, then suggests two or three for tonight based on how much time is left. Hit Pick one for me and it hands back something short enough to actually finish.',
  },
  {
    n: 'Two',
    h: 'Nine deadlines on one day is one line',
    p: 'Application rounds that share a date collapse into a single entry instead of nine identical rows — with the day itself marked as the big one.',
  },
  {
    n: 'Three',
    h: 'A pick is never a debt',
    p: 'Tonight’s picks clear at midnight. Anything you did not get to rejoins the pile without a word, and no screen in Quad is allowed to mention it tomorrow.',
  },
]

/* ---------------- mini surfaces, built from the app's own row vocabulary --- */

function Mock({ kind }: { kind: Spot['mock'] }) {
  switch (kind) {
    case 'deadlines':
      return (
        <div className="rows">
          <div className="row" style={{ gridTemplateColumns: '70px minmax(0,1fr) auto' }}>
            <span className="meta strong">NOV 1</span>
            <span>Three applications close</span>
            <span className="tag tag-clay">the big one</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: '70px minmax(0,1fr) auto' }}>
            <span className="meta strong">NOV 30</span>
            <span>UC application closes</span>
            <span className="tag tag-stone">RD</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: '70px minmax(0,1fr) auto' }}>
            <span className="meta strong">OCT 15</span>
            <span className="sm-settled">Transcript sent — Michigan</span>
            <span className="tag tag-ivy">done</span>
          </div>
        </div>
      )
    case 'essay':
      return (
        <div className="sm-mock-essay">
          <p>
            I didn’t expect the robotics lab to smell like burnt toast.{' '}
            <mark>That was the first thing I learned there</mark> — that failure has a smell,
            and I would grow to love it.
          </p>
          <div className="sm-mock-note">
            <span className="ed-ava" style={{ background: 'var(--clay-550)' }}>
              M
            </span>
            <p>
              <strong>Mom</strong> — this is your opening line. Start here.
            </p>
          </div>
        </div>
      )
    case 'people':
      return (
        <div className="rows">
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--clay-550)' }}>
              M
            </span>
            <span>
              Mom <span className="rsub">parent</span>
            </span>
            <span className="tag tag-sun">comment</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--sky-700)' }}>
              C
            </span>
            <span>
              Ms. Chen <span className="rsub">counselor</span>
            </span>
            <span className="tag tag-sky">essays only</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--plum)' }}>
              G
            </span>
            <span>
              Grandpa <span className="rsub">observer</span>
            </span>
            <span className="tag tag-stone">read-only</span>
          </div>
        </div>
      )
    case 'loop':
      return (
        <div className="rows">
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--sky-700)' }}>
              C
            </span>
            <span>
              <strong>Ms. Chen</strong> answered you on the UChicago supplement
            </span>
            <span className="meta">2h</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--clay-550)' }}>
              D
            </span>
            <span>
              <strong>Dad</strong> finished “File the FAFSA”
            </span>
            <span className="meta">1d</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <span className="ed-ava" style={{ background: 'var(--plum)' }}>
              B
            </span>
            <span>
              <strong>Aunt Betty</strong> left feedback on your Common App draft
            </span>
            <span className="meta">1d</span>
          </div>
        </div>
      )
    case 'money':
      return (
        <div className="rows">
          <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <span>Vermont — net price estimate</span>
            <span className="meta strong">$24,300</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <span>Northeastern — net price estimate</span>
            <span className="meta strong">$31,900</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <span>Rotary scholarship</span>
            <span className="tag tag-ivy">won · $2,000</span>
          </div>
        </div>
      )
    case 'decision':
      return (
        <div className="rows">
          <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <span>Vermont</span>
            <span className="tag tag-ivy">accepted</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <span>Cornell</span>
            <span className="tag tag-sun">waitlisted</span>
          </div>
          <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <span>
              <strong>Committed to Vermont</strong>
            </span>
            <span className="tag tag-clay">deposit paid</span>
          </div>
        </div>
      )
  }
}

/* ---------------- the page ---------------- */

export default function StudentsMarketing() {
  const [active, setActive] = useState<Spot>(SPOTS[0])
  const [touched, setTouched] = useState(false)
  // The margin micro-demo: a suggestion the visitor accepts or passes on. The
  // button words are the app's own — "Accept" and "Pass".
  const [margin, setMargin] = useState<'idle' | 'accepted' | 'passed'>('idle')
  const sceneRef = useRef<HTMLDivElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  // `.ed-dock` is keyed on the stop so its fade replays, which remounts the
  // "Tour stops" dots inside it. When a dot is picked, put focus back on the
  // new dot before paint, so keyboard users keep their place (#20).
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const focusTab = useRef(false)
  useLayoutEffect(() => {
    if (!focusTab.current) return
    focusTab.current = false
    tabRefs.current[active.id]?.focus()
  }, [active.id])
  useReveal()

  const SPOT_LABELS = useMemo(
    () => Object.fromEntries(SPOTS.map((s) => [s.id, s.place])),
    [],
  )

  /* The masthead carries today's real date, because the app's brief does — its
     own footer reads "printed fresh at every visit". */
  const today = useMemo(
    () =>
      new Date().toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      }),
    [],
  )

  function pick(id: string, scroll = false) {
    const s = SPOTS.find((sp) => sp.id === id)
    if (!s) return
    setTouched(true)
    setActive(s)
    // Picking a place tells its story below the scene. Bring the whole tour —
    // the illustration AND that text — onto the screen together, rather than
    // scrolling the scene away to centre the words.
    if (!scroll) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    requestAnimationFrame(() => {
      const scene = sceneRef.current
      const copy = dockRef.current
      if (!scene || !copy) return
      const dockFull = (copy.closest('.ed-dock') as HTMLElement | null) ?? copy
      const nav = document.querySelector('.mk-nav')
      const navH = nav ? nav.getBoundingClientRect().height : 0
      const vh = window.innerHeight || document.documentElement.clientHeight
      const y = window.scrollY
      const pad = 12
      const sceneTop = scene.getBoundingClientRect().top + y
      const copyBottom = copy.getBoundingClientRect().bottom + y // illustration + text
      const dockBottom = dockFull.getBoundingClientRect().bottom + y // + the surface

      // Scene and its text already both on screen (below the sticky nav)? Leave it.
      if (sceneTop >= y + navH + pad && copyBottom <= y + vh - pad) return

      const avail = vh - navH - pad * 2
      const fullH = dockBottom - sceneTop
      const essH = copyBottom - sceneTop
      let target: number
      if (fullH <= avail) {
        target = sceneTop - navH - pad - (avail - fullH) / 2
      } else if (essH <= avail) {
        target = sceneTop - navH - pad - (avail - essH) / 2
      } else {
        // Too tall for a short viewport — anchor the text to the bottom edge so
        // it stays fully readable, with the illustration filling the space above.
        target = copyBottom - vh + pad
      }
      window.scrollTo({ top: Math.max(0, target), behavior: reduce ? 'auto' : 'smooth' })
    })
  }

  // Only flag a refocus when the stop really changes: re-picking the current
  // dot doesn't remount anything, and a stale flag would later pull focus off
  // a scene spot.
  function pickTab(id: string) {
    if (id !== active.id) focusTab.current = true
    pick(id)
  }

  // A gentle auto-tour until the visitor takes over. It holds still while focus
  // is anywhere in the tour: a tick would remount the keyed dock and drop a
  // keyboard or screen-reader user's focus off the dot they rest on (#20).
  useEffect(() => {
    if (touched) return
    const t = setInterval(() => {
      if (document.activeElement?.closest('.ed-tour')) return
      setActive((a) => SPOTS[(SPOTS.findIndex((s) => s.id === a.id) + 1) % SPOTS.length])
    }, 5200)
    return () => clearInterval(t)
  }, [touched])

  return (
    <div className="ed">
      {/* ---------------- masthead ---------------- */}
      <section className="ed-hero">
        <div className="ed-wrap">
          <p className="ed-masthead">
            <span>{today}</span>
            <span className="ed-masthead-r">An edition for students</span>
          </p>
          <h1 className="ed-headline display">
            The college application,
            <br />
            <em>one morning at a time.</em>
          </h1>
          <p className="ed-deck">
            One shared workspace for the list, the deadlines, the essays and the decision —
            where your parents and your counselor can genuinely help, and you still hold the
            pen. It opens with a sentence about today, not a score out of a hundred.
          </p>
          <div className="ed-cta">
            <Link to="/signup" className="btn btn-accent btn-lg">
              Start your Quad <ArrowRight />
            </Link>
            <a href="#morning" className="ed-jump">
              See what a morning looks like
            </a>
          </div>
          <p className="ed-fine">
            Free for students while Quad is in beta · about two minutes to set up · 13+
          </p>
        </div>
      </section>

      {/* ---------------- the brief itself ---------------- */}
      <section className="ed-sec reveal" id="morning">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>What you open</span>
            <span>The morning brief</span>
          </div>
          <h2 className="ed-h2 display">The dashboard is a page, not a scoreboard.</h2>
          <p className="ed-lede">
            A percentage about how behind a seventeen-year-old is isn’t information — it is
            just weather. So the first screen is a dated brief instead: a headline about
            what today actually needs, at most three things, and never a score.
          </p>

          <figure className="ed-screen">
            <div className="ed-screen-bar" aria-hidden>
              <span />
              <span />
              <span />
              <em>Jordan’s Quad</em>
            </div>
            <div className="ed-screen-body">
              <div className="dateline">
                <span>Tuesday, October 14, 2026 — busy but fair</span>
                <span className="season">Early Decision in eleven days</span>
              </div>
              <p className="brief-headline">
                Ms. Rivera read your writing. {PEOPLE_COMMENTS.waiting(MOCK_FEEDBACK.total)}
              </p>
              <p className="brief-deck">
                Answer them tonight and the draft can move. Two other things are worth a
                look; the rest can wait.
              </p>

              <div className="brief-items">
                <div className="brief-item">
                  <div className="eyebrow">1 — Your people</div>
                  <p>
                    {PEOPLE_COMMENTS.left(MOCK_FEEDBACK.name, MOCK_FEEDBACK.fromRivera)}
                    {PEOPLE_COMMENTS.others(MOCK_FEEDBACK.total - MOCK_FEEDBACK.fromRivera)}. It
                    stays your call either way — {PEOPLE_COMMENTS.notAgreeing(MOCK_FEEDBACK.total)}
                  </p>
                  <div className="act">
                    <span className="btn btn-accent ed-static">{PEOPLE_COMMENTS.action}</span>
                    <span className="ed-flatlink">Open messages</span>
                  </div>
                </div>
                <div className="brief-item">
                  <div className="eyebrow">2 — The pile</div>
                  <p>
                    Nine supplements are open before Early Decision. Three of them are 200
                    words or fewer — that’s an evening, not a season. Pick two or so for
                    tonight.
                  </p>
                  <div className="act">
                    <span className="ed-flatlink">Pick tonight’s work</span>
                  </div>
                </div>
                <div className="brief-item is-done">
                  <div className="eyebrow">3 — The list</div>
                  <p>
                    All eleven schools are sorted — three reaches, five targets and three
                    safeties. That is a shape you could defend to anyone.
                  </p>
                </div>
              </div>

              <div className="brief-index">
                <div className="rule-head">
                  <span>The rest of the desk</span>
                </div>
                <div className="brief-index-grid">
                  <span className="ix">
                    <span className="mod">Schools</span>
                    <span className="fact">11 listed · all sorted</span>
                  </span>
                  <span className="ix">
                    <span className="mod">Essays</span>
                    <span className="fact">9 open · 2 on the desk</span>
                  </span>
                  <span className="ix">
                    <span className="mod">Planner</span>
                    <span className="fact">31 of 66 requirements done</span>
                  </span>
                  <span className="ix">
                    <span className="mod">Materials</span>
                    <span className="fact">recommenders and the vault</span>
                  </span>
                  <span className="ix">
                    <span className="mod">Aid &amp; costs</span>
                    <span className="fact">costs and scholarships</span>
                  </span>
                  <span className="ix">
                    <span className="mod">People</span>
                    <span className="fact">Mom · Dad · Ms. Rivera</span>
                  </span>
                </div>
              </div>

              <p className="brief-foot">
                QUAD · JORDAN’S QUAD · PRINTED FRESH AT EVERY VISIT
              </p>
            </div>
            <figcaption>
              An illustration of a student’s first screen, set in the app’s own type. The
              wording is composed from what is actually true that morning. There is no
              model behind it. Every sentence Quad writes is a
              human-written line chosen by arithmetic.
            </figcaption>
          </figure>

          <div className="ed-lanes">
            {LANES.map((l) => (
              <div className="ed-card" key={l.k}>
                <span className="quiet">{l.k}</span>
                <h3 className="display">{l.h}</h3>
                <p>{l.p}</p>
              </div>
            ))}
          </div>
          <p className="ed-aside">
            Three lanes, one item each. It is what stops forty supplements from becoming
            forty rows on the day you can least afford to read them.
          </p>
        </div>
      </section>

      {/* ---------------- the tour ----------------
          Deliberately NOT a `.reveal`: the section is tall, it is the one thing
          on this page an e2e spec clicks, and an illustration that fades in
          under a click is a flake waiting to happen. */}
      <section className="ed-sec" id="tour">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>The whole workspace</span>
            <span>Six places</span>
          </div>
          <h2 className="ed-h2 display">Walk around it.</h2>
          <p className="ed-lede">
            Behind that one page is the rest of senior year — the list, the essays, the
            people, the money, the answers when they come. Pick a building.
          </p>

          <div className="ed-tour">
            <div className="mk-scene" ref={sceneRef}>
              <QuadScene
                active={active.id}
                onSelect={(id) => pick(id, true)}
                labels={SPOT_LABELS}
              />
              {!touched && (
                <p className="mk-scene-hint">
                  <MousePointerClick />
                  <span>
                    <span className="hint-click">Click</span>
                    <span className="hint-tap">Tap</span> a building to explore it
                  </span>
                </p>
              )}
            </div>

            <div className="ed-dock" key={active.id}>
              <div className="ed-dock-copy" ref={dockRef}>
                <p className="ed-place">
                  {active.icon} <span>{active.place}</span>
                </p>
                <h3 className="display">{active.title}</h3>
                <p className="ed-dock-blurb">{active.blurb}</p>
                <div className="ed-dots" role="tablist" aria-label="Tour stops">
                  {SPOTS.map((s) => (
                    <button
                      key={s.id}
                      ref={(el) => {
                        tabRefs.current[s.id] = el
                      }}
                      role="tab"
                      aria-selected={active.id === s.id}
                      aria-label={s.place}
                      className={active.id === s.id ? 'on' : ''}
                      onClick={() => pickTab(s.id)}
                    />
                  ))}
                </div>
              </div>
              <div className="ed-dock-mock">
                <Mock kind={active.mock} />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- quiet by design ---------------- */}
      <section className="ed-sec reveal" id="quiet">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>Quiet by design</span>
            <span>Three decisions</span>
          </div>
          <h2 className="ed-h2 display">Anxiety management is a layout decision.</h2>
          <p className="ed-lede">
            Most of what Quad does for you is something it declines to do. These three are
            the ones you will notice.
          </p>
          <div className="ed-numbered">
            {QUIET.map((q) => (
              <div className="ed-num-item" key={q.h}>
                <span className="ed-num">{q.n}</span>
                <div>
                  <h3 className="display">{q.h}</h3>
                  <p>{q.p}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------------- the margin: suggestions and the people who make them --- */}
      <section className="ed-sec reveal" id="margin">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>Human, not artificial</span>
            <span>How help arrives</span>
          </div>
          <h2 className="ed-h2 display">No AI in your essay. Just the people who know you.</h2>
          <p className="ed-lede">
            Quad is not an AI essay coach. It never writes, rewrites or polishes a word for
            you — there is no model call anywhere in the product. The only help comes from
            real people you chose, working in the margins of your draft: highlighting a
            sentence, leaving a comment, suggesting a rewrite. Your voice stays yours, and the
            keyboard stays yours.
          </p>

          <div className="sm-margin">
            <div className="sm-margin-doc" aria-live="polite">
              <p className={margin === 'accepted' ? 'is-accepted' : ''}>
                {margin === 'accepted'
                  ? 'The robotics lab is the only place I lose track of time.'
                  : 'I have always been interested in robotics since I was young.'}
              </p>
            </div>
            {margin === 'idle' ? (
              <div className="sm-margin-note">
                <span className="ed-ava" style={{ background: 'var(--sky-700)' }}>
                  C
                </span>
                <div>
                  <p className="sm-margin-who">
                    <strong>Ms. Chen</strong> suggests a rewrite
                  </p>
                  <p className="sm-margin-text">
                    “The robotics lab is the only place I lose track of time.”
                  </p>
                  <div className="sm-margin-acts">
                    <button className="btn btn-accent" onClick={() => setMargin('accepted')}>
                      Accept
                    </button>
                    <button className="btn btn-ghost" onClick={() => setMargin('passed')}>
                      Pass
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="sm-margin-done" aria-live="polite">
                <p>
                  {margin === 'accepted'
                    ? 'Accepted — the sentence is in your essay now, and it is yours.'
                    : 'Passed — the suggestion is closed, and your sentence never moved.'}
                </p>
                <button className="linkish" onClick={() => setMargin('idle')}>
                  Try it again
                </button>
              </div>
            )}
          </div>
          <p className="ed-aside">
            That is the whole model. Reviewers suggest; you decide. No one you invite starts
            above Comment, and no one gets Edit unless you grant it. The permission system
            enforces the level you set.
          </p>

          <ul className="sm-people">
            {PEOPLE.map((p) => (
              <li key={p.name} className="sm-person">
                <span className="ed-ava" style={{ background: p.tint }}>
                  {p.icon === 'chat' ? <MessagesSquare /> : p.initial}
                </span>
                {p.name}
              </li>
            ))}
            <li className="sm-person-more">…and anyone else you share your Quad with.</li>
          </ul>
        </div>
      </section>

      {/* ---------------- seats ---------------- */}
      <section className="ed-sec reveal" id="seats">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>Everyone helping</span>
            <span>Five roles</span>
          </div>
          <h2 className="ed-h2 display">Everyone gets a seat. You get the pen.</h2>
          <div className="ed-lanes">
            <div className="ed-card">
              <span className="ed-card-icon">
                <Eye />
              </span>
              <h3 className="display">Students drive</h3>
              <p>
                Your list, your essays, your decisions. Reviewers suggest; only you accept.
                Nothing is overwritten unless you’ve given someone Edit, and the workspace is
                yours to keep.
              </p>
            </div>
            <div className="ed-card">
              <span className="ed-card-icon">
                <HeartHandshake />
              </span>
              <h3 className="display">Parents see the road</h3>
              <p>
                An honest answer to “are we on track?” without asking for it. Take the
                FAFSA off the list, watch the deadlines, and — since money starts out
                family-only — talk about cost where the numbers actually live.
              </p>
            </div>
            <div className="ed-card">
              <span className="ed-card-icon">
                <Users />
              </span>
              <h3 className="display">Counselors coach</h3>
              <p>
                Margin feedback, a review queue that re-opens when your draft moves on, and
                one workspace per student. If yours is on Quad, one invite link connects
                the workspace you already have — nothing moves, nothing resets — and your
                Quad Plus is on them.
              </p>
              <Link to="/for-counselors" className="golink">
                Quad for counselors
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- privacy ---------------- */}
      <section className="ed-sec reveal" id="privacy">
        <div className="ed-wrap">
          <div className="ed-panel">
            <span className="ed-panel-icon">
              <Lock />
            </span>
            <div>
              <h2 className="ed-h2 display">Private by default. Yours, always.</h2>
              <p>
                Workspaces are isolated from one another and every read is checked in the
                database itself, not merely hidden in the interface — so a collaborator sees
                only the sections you granted, at the level you granted. Traffic is
                HTTPS-only. There are no ads, nothing is sold, and no essay of yours trains
                anything, because there is nothing here to train. If a counselor or a parent
                ever leaves your Quad, every draft, comment and plan stays exactly where it
                is. The workspace was always yours.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- FAQ ---------------- */}
      <section className="ed-sec reveal" id="student-faq">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>Fair questions</span>
          </div>
          <h2 className="ed-h2 display">Ask the awkward ones.</h2>
          <div className="ed-faq">
            <div className="ed-faq-item">
              <h3>Is it really free?</h3>
              <p>
                Free for students right now, and free for everyone while Quad is in beta. If
                a counselor adds you to their plan, your Quad Plus is on them — never on you
                or your family.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Who can see my stuff?</h3>
              <p>
                Exactly who you say, and no more. Access is per person and per section at
                four levels — none, view, comment, edit. Money is family-only unless you
                change it, and read-only genuinely means read-only.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Can my parents change my essay?</h3>
              <p>
                Not unless you let them. No one you invite starts above Comment on essays.
                They can suggest, but nothing touches your draft until you press Accept. Only
                you can give the people you invite Edit. Anyone with Edit can also share an
                edit link, so give it with care. The permission system enforces the level you
                set.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Do I need a counselor or my parents on it?</h3>
              <p>
                No — the workspace works perfectly well with just you in it. Invite people
                when you are ready, one link each, with exactly the access you choose.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>What does the AI do here?</h3>
              <p>
                Nothing, anywhere. Quad makes no model calls at all — not to write, not to
                score you, not to suggest a sentence. Every line the app itself writes is a
                human-written template chosen by arithmetic.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>How old do I have to be?</h3>
              <p>
                Thirteen or older. You confirm it at signup, and Quad keeps a record of the
                confirmation.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>What if my counselor leaves?</h3>
              <p>
                If your counselor leaves, everything stays. The workspace is yours, with every
                version, comment and plan, whoever comes or goes. If you delete your own account,
                your workspace and everything in it are deleted too. Download a copy of your data
                from Settings first if you want one.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Where does the school data come from?</h3>
              <p>
                A catalogue of more than 1,900 U.S. colleges, drawn from IPEDS, the College
                Scorecard and each school’s own Common Data Set. Acceptance rates and score
                ranges appear where a school publishes them, and are left blank where it
                does not. Informational, never a promise.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- closer ---------------- */}
      <section className="ed-final reveal">
        <div className="ed-wrap">
          <p className="ed-masthead">
            <span>Tomorrow morning</span>
          </p>
          <h2 className="ed-headline display">
            Meet you on the <em>quad.</em>
          </h2>
          <p className="ed-deck">
            Setting up takes about two minutes: a name, a first school, and whoever you want
            in the room with you.
          </p>
          <div className="ed-cta">
            <Link to="/signup" className="btn btn-accent btn-lg">
              Start your Quad <ArrowRight />
            </Link>
            <Link to="/login" className="ed-jump">
              I already have one
            </Link>
          </div>
        </div>
      </section>
    </div>
  )
}
