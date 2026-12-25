/**
 * The Morning Brief — a computed sentence instead of a percentage.
 *
 * This is a pure function of state. Given what the dashboard already fetches,
 * it returns a headline, a deck, and AT MOST THREE ITEMS — one per lane:
 *
 *   People  someone is waiting on you, or you on them
 *   Work    the one thing you can actually do today
 *   Shape   the structural thing (list balance, an unsorted school)
 *
 * The lanes are the structural guarantee against overwhelm. A forty-supplement
 * pile can only ever occupy ONE of three slots, no matter how large it gets —
 * so the page cannot flood the way a ranked to-do list would.
 *
 * Deliberately modelled on `riskFor()` in ./caseload.ts: collect reasons,
 * escalate a level, return something a human can read. It is that function's
 * sibling, not a new invention.
 *
 * NOTHING HERE CALLS A MODEL. Every sentence is a template in ./brief-copy.ts
 * selected by arithmetic. See that file for the voice rules.
 */
import {
  andList, cap, conditions, COUNSELOR_DECK, COUNSELOR_HEADLINE, COUNSELOR_QUIET, COUNSELOR_ROSTER, namesAndOthers, decayed, FLOURISH, flourishAllowed, pick, plural,
  ALL_CLEAR, LATE_ACTION, NEXT_ALL_DONE, NEXT_COMMITTED, NEXT_UNDATED, OPEN_DESK, OPEN_DESK_NO_LIST, PEOPLE_CLEAR, PEOPLE_COMMENTS, PEOPLE_SOLO, PEOPLE_UNREAD,
  spell, todayKey, TURNS, NEAR_WAVE_DAYS, WRITING_NEAR_WAVE, LIST_SHAPE, LIST_UNSORTED, OPEN_WRITING_HEADLINE,
} from './brief-copy'
import { essayFeedbackPath, ESSAYS_PATH } from './essay-links'
/* ./caseload-signals, NOT ./caseload — the latter imports the supabase client,
   which cannot load in the node process that runs tests/brief.spec.ts. The
   split exists so the counselor's brief and the counselor's roster can share
   ONE definition of "behind"; see A3 in that file's header. */
import { DEADLINE_SOON_DAYS, QUIET_DAYS, deadlineSoon, hasPendingOutcome, overdueCount, pendingOutcomeReason, queueItemPath, studentChatPath, studentLastSeenAt, triageFor, type CaseloadRow, type ReviewQueueRow } from './caseload-signals'
import { CHAT_COPY } from './chat-copy'
import { PENDING_OUTCOME_COPY } from '../app/decisions-copy'
import type { Enrollment } from './enrollment'
import type { Essay, ListSchool } from './types'
import { ucCampusFor } from './uc-facts'
import { balanceConcern } from './list-balance'
import type { DatedItem } from './deadlines'
import { PLANNER_LINKS } from './deadlines-shape'

/** #29: the longest task or deadline title that may appear in a headline.
    Longer titles stay in their item; the h1 must lead to the action, not bury it. */
export const HEADLINE_TITLE_MAX = 40
/** #29: the longest person name that may appear whole in a headline. Longer
    names shorten to the first name (firstNameOf), as the items already do. */
export const HEADLINE_NAME_MAX = 24

const headlineName = (name: string): string =>
  name.length <= HEADLINE_NAME_MAX ? name : firstNameOf(name)

/* ------------------------------------------------------------------ *
 * Shapes
 * ------------------------------------------------------------------ */

/** A run of prose that may contain in-line links. */
export type Segment = string | { text: string; to: string }

export interface BriefAction {
  label: string
  /** Route to navigate to. */
  to?: string
  /** Or a named action the page handles itself (e.g. 'markdone'). */
  act?: string
  /** The one high-energy CTA on the page. At most one item may set this. */
  spotlight?: boolean
}

export interface BriefItem {
  lane: 'people' | 'work' | 'shape'
  eyebrow: string
  body: Segment[]
  action?: BriefAction
  alt?: BriefAction
  /** Settled today — rendered quietly rather than hidden, so the page shows
      what you already did instead of pretending it never mattered. */
  done?: boolean
}

export interface Brief {
  dateline: string
  conditions: string
  season: string
  headline: string
  deck: string
  items: BriefItem[]
}

/* #130: every input a sentence asserts is required; null means "not saved
   for this workspace", never "the caller left it out". One row per sentence,
   with where each fact is loaded: docs/quad/today-sentences.md. */
export interface BriefInput {
  firstName: string
  schools: ListSchool[]
  essays: Essay[]
  dated: DatedItem[]
  /** Open comments on the student's essays, written by somebody else. */
  incomingComments: Array<{ essayId: string; author: string; body: string; at: string }>
  /** Review requests this student sent that are still pending. */
  outgoingAsks: Array<{ essayId: string; of: string; days: number }>
  /** Review requests waiting on THIS user (adults; students rarely have any). */
  incomingAsks: number
  /** Members of this workspace other than this user. 0 means the student is
      alone in it, which lane 1 must not report as done. */
  othersInWorkspace: number
  userId: string
  /** The caller's "today", the same one its own week and ask-age lines use. */
  now: Date
  /** Last date a flourish was shown, so it never fires twice running. */
  lastFlourishOn: string | null
  /** The workspace's class year; picks which cycle the season line names.
      null only when no class year is saved (#97). */
  gradYear: number | null
  /** True when any decision in the workspace is committed (#165). Once the
      student has committed, no school needs sorting. false when the caller
      can't see decisions: no commitment is assumed. */
  committed: boolean
  /** Unread messages to this user in this workspace: the Messages badge
      count (useChatUnreadCount, #186). null until it has loaded, so no
      sentence may claim nobody is waiting until it has. */
  unreadMessages: number | null
  /** The committed school and its open enrollment to-dos (#197, never 0 open);
      null when there is none to say, or the caller can't see both Decisions
      and Planning. */
  enrollment: Enrollment | null
}

/* ------------------------------------------------------------------ *
 * Waves — deadlines belong to schools, not to work.
 *
 * A student has ~10 real dates (list_schools.round_date), clustered on Nov 1
 * and Jan 1. Grouping them into named waves lets the brief speak about forty
 * supplements in one sentence instead of listing them.
 * ------------------------------------------------------------------ */

export interface Wave {
  key: string
  label: string
  date: string
  schools: ListSchool[]
  daysAway: number
}

const dayMs = 86_400_000
export const daysBetween = (from: Date, iso: string): number =>
  Math.round((new Date(`${iso}T12:00:00`).getTime() - new Date(
    `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}T12:00:00`,
  ).getTime()) / dayMs)

export function waves(schools: ListSchool[], now: Date): Wave[] {
  const byDate = new Map<string, ListSchool[]>()
  for (const s of schools) {
    if (!s.round_date) continue
    const list = byDate.get(s.round_date) ?? []
    list.push(s)
    byDate.set(s.round_date, list)
  }
  return [...byDate.entries()]
    .map(([date, list]) => ({
      key: date,
      label: new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' }),
      date,
      schools: list,
      daysAway: daysBetween(now, date),
    }))
    .filter((w) => w.daysAway >= 0)
    .sort((a, b) => a.daysAway - b.daysAway)
}

/* ------------------------------------------------------------------ *
 * The pile — Emilio's design.
 *
 * Name the pile out loud, suggest a batch sized by the time left, and hand the
 * choice back. A pick is NEVER a debt: `onDeckToday` ignores anything stamped
 * before today, and nothing anywhere reports unfinished picks.
 * ------------------------------------------------------------------ */

export const isOpenSupplement = (e: Essay): boolean =>
  e.kind === 'supplement' && e.status !== 'final' && !e.activity_entry_id

/**
 * Any unfinished piece of APPLICATION writing — the personal statement and the
 * scholarship essay included, not just supplements.
 *
 * `isOpenSupplement()` is the pile's own predicate and stays exactly as it is:
 * the batching arithmetic, the shuffle, and "pick two for tonight" are all
 * about a pile of short school-specific pieces. But every *count* of live
 * writing keyed on it too, and a personal statement is not a supplement — so a
 * 286-word draft with a review request pending produced "Nothing is dated and
 * nothing is late" and an essays row reading "nothing open".
 *
 * That is worst precisely now: supplement prompts publish with the 1 August
 * Common App rollover, so through the summer the personal statement is the only
 * application writing that exists. Activity/honor drafts stay excluded — they
 * are the essay surface reused for a 150-character field, not application
 * essays (the same reason caseload_summary() excludes them).
 */
export const isOpenWriting = (e: Essay): boolean =>
  e.status !== 'final' && !e.activity_entry_id

export function onDeckToday(essays: Essay[], now = new Date()): Essay[] {
  const today = todayKey(now)
  return essays.filter((e) => e.on_deck_at && todayKey(new Date(e.on_deck_at)) === today)
}

/**
 * How many to suggest tonight. Honest arithmetic on known quantities — open
 * pieces over days remaining — clamped to something a person can actually do
 * after school. Never presented as a quota.
 */
export function suggestedBatch(openCount: number, daysToWave: number | null): number {
  if (openCount === 0) return 0
  const perDay = daysToWave && daysToWave > 0 ? openCount / daysToWave : openCount
  return Math.max(1, Math.min(3, Math.ceil(perDay)))
}

/**
 * "Pick one for me" — constrained shuffle.
 *
 * Uniform random can hand a student a 650-word essay for an undecided school
 * on a twenty-minute night, which is the opposite of helpful. Weight toward
 * the nearest wave and shorter unstarted pieces so the answer is always
 * plausibly doable tonight.
 */
export function shufflePick(
  essays: Essay[],
  schools: ListSchool[],
  now = new Date(),
  rand: () => number = Math.random,
): Essay | null {
  const deck = new Set(onDeckToday(essays, now).map((e) => e.id))
  const pool = essays.filter((e) => isOpenSupplement(e) && !deck.has(e.id))
  if (pool.length === 0) return null

  const wave = waves(schools, now)[0]
  const inWave = new Set(wave ? wave.schools.map((s) => s.id) : [])

  const weighted = pool.map((e) => {
    const near = e.list_school_id && inWave.has(e.list_school_id) ? 3 : 1
    const limit = e.word_limit ?? 500
    const short = limit <= 200 ? 2.5 : limit <= 300 ? 1.4 : 1
    return { essay: e, weight: near * short }
  })
  let r = rand() * weighted.reduce((n, w) => n + w.weight, 0)
  for (const w of weighted) {
    r -= w.weight
    if (r <= 0) return w.essay
  }
  return weighted[weighted.length - 1].essay
}

/* ------------------------------------------------------------------ *
 * The composer
 * ------------------------------------------------------------------ */

/** Last sentence for the lone open piece of writing (#166). Never "no hurry"
    while the next wave is NEAR_WAVE_DAYS away or fewer. */
function loneWritingTail(wave: Wave | undefined, seedBase: string): string {
  if (wave && wave.daysAway === 0) return WRITING_NEAR_WAVE.dueToday
  if (wave && wave.daysAway <= NEAR_WAVE_DAYS) return WRITING_NEAR_WAVE.near(wave.label)
  return `${cap(pick(TURNS.noHurry, `${seedBase}:writing`))}.`
}

export function composeBrief(input: BriefInput): Brief {
  const now = input.now
  const today = todayKey(now)
  const seedBase = `${input.userId}:${today}`

  const dated = input.dated.filter((d) => !d.done)
  const overdue = dated.filter((d) => daysBetween(now, d.date) < 0)
  const nextUp = dated
    .filter((d) => daysBetween(now, d.date) >= 0)
    .sort((a, b) => a.date.localeCompare(b.date))[0]

  const openSupps = input.essays.filter(isOpenSupplement)
  // Everything still in flight, personal statement included. The pile copy
  // below still speaks about supplements when that is all there is.
  const openWriting = input.essays.filter(isOpenWriting)
  const onDesk = onDeckToday(input.essays, now)
  const ws = waves(input.schools, now)
  const wave = ws[0]
  const batch = suggestedBatch(openWriting.length, wave?.daysAway ?? null)
  const committed = input.committed
  const enrollment = input.enrollment
  const unsorted = input.schools.filter((s) => needsSorting(s, committed))
  // "Sorted" is only true when every school has a category; a list with nothing
  // left to sort can still be uncategorised (#165), and must not be called sorted.
  const allSorted = input.schools.every((s) => !!s.category)

  const items: BriefItem[] = []
  let spotlightUsed = false
  const spotlight = (): boolean => {
    if (spotlightUsed) return false
    spotlightUsed = true
    return true
  }

  /* ---------------- lane 1: People ---------------- */
  const comments = input.incomingComments
  const byPerson = new Map<string, number>()
  comments.forEach((c) => byPerson.set(c.author, (byPerson.get(c.author) ?? 0) + 1))
  const topPerson = [...byPerson.entries()].sort((a, b) => b[1] - a[1])[0]
  const staleAsk = input.outgoingAsks.filter((a) => a.days >= 5).sort((a, b) => b.days - a.days)[0]
  // #186: 0 is the only count that lets a line say nobody is waiting.
  const unread = input.unreadMessages
  const unreadKnown0 = unread === 0

  if (comments.length > 0 && topPerson) {
    const [name, n] = topPerson
    const others = comments.length - n
    items.push({
      lane: 'people',
      eyebrow: 'Your people',
      body: [
        PEOPLE_COMMENTS.left(name, n),
        PEOPLE_COMMENTS.others(others),
        `. ${cap(pick(TURNS.yourCall, `${seedBase}:people`))} — ${PEOPLE_COMMENTS.notAgreeing(comments.length)}`,
      ],
      // #136: never promise more than the destination shows. Feedback on one
      // essay opens its Feedback rail; feedback across essays opens the Essays
      // list, where each row shows its own count.
      action: {
        label: PEOPLE_COMMENTS.action,
        to: new Set(comments.map((c) => c.essayId)).size === 1 ? essayFeedbackPath(comments[0].essayId) : ESSAYS_PATH,
        spotlight: spotlight(),
      },
    })
  } else if (input.incomingAsks > 0) {
    items.push({
      lane: 'people',
      eyebrow: 'Your people',
      body: [`${plural(input.incomingAsks, 'person')} asked you to read something.`],
      action: { label: 'Open the queue', to: '/app/essays', spotlight: spotlight() },
    })
  } else if (unread !== null && unread > 0) {
    items.push({
      lane: 'people',
      eyebrow: 'Your people',
      body: [PEOPLE_UNREAD.body(unread)],
      // No spotlight: the headline still leads with late work or writing.
      action: { label: PEOPLE_UNREAD.action, to: PEOPLE_UNREAD.to },
    })
  } else if (staleAsk) {
    items.push({
      lane: 'people',
      eyebrow: 'Your people',
      body: [
        `You asked ${staleAsk.of} for a read ${spell(staleAsk.days)} days ago and haven't heard back. `,
        'A nudge is a normal thing to send.',
      ],
      action: { label: 'Send a message', to: '/app/chat' },
    })
  } else if (input.othersInWorkspace === 0) {
    // Alone in the workspace: nobody can be waiting, so this is not "done".
    // It is the place to bring someone in (#30).
    items.push({
      lane: 'people',
      eyebrow: 'Your people',
      body: [PEOPLE_SOLO.body],
      action: { label: PEOPLE_SOLO.action, to: PEOPLE_SOLO.to },
    })
  } else if (unread === null) {
    // The count hasn't landed: lane 1 can't be called done yet (#186).
    items.push({
      lane: 'people',
      eyebrow: 'Your people',
      body: [PEOPLE_UNREAD.pendingBody],
      action: { label: PEOPLE_UNREAD.action, to: PEOPLE_UNREAD.to },
    })
  } else {
    items.push({
      lane: 'people',
      eyebrow: 'Your people',
      done: true,
      body: [PEOPLE_CLEAR.body],
      action: { label: PEOPLE_CLEAR.action, to: PEOPLE_CLEAR.to },
    })
  }

  /* ---------------- lane 2: Work ---------------- */
  if (overdue.length > 0) {
    const o = overdue[0]
    const late = Math.abs(daysBetween(now, o.date))
    items.push({
      lane: 'work',
      eyebrow: 'One late thing',
      body: [
        `${o.title} was due ${late === 1 ? 'yesterday' : `${spell(late)} days ago`}`,
        o.schoolName ? ` on ` : '',
        o.schoolName ? { text: `${o.schoolName}'s checklist`, to: o.link } : '',
        `. ${cap(pick(TURNS.shortJob, `${seedBase}:late`))}, and tonight is a fine night for it.`,
      ],
      action: {
        label: o.kind === 'task' && !o.schoolName ? LATE_ACTION.todos : LATE_ACTION.checklist,
        to: o.link,
        spotlight: spotlight(),
      },
    })
  } else if (onDesk.length > 0) {
    items.push({
      lane: 'work',
      eyebrow: 'On the desk',
      body: [
        `You put ${plural(onDesk.length, 'piece')} on tonight's desk`,
        onDesk[0].word_limit ? ` — ${onDesk[0].title} is ${onDesk[0].word_limit} words` : '',
        '. Pick up whichever one you have the appetite for.',
      ],
      action: { label: 'Start writing', to: `/app/essays/${onDesk[0].id}`, spotlight: spotlight() },
      alt: { label: 'See the pile', to: '/app/essays' },
    })
  } else if (openWriting.length > 0) {
    const shorties = openSupps.filter((e) => (e.word_limit ?? 500) <= 200).length
    // A personal statement is not a supplement, and it is the whole of the
    // application writing that exists before 1 August. Name it rather than
    // letting the pile copy speak for a pile that isn't there.
    const others = openWriting.filter((e) => !isOpenSupplement(e))
    const headliner = others.find((e) => e.kind === 'personal') ?? others[0] ?? null

    if (!headliner) {
      items.push({
        lane: 'work',
        eyebrow: 'The pile',
        body: [
          `${cap(plural(openSupps.length, 'supplement'))} ${openSupps.length === 1 ? 'is' : 'are'} open`,
          wave ? ` before ${wave.label}` : '',
          '. ',
          shorties > 0
            ? `${cap(plural(shorties, 'of them is', 'of them are'))} 200 words or fewer — ${pick(TURNS.eveningJob, `${seedBase}:pile`)}. `
            : '',
          `Pick ${batch === 1 ? 'one' : `${spell(batch)} or so`} for tonight.`,
        ],
        action: { label: 'Pick tonight’s work', to: '/app/essays', spotlight: spotlight() },
      })
    } else {
      const words = wordCount(headliner.content)
      items.push({
        lane: 'work',
        eyebrow: headliner.kind === 'personal' ? 'The personal statement' : 'Open writing',
        body: [
          { text: headliner.title, to: `/app/essays/${headliner.id}` },
          words > 0
            ? ` is at ${words} word${words === 1 ? '' : 's'}${headliner.word_limit ? ` of ${headliner.word_limit}` : ''}`
            : ' is open and still blank',
          '. ',
          openSupps.length > 0
            ? `${cap(plural(openSupps.length, 'supplement'))} ${openSupps.length === 1 ? 'sits' : 'sit'} behind it${wave ? `, before ${wave.label}` : ''}. `
            : '',
          shorties > 0
            ? `${cap(plural(shorties, 'of those is', 'of those are'))} 200 words or fewer — ${pick(TURNS.eveningJob, `${seedBase}:pile`)}. `
            : '',
          openWriting.length > 1
            ? `Pick ${batch === 1 ? 'one' : `${spell(batch)} or so`} for tonight.`
            : loneWritingTail(wave, seedBase),
        ],
        action: { label: 'Open the draft', to: `/app/essays/${headliner.id}`, spotlight: spotlight() },
        alt: openSupps.length > 0 ? { label: 'See the pile', to: '/app/essays' } : undefined,
      })
    }
  } else if (enrollment) {
    // #197: the commitment first (the link acts on it), then the next date in
    // the same card for every round: committed is not finished applying. Not
    // done, so the all-clear can't sit above open to-dos.
    items.push({
      lane: 'work',
      eyebrow: 'Next up',
      body: [
        `${NEXT_COMMITTED.committed(committedSchoolName(enrollment.school), enrollment.open)} `,
        nextUp ? NEXT_COMMITTED.nextDate(nextUp.title, relDay(daysBetween(now, nextUp.date)))
          : input.dated.length === 0 ? NEXT_COMMITTED.undated
          : NEXT_COMMITTED.noneAhead,
      ],
      action: { label: NEXT_COMMITTED.action, to: PLANNER_LINKS.todos },
    })
  } else if (nextUp) {
    items.push({
      lane: 'work',
      eyebrow: 'Next up',
      done: true,
      body: [
        `Nothing is late. The next thing is ${nextUp.title}`,
        `, ${relDay(daysBetween(now, nextUp.date))}.`,
      ],
      action: { label: 'Open the planner', to: '/app/planner' },
    })
  } else if (input.dated.length === 0) {
    // Never dated anything — judged on input.dated, BEFORE the done filter, so
    // a student whose dates are all finished does not land here (#39). Not
    // done: the first date is a school deadline, set on the school's page.
    const undated = [...input.schools]
      .sort((a, b) => a.position - b.position)
      .find((s) => !s.round_date)
    items.push({
      lane: 'work',
      eyebrow: 'Next up',
      body: [input.schools.length === 0 ? NEXT_UNDATED.bodyNoSchools : NEXT_UNDATED.bodySchools],
      action: undated
        ? { label: NEXT_UNDATED.setAction, to: `/app/schools/${undated.id}` }
        : { label: NEXT_UNDATED.listAction, to: NEXT_UNDATED.listTo },
    })
  } else {
    // Everything with a date is finished. That really is done.
    items.push({
      lane: 'work',
      eyebrow: 'Next up',
      done: true,
      body: [NEXT_ALL_DONE.body],
    })
  }

  /* ---------------- lane 3: Shape ---------------- */
  const balance = listBalance(input.schools)
  if (input.schools.length === 0) {
    items.push({
      lane: 'shape',
      eyebrow: 'The list',
      body: ['There are no schools on the list yet — everything else hangs off this one.'],
      action: { label: 'Add the first school', to: '/app/schools', spotlight: spotlight() },
    })
  } else if (unsorted.length > 0) {
    const names = unsorted.slice(0, 2).map((s) => shortName(s.name))
    items.push({
      lane: 'shape',
      eyebrow: 'The list',
      body: [
        `${namesAndOthers(names, unsorted.length)} `,
        LIST_UNSORTED.body(unsorted.length),
      ],
      action: { label: 'Sort the list', to: '/app/schools' },
    })
  } else if (allSorted) {
    items.push({
      lane: 'shape',
      eyebrow: 'The list',
      done: true,
      body: [
        `All ${spell(input.schools.length)} schools are sorted — `,
        `${andList([
          plural(balance.reach, 'reach', 'reaches'),
          plural(balance.target, 'target'),
          plural(balance.safety, 'safety', 'safeties'),
        ])}. `,
        listShapeLine(input.schools),
      ],
      action: { label: 'Look at the list', to: '/app/schools' },
    })
  }

  /* ---------------- headline + deck ---------------- */
  const liveItems = items.filter((i) => !i.done).length
  // An unread count not yet loaded counts as someone waiting (#186).
  const peopleWaiting = comments.length + input.incomingAsks + (unread ?? 1)
  let headline: string
  let deck: string

  if (comments.length > 0 && topPerson) {
    const total = comments.length
    headline = `${headlineName(topPerson[0])} read your writing. ${PEOPLE_COMMENTS.waiting(total)}`
    deck = PEOPLE_COMMENTS.deck(total, liveItems - 1)
  } else if (overdue.length > 0) {
    const o = overdue[0]
    headline = overdue.length > 1
      ? `${cap(spell(overdue.length))} late things stand between you and a finished file.`
      : o.title.length <= HEADLINE_TITLE_MAX
        ? `${o.title} is the only thing standing between you and a finished file.`
        : 'One late thing to finish.'
    deck = !unreadKnown0 ? PEOPLE_UNREAD.lateDeck(unread, openSupps.length) : `Nobody is waiting on a reply${openSupps.length ? `, and ${plural(openSupps.length, 'supplement')} ${openSupps.length === 1 ? 'sits' : 'sit'} open behind it` : ''}.`
  } else if (onDesk.length > 0 || openWriting.length > 0) {
    const n = onDesk.length || openWriting.length
    headline = onDesk.length > 0
      ? `You left ${plural(onDesk.length, 'thing')} on the desk for tonight.`
      : openSupps.length === openWriting.length
        ? OPEN_WRITING_HEADLINE.supplements(openSupps.length, wave)
        : OPEN_WRITING_HEADLINE.writing(openWriting.length, wave)
    deck = !unreadKnown0 ? PEOPLE_UNREAD.writingDeck(unread) : `Nothing is late and nobody is waiting. ${n > 0 ? 'Tonight is a writing night, if you want it to be.' : ''}`
  } else if (input.schools.length === 0) {
    /* THE ALL-CLEAR MUST NOT FIRE ON AN EMPTY WORKSPACE.
       The `else` below is reached both when everything is genuinely settled and
       when nothing exists to settle — so a thirty-second-old account was told
       the all-clear deck (ALL_CLEAR.deck: "…nothing is late, and the list is sorted") three
       lines above an item reading "There are no schools on the list yet", and
       could earn a flourish for it. A first day is its own state. */
    headline = `Day one, ${input.firstName}. Nothing is late because nothing is on the list yet.`
    deck = 'Add one school and the rest of Quad has something to hang off — its deadlines, its essays, its checklist. One is enough to start.'
  } else if (unsorted.length > 0) {
    headline = !unreadKnown0 ? PEOPLE_UNREAD.unsortedHeadline(unread) : 'Nothing is late, and nobody is waiting on you.'
    deck = LIST_UNSORTED.deck(unsorted.length)
  } else if (liveItems === 0) {
    /* THE ALL-CLEAR ONLY OVER AN EMPTY DESK (#49). Reaching this point means
       nothing is late, no writing is open and the list is sorted — but a lane
       can still be open (an ask, a solo workspace, nothing dated yet). */
    headline = ALL_CLEAR.headline(input.firstName)
    deck = allSorted ? ALL_CLEAR.deck : ALL_CLEAR.deckNoList
    // The one place a flourish may fire — a rare state, behind the tone gate.
    if (flourishAllowed({ overdue: overdue.length, peopleWaiting, lastFlourishOn: input.lastFlourishOn, today })) {
      headline = `${headline} ${pick(FLOURISH.allClear, `${seedBase}:flourish`)}`
    }
  } else {
    // Someone waiting outranks a first date; a first date outranks a nudge
    // or an invite, which are the student's own call.
    const workOpen = items.some((i) => i.lane === 'work' && !i.done)
    // #165: every OPEN_DESK line says the list is sorted; only true when it is.
    const desk = allSorted ? OPEN_DESK : OPEN_DESK_NO_LIST
    // #197: with the commitment card up, no line may count or name a single
    // loose end, so it answers for every state but someone waiting.
    const open = input.incomingAsks > 0 ? desk.asks
      : unread !== null && unread > 0
        ? (enrollment ? { headline: desk.unread.headline, deck: NEXT_COMMITTED.unreadDeck(enrollment.open) } : desk.unread)
      : enrollment ? { headline: NEXT_COMMITTED.headline(enrollment.open), deck: NEXT_COMMITTED.deck(enrollment.open, !!nextUp) }
      : workOpen && input.dated.length === 0 ? desk.undated
      : staleAsk ? desk.nudge
      : input.othersInWorkspace === 0 ? desk.solo
      : unread === null ? desk.pending
      : desk.other
    headline = open.headline
    deck = open.deck
  }

  const fresh = input.schools.length === 0 && input.essays.length === 0 && dated.length === 0

  return {
    dateline: now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    conditions: conditions({ liveItems, overdue: overdue.length, seed: `${seedBase}:cond`, fresh }),
    // A student with no dated rounds used to be told "No dated rounds yet",
    // which is a fact about the database rather than about the year. The
    // season slot is the one place the brief already reserves for calendar
    // context, so it names the year's shape instead.
    season: wave
      ? `${wave.label} in ${plural(wave.daysAway, 'day')}`
      : seasonMarker(now, input.gradYear),
    headline,
    deck,
    items,
  }
}

/* ------------------------------------------------------------------ *
 * Small helpers
 * ------------------------------------------------------------------ */

function relDay(days: number): string {
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days < 0) return `${spell(Math.abs(days))} days ago`
  if (days <= 21) return `in ${plural(days, 'day')}`
  return `in ${plural(Math.round(days / 7), 'week')}`
}

const wordCount = (text: string): number => {
  const t = text.trim()
  return t ? t.split(/\s+/).length : 0
}

/* ------------------------------------------------------------------ *
 * The shape of the year.
 *
 * A student with no `round_date` on any school saw "No dated rounds yet" — a
 * statement about Quad's tables, not about August. These are the application
 * calendar's fixed landmarks, and they are CONTEXT, NEVER A DUE DATE: nothing
 * derives from them, nothing is written from them, and the wording says "most"
 * because that is what is true. They stay a hand-written constant for the same
 * reason every other sentence in this file does.
 *
 * NOT included: the FAFSA opening. Its statutory date is 1 October and the last
 * two cycles both slipped by weeks, so Quad would be asserting something it
 * cannot stand behind. See the audit follow-ups.
 * ------------------------------------------------------------------ */

export const SEASON_MARKERS: ReadonlyArray<{ month: number; day: number; label: string }> = [
  { month: 8, day: 1, label: 'Common App opens' },
  { month: 11, day: 1, label: 'Most early deadlines' },
  { month: 1, day: 1, label: 'Most regular deadlines' },
]

/** With a class year G, only G's own cycle counts (Aug 1 and Nov 1 of G-1,
    Jan 1 of G), and only within a year: a junior is never counted down to the
    seniors' deadlines, and a finished cycle shows nothing (#97). */
export function seasonMarker(now: Date, gradYear: number | null): string {
  const y = now.getFullYear()
  const next = SEASON_MARKERS
    .flatMap((m) =>
      (gradYear ? [m.month === 1 ? gradYear : gradYear - 1] : [y, y + 1]).map((year) => ({
        label: m.label,
        days: daysBetween(
          now,
          `${year}-${String(m.month).padStart(2, '0')}-${String(m.day).padStart(2, '0')}`,
        ),
      })),
    )
    .filter((c) => c.days >= 0 && (!gradYear || c.days <= 365))
    .sort((a, b) => a.days - b.days)[0]
  return next ? `${next.label} ${relDay(next.days)}` : ''
}

/** #197: the longest committed school name the Next up card shows. */
export const COMMITTED_NAME_MAX = 40

/** The whole name when it fits: shortName turns "Boston College" into "Boston",
    and this is the one school that must not be ambiguous. Otherwise the short
    name, cut after the last whole word that fits. */
export function committedSchoolName(name: string): string {
  if (name.length <= COMMITTED_NAME_MAX) return name
  const short = shortName(name)
  if (short.length <= COMMITTED_NAME_MAX) return short
  const room = COMMITTED_NAME_MAX - 1 // the ellipsis takes one
  let cut = ''
  let taken = ''
  for (const word of short.split(/\s+/)) {
    taken = taken ? `${taken} ${word}` : word
    const bare = taken.replace(/[\s\p{P}]+$/u, '')
    if (bare.length > room) break
    cut = bare
  }
  return `${cut || short.slice(0, room)}…`
}

/** "University of Vermont" → "Vermont"; keeps prose from reading like a form.
    A UC campus gets the label the UC chips use ("UC San Diego", "UCLA"),
    never "California San Diego". */
export function shortName(name: string): string {
  const uc = ucCampusFor({ name })
  if (uc) return uc.short
  return name
    .replace(/^The\s+/i, '')
    .replace(/\s+(University|College|Institute of Technology|State University)$/i, '')
    .replace(/^University of\s+/i, '')
    .trim() || name
}

/**
 * Does this school still need a reach/target/safety category (#165)? Sorting only
 * helps while the student is choosing where to apply: once a school is submitted
 * or decided, or anything in the workspace is committed, it doesn't. Today's shape
 * lane, its deck and its desk fact all use this, so they can't disagree.
 */
export function needsSorting(s: Pick<ListSchool, 'category' | 'app_status'>, committed: boolean): boolean {
  return !s.category && (s.app_status === 'considering' || s.app_status === 'applying') && !committed
}

/**
 * `unsorted` counts every school with no category (the Schools page's own count,
 * where sorting happens). `toSort` counts only the ones Today should nudge about.
 */
export function listBalance(schools: ListSchool[], committed = false): {
  reach: number; target: number; safety: number; unsorted: number; toSort: number
} {
  const c = { reach: 0, target: 0, safety: 0 }
  let unsorted = 0
  let toSort = 0
  for (const s of schools) {
    if (s.category === 'reach') c.reach++
    else if (s.category === 'target') c.target++
    else if (s.category === 'safety') c.safety++
    else unsorted++
    if (needsSorting(s, committed)) toSort++
  }
  return { ...c, unsorted, toSort }
}

/** The closing sentence of "The list" card for a fully sorted list (#174). It comes
    from balanceConcern, the rule Schools' advice uses, so Today never praises a
    list Schools flags. A sorted list can't raise 'unsorted'. */
function listShapeLine(schools: ListSchool[]): string {
  const concern = balanceConcern(schools)
  if (concern === 'noSafety') return LIST_SHAPE.noSafety
  if (concern === 'reachHeavy') return LIST_SHAPE.reachHeavy
  return LIST_SHAPE.defend
}

/** Today's desk "The list" fact: "N listed", plus "· N unsorted" while something
    needs sorting, or "· all sorted" only when every school has a category (#165). */
export function listDeskFact(schools: ListSchool[], committed: boolean): string | null {
  if (!schools.length) return null
  const b = listBalance(schools, committed)
  const tail = b.toSort ? ` · ${b.toSort} unsorted` : b.unsorted === 0 ? ' · all sorted' : ''
  return `${schools.length} listed${tail}`
}

export { decayed }

/* ------------------------------------------------------------------ *
 * The counselor's edition.
 *
 * Same bones as the student's — dateline, one headline, three items, ruled
 * sections — but the body is a working ledger. The register shift lives in the
 * prose and in the density below the fold, not in new chrome.
 *
 * The old caseload dashboard showed the same five at-risk students twice
 * (roster + "Needs attention") and never once said which to open first. This
 * one picks, and the roster underneath is ranked by the same logic so the
 * answer has receipts.
 * ------------------------------------------------------------------ */

/* Was a hand-written structural subset carrying `reqs_overdue` as its only
   lateness signal. That is exactly how this brief came to say "Nobody is
   behind" four inches above the same page's "2 PAST DUE · Jordan Reyes · 4d
   late": requirements went opt-in, the roster moved to `overdue_total`, and
   this did not. It is the roster's own row type now, and the lane is driven by
   triageFor() — one definition of "behind" per page. */
export type CaseloadLike = CaseloadRow

export interface CounselorBriefInput {
  counselorFirstName: string
  rows: CaseloadLike[]
  queueLength: number
  /* No askedOfMe (#130): review requests addressed to this counselor are the
     rows' own my_pending_requests, counted below as totalsFor() counts them,
     so a caller cannot pass a number that disagrees with the rows. */
  /** queue[0] from useReviewQueue(): the first row "Waiting on you" lists.
      "Read in order" opens it, through the same queueItemPath() (#75).
      null only when the queue has no rows. */
  firstInQueue: Pick<ReviewQueueRow, 'workspace_id' | 'essay_id' | 'draft_id'> | null
  userId: string
  now: Date
  lastFlourishOn: string | null
}

const daysSinceISO = (iso: string | null, now: Date): number | null =>
  iso == null ? null : Math.floor((now.getTime() - new Date(iso).getTime()) / dayMs)

/** Quiet for a fortnight or more, given days since last seen (null = never active,
    which is not "quiet"). The quiet lane and the deck's "moving" count both use
    this test, so no student is in both (#242). */
const isQuiet = (days: number | null): boolean => days !== null && days >= QUIET_DAYS

export function composeCounselorBrief(input: CounselorBriefInput): Brief {
  const now = input.now
  const today = todayKey(now)
  const seed = `${input.userId}:${today}`

  const scored = input.rows.map((r) => {
    const due = r.next_deadline ? daysBetween(now, r.next_deadline) : null
    const quiet = daysSinceISO(studentLastSeenAt(r), now)
    const late = overdueCount(r)
    const triage = triageFor(r, now)
    // Rank inside the urgent band: how late, then how soon, then how silent.
    const rank =
      (triage.level === 'urgent' ? 100 : triage.level === 'watch' ? 50 : 0) +
      Math.min(late, 9) * 4 +
      (due !== null && due <= 7 ? 6 : due !== null && due <= DEADLINE_SOON_DAYS ? 2 : 0) +
      (isQuiet(quiet) ? 3 : quiet !== null && quiet >= 7 ? 1 : 0)
    return { row: r, triage, rank, due, quiet, late }
  })
  const needy = scored
    .filter((s) => s.triage.level === 'urgent')
    .sort((a, b) => b.rank - a.rank)
  // #145: the lane and the deck count the same students, through ONE test.
  // Not all of 'watch': that also holds no-list and quiet students, who have
  // no dates to arrive.
  const soon = input.rows.filter((r) => deadlineSoon(r, now)).length
  const noList = input.rows.filter((r) => r.schools_total === 0).length
  // #163: deferred or waitlisted, through its own test, apart from #145's.
  // Named in the people lane with the roster's own per-student words.
  const pending = input.rows.filter((r) => hasPendingOutcome(r))
  const pendingLine = pending.length
    ? PENDING_OUTCOME_COPY.today(
        pending.slice(0, 2).map((r) => ({ who: firstNameOf(r.student_name), reason: pendingOutcomeReason(r)! })),
        pending.length,
      )
    : null
  const quietOnes = scored.filter((s) => isQuiet(s.quiet))
  // #76: never active (the roster's "Last seen: never"). Not "quiet for a
  // fortnight", but not active either: they can't be called "moving" or
  // "touched their application".
  const neverActive = scored.filter((s) => s.quiet === null)
  const lateItems = scored.reduce((n, s) => n + s.late, 0)
  const studentsAsking = input.rows.filter((r) => r.my_pending_requests > 0).length
  // Essays asked of me: the same sum as totalsFor().askedOfMe.
  const askedOfMe = input.rows.reduce((n, r) => n + r.my_pending_requests, 0)
  const lead = needy[0]
  const items: BriefItem[] = []
  let spotUsed = false

  if (lead) {
    const bits: string[] = []
    // Both forms: plural() suffixes the WHOLE phrase, so a multi-word noun
    // without an explicit plural yields "four thing past dues".
    if (lead.late > 0) bits.push(plural(lead.late, 'thing past due', 'things past due'))
    if (lead.quiet !== null && lead.quiet >= 7) bits.push(`${plural(Math.round(lead.quiet / 7), 'week')} quiet`)
    if (lead.due !== null) {
      bits.push(lead.due <= 0 ? 'a deadline already past' : `a deadline ${lead.due <= 7 ? 'this week' : `in ${plural(lead.due, 'day')}`}`)
    }
    // triageFor() can escalate on "nothing started" alone, which none of the
    // three clauses above would report.
    if (bits.length === 0) bits.push(lead.triage.label)
    items.push({
      lane: 'people',
      eyebrow: firstNameOf(lead.row.student_name),
      body: [`${cap(andList(bits))}. Whatever happened, the file will show it.`, ...(pendingLine ? [` ${pendingLine}`] : [])],
      action: {
        label: `Open ${firstNameOf(lead.row.student_name)}'s file`,
        to: `/app/students/${lead.row.workspace_id}`,
        spotlight: !spotUsed && (spotUsed = true),
      },
      // #91: the lane names one student, so it offers that student's Messages.
      alt: messageAlt(lead.row),
    })
  } else {
    items.push({
      lane: 'people',
      eyebrow: 'The roster',
      // #163: students waiting on a final answer are not a finished lane.
      done: !pendingLine,
      body: [
        soon > 0 || noList > 0 || pendingLine
          ? [
              COUNSELOR_ROSTER.clear,
              ...(soon > 0 ? [COUNSELOR_ROSTER.soon(soon)] : []),
              ...(noList > 0 ? [COUNSELOR_ROSTER.noList(noList)] : []),
              ...(pendingLine ? [pendingLine] : []),
            ].join(' ')
          : COUNSELOR_ROSTER.allClear,
      ],
      action: { label: 'Open the roster', to: '/app/students' },
    })
  }

  if (input.queueLength > 0) {
    items.push({
      lane: 'work',
      eyebrow: 'The queue',
      body: [
        // Was `plural(askedOfMe, 'student')` over a count of ESSAYS — three
        // students with four requests between them read "four students".
        studentsAsking > 0
          ? `${cap(plural(studentsAsking, 'student'))} asked you directly`
          : 'They are all open calls',
        `. ${input.queueLength <= 2 ? 'Ten minutes' : 'Twenty focused minutes'} clears the stack.`,
      ],
      action: {
        label: 'Read in order',
        // The first essay waiting, not the roster (#75). The roster is only a
        // fallback for a caller that knows the count but not the rows.
        to: input.firstInQueue ? queueItemPath(input.firstInQueue) : '/app/students',
        spotlight: !spotUsed && (spotUsed = true),
      },
    })
  } else {
    items.push({
      lane: 'work',
      eyebrow: 'The queue',
      done: true,
      body: ['The queue is empty. Every essay waiting on you has been read — rarer than it should be.'],
      action: { label: 'Open the roster', to: '/app/students' },
    })
  }

  if (quietOnes.length > 0) {
    const names = quietOnes.slice(0, 2).map((q) => firstNameOf(q.row.student_name))
    items.push({
      lane: 'shape',
      eyebrow: 'The quiet',
      body: [
        `${namesAndOthers(names, quietOnes.length)} `,
        `${quietOnes.length === 1 ? 'has' : 'have'} gone quiet for a fortnight or more.`,
      ],
      action: { label: 'See the roster', to: '/app/students' },
      alt: quietOnes.length === 1 ? messageAlt(quietOnes[0].row) : undefined,
    })
  } else if (neverActive.length > 0) {
    const names = neverActive.slice(0, 2).map((q) => firstNameOf(q.row.student_name))
    const who = namesAndOthers(names, neverActive.length)
    items.push({
      lane: 'shape',
      eyebrow: 'The quiet',
      body: [COUNSELOR_QUIET.notStarted(who, neverActive.length)],
      action: { label: 'See the roster', to: '/app/students' },
      alt: neverActive.length === 1 ? messageAlt(neverActive[0].row) : undefined,
    })
  } else {
    items.push({
      lane: 'shape',
      eyebrow: 'The quiet',
      done: true,
      body: [COUNSELOR_QUIET.allTouched],
      action: { label: 'See the roster', to: '/app/students' },
    })
  }

  // #76: "moving without you" needs movement — a never-active student is not it.
  // #242: nor is one The quiet lane names.
  const calm = scored.filter((s) => s.triage.level !== 'urgent' && s.quiet !== null && !isQuiet(s.quiet)).length
  let headline: string
  let deck: string
  if (lead) {
    const when = lead.due === null ? null : lead.due <= 0 ? 'already past' : lead.due === 1 ? 'due tomorrow' : `due in ${plural(lead.due, 'day')}`
    const name = headlineName(lead.row.student_name)
    const title = lead.row.next_deadline_title
    // #175: a deadline past or in the week names the deadline; otherwise
    // past-due work is why this student leads, and the h1 says so (as the
    // people card and the roster do). A deadline weeks out is not urgent.
    const deadlineThisWeek = lead.due !== null && lead.due <= 7
    headline = lead.late > 0 && !deadlineThisWeek
      ? COUNSELOR_HEADLINE.pastDue(name, lead.late)
      : title && title.length <= HEADLINE_TITLE_MAX && when
        ? COUNSELOR_HEADLINE.startWith(name, COUNSELOR_HEADLINE.deadlineSubject(title), when)
        : `Start with ${name}.`
    const others = Math.max(0, needy.length - 1)
    const queue = input.queueLength ? COUNSELOR_DECK.queueSits(input.queueLength) : COUNSELOR_DECK.queueClear
    // #45: only name "the other N students" when there are some.
    deck = `${others ? COUNSELOR_DECK.othersBehind(others) : COUNSELOR_DECK.nobodyElseBehind} ${
      calm > 0 ? `${queue}, and ${COUNSELOR_DECK.othersMoving(calm)}.` : `${queue}.`
    }`
  } else if (input.queueLength > 0) {
    // Was "Everyone who was behind has heard from you" — an assertion about an
    // action Quad never observed. Nobody being behind is a fact; the counselor
    // having done something about it is not.
    headline = `Nobody is past due today. What's left is reading.`
    deck = `${cap(plural(input.queueLength, 'essay'))} still ${input.queueLength === 1 ? 'waits' : 'wait'} on your eyes.`
  } else if (soon > 0) {
    // #145: a deadline 8 to 21 days out with work open is not "nothing has
    // slipped", and never a win. The headline's "nothing past due" stays true.
    headline = `${cap(plural(input.rows.length, 'student'))}, nothing past due on your desk.`
    deck = COUNSELOR_DECK.deadlineSoon(soon)
  } else if (pending.length > 0) {
    // #163: a deferral or waitlist is not "nothing has slipped", and never a win.
    headline = `${cap(plural(input.rows.length, 'student'))}, nothing past due on your desk.`
    deck = PENDING_OUTCOME_COPY.deck(pending.length)
  } else {
    headline = `${cap(plural(input.rows.length, 'student'))}, nothing past due on your desk.`
    deck = 'The queue is empty and nothing on the roster has slipped its date.'
    /* THE TONE GATE, ACTUALLY WIRED. It used to be handed literal zeroes, so
       "Take the win" could fire eight lines above a four-day-overdue item —
       the gate CLAUDE.md calls "enforced by tests, not by taste" was enforcing
       nothing at all here. It gets the real numbers now, and tests/brief.spec.ts
       asserts it on the counselor path too. */
    if (
      flourishAllowed({
        overdue: lateItems,
        peopleWaiting: input.queueLength + askedOfMe,
        lastFlourishOn: input.lastFlourishOn,
        today,
      })
    ) {
      deck = `${deck} Take the win, ${input.counselorFirstName}.`
    }
  }

  return {
    dateline: now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    // `overdueCount()`, not `reqs_overdue` — the roster's own count, so the
    // weather cannot read "quiet and bright" over a student four days late.
    conditions: conditions({
      liveItems: items.filter((i) => !i.done).length,
      overdue: lateItems,
      seed: `${seed}:cond`,
    }),
    season: `${plural(input.rows.length, 'student')}`,
    headline,
    deck,
    items,
  }
}

/** "Message Ana", into that student's Messages (#91). Only for a lane that
    names exactly one student. */
function messageAlt(row: Pick<CaseloadRow, 'workspace_id' | 'student_name'>): BriefAction {
  return { label: CHAT_COPY.message(firstNameOf(row.student_name ?? '')), to: studentChatPath(row.workspace_id) }
}

/** "Ms. Rivera" keeps its title; "Ben Whitfield" becomes "Ben". */
export function firstNameOf(name: string): string {
  const parts = name.trim().split(/\s+/)
  if (parts.length > 1 && /^(mr|mrs|ms|mx|dr|prof)\.?$/i.test(parts[0])) return `${parts[0]} ${parts[1]}`
  return parts[0] || name
}

export interface WeekLine {
  date: string
  title: string
  sub: string
  link: string
  big: boolean
}

/** "This week" means today through 7 days from today, the same bound the
    counselor brief uses ("a deadline this week" when due <= 7). */
export const THIS_WEEK_DAYS = 7

/**
 * Today's "Also this week" block: undone items due from today through
 * THIS_WEEK_DAYS, by date, at most four dates. Same-date clusters collapse to
 * one line. Without the upper bound a deadline a year out read as this week
 * (#60).
 */
export function weekAhead(dated: DatedItem[], now: Date): WeekLine[] {
  const soon = dated
    .filter((d) => {
      if (d.done) return false
      const days = daysBetween(now, d.date)
      return days >= 0 && days <= THIS_WEEK_DAYS
    })
    .sort((a, b) => a.date.localeCompare(b.date))
  const byDate = new Map<string, DatedItem[]>()
  for (const d of soon) {
    const list = byDate.get(d.date) ?? []
    list.push(d)
    byDate.set(d.date, list)
  }
  return [...byDate.entries()].slice(0, 4).map(([date, list]) => {
    const rounds = list.filter((i) => i.kind === 'round')
    // Nine schools sharing Nov 1 is one line, not nine.
    if (rounds.length > 2) {
      return {
        date,
        title: `${spell(rounds.length)} applications close`,
        sub: `${rounds.slice(0, 2).map((r) => r.schoolName).filter(Boolean).join(', ')} and ${plural(rounds.length - 2, 'more', 'more')}`,
        link: '/app/planner',
        big: true,
      }
    }
    const first = list[0]
    return {
      date,
      title: first.title,
      sub: list.length > 1 ? `and ${plural(list.length - 1, 'other')}` : (first.schoolName ?? ''),
      link: first.link,
      big: false,
    }
  })
}
