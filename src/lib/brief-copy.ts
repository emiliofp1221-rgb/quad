/**
 * The copy deck for the Morning Brief.
 *
 * THE VOICE MODEL — three layers, and the rules that keep it from going stale:
 *
 *   spine     Always present, always plain: subject + verb + fact.
 *             "Ms. Rivera left six pieces of feedback on your personal statement."
 *             It cannot wear out because it is not trying to be funny.
 *   turn      Usually present: the perspective clause. "About twenty minutes
 *             of honest work." Small pools, no-repeat window.
 *   flourish  SILENT BY DEFAULT. "Genuinely — go outside." Fires only on a
 *             rare state, behind a cooldown, never twice running.
 *
 * Four mechanics do the real work:
 *
 *  1. STABLE WITHIN THE DAY. Selection is seeded by user + date + situation,
 *     so refreshing the page never rerolls the wording. It is an edition, not
 *     a slot machine.
 *  2. RARITY IS INHERITED. A flourish is gated on a state that is itself rare
 *     ("everything is done" happens a handful of times all autumn), so it
 *     lands every time instead of becoming a catchphrase.
 *  3. DECAY, NOT ESCALATION. A situation seen repeatedly gets *quieter*.
 *     Restraint reads as character; escalation reads as nagging.
 *  4. TONE GATES. Hard-coded, not stylistic: never joke while something is
 *     overdue or someone is waiting; never characterise the student, only the
 *     work or the day; no pronouns for people (Quad never stores them).
 *
 * There is no model call here: every string below is written by a human and
 * selected by arithmetic. Quad's marketing copy says so, so keep it true.
 */

import { FEEDBACK_COPY } from './feedback-copy'

/* ------------------------------------------------------------------ *
 * Deterministic selection
 * ------------------------------------------------------------------ */

/** FNV-1a. Small, stable, and dependency-free. */
function hash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * Pick one variant, stable for a given seed. The seed always includes the
 * date, so the wording holds all day and changes tomorrow.
 */
export function pick<T>(pool: readonly T[], seed: string): T {
  if (pool.length === 0) throw new Error('empty variant pool')
  return pool[hash(seed) % pool.length]
}

/** Today as YYYY-MM-DD in the viewer's own timezone (not UTC — a brief that
    flips wording at 7pm local because UTC rolled over reads as a bug). */
export function todayKey(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/* ------------------------------------------------------------------ *
 * Numbers as words
 * ------------------------------------------------------------------ */

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen',
  'eighteen', 'nineteen']
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

/**
 * Spell a number for PROSE. Above 99 we keep digits — a word count is an
 * instrument, not a sentence.
 */
export function spell(n: number): string {
  if (!Number.isFinite(n) || n < 0) return String(n)
  if (n < 20) return ONES[n]
  if (n < 100) {
    const t = TENS[Math.floor(n / 10)]
    const o = n % 10
    return o ? `${t}-${ONES[o]}` : t
  }
  return String(n)
}

export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
export const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)

/** "one note" / "three notes", spelled — for prose. */
export const plural = (n: number, one: string, many?: string): string =>
  `${spell(n)} ${n === 1 ? one : (many ?? `${one}s`)}`

/** "the UC" / "both UCs" / "all three UCs" — a whole set, counted the way
    English counts it: 1 and 2 have their own words. */
export const allOf = (n: number, one: string, many?: string): string => {
  const pl = many ?? `${one}s`
  if (n === 1) return `the ${one}`
  if (n === 2) return `both ${pl}`
  return `all ${spell(n)} ${pl}`
}

/** UC count phrases on Essays (UC banner) and the school page (UC deadline button). */
export const UC_COUNT_COPY = {
  onYourList: (n: number): string => (n > 0 ? `${allOf(n, 'UC')} on your list` : 'every UC you add'),
  campusGap: (n: number): string => (n === 1 ? 'this campus' : allOf(n, 'UC campus', 'UC campuses')),
}

/** "a, b and c" — a list that reads aloud. */
export function andList(parts: string[]): string {
  const p = parts.filter(Boolean)
  if (p.length <= 1) return p[0] ?? ''
  return `${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}`
}

/** The first names shown, then "and N others" for the rest: "Ana, Cara and
    one other". One "and" per list (#109: it read "Ana and Cara and one other"). */
export function namesAndOthers(names: string[], total: number): string {
  const rest = total - names.length
  return rest > 0 ? andList([...names, plural(rest, 'other')]) : andList(names)
}

/* ------------------------------------------------------------------ *
 * The conditions line — the day's weather, in three words.
 * The playful anti-KPI. It describes THE DAY, never the student, and it
 * never jokes past "one squall" while something is overdue.
 * ------------------------------------------------------------------ */

const CONDITIONS_CLEAR = ['clear skies', 'nothing on the radar', 'quiet and bright', 'fair all day'] as const
const CONDITIONS_FAIR = ['busy but fair', 'a full desk, no storms', 'plenty on, nothing urgent'] as const
const CONDITIONS_SQUALL = ['one squall, passing', 'a bit of weather', 'gusty in places'] as const
const CONDITIONS_HEAVY = ['heavy going', 'weather ahead', 'a lot at once'] as const
/* An account with nothing in it yet. "A full desk, no storms" and "clear skies"
   are both untrue on day one — one invents work, the other congratulates
   somebody for having none. */
const CONDITIONS_NEW = ['a blank page', 'nothing on the board yet', 'day one'] as const

export function conditions(opts: {
  liveItems: number
  overdue: number
  seed: string
  /** Nothing exists yet — no schools, no essays, no dates. */
  fresh?: boolean
}): string {
  const { liveItems, overdue, seed, fresh } = opts
  if (overdue >= 2) return pick(CONDITIONS_HEAVY, seed)
  if (overdue === 1) return pick(CONDITIONS_SQUALL, seed)
  if (fresh) return pick(CONDITIONS_NEW, seed)
  if (liveItems === 0) return pick(CONDITIONS_CLEAR, seed)
  return pick(CONDITIONS_FAIR, seed)
}

/** The Today brief's button for the one late item. A to-do with no school
 *  opens the to-do list, so it must not promise a checklist. */
export const LATE_ACTION = {
  checklist: 'Open the checklist',
  todos: 'Open your to-dos',
} as const

/* ------------------------------------------------------------------ *
 * Turns — the perspective clause. Situation-scoped pools.
 * ------------------------------------------------------------------ */

export const TURNS = {
  shortJob: [
    'about twenty minutes of honest work',
    'twenty minutes, give or take',
    'shorter than it looks from here',
  ],
  eveningJob: [
    "that's an evening, not a season",
    'one sitting would clear it',
    'less than a school night',
  ],
  yourCall: [
    'it stays your call either way',
    'take it or leave it — your name is on this',
    'nobody is going to overrule you',
  ],
  noHurry: ['no hurry', 'whenever you have the appetite', 'today or tomorrow, both fine'],
} as const

/** A wave this many days out or fewer counts as near (#166): the lone open
    piece of writing is never told "no hurry" then. */
export const NEAR_WAVE_DAYS = 30

/** Last sentence of the work lane when exactly one piece of writing is open
    and the next deadline wave is near (#166). Full sentences: no cap(). */
export const WRITING_NEAR_WAVE = {
  near: (label: string) => `Your next deadline is ${label}, so keep it moving.`,
  dueToday: 'You have a deadline today, so put this first.',
}

/** How far off the next deadline wave is, as a clause (#176). Never follows relDay(). */
export const waveDistance = (label: string, days: number): string =>
  days === 0 ? `${label} is today`
  : days === 1 ? `${label} is tomorrow`
  : days <= 21 ? `${label} is in ${plural(days, 'day')}`
  : `${label} is in ${plural(Math.round(days / 7), 'week')}`

/** Student Today headline when writing is open and nothing is late (#176). */
export const OPEN_WRITING_HEADLINE = {
  supplements: (n: number, wave?: { label: string; daysAway: number }) =>
    `${cap(plural(n, 'supplement'))} open${wave ? `, and ${waveDistance(wave.label, wave.daysAway)}` : ''}.`,
  writing: (n: number, wave?: { label: string; daysAway: number }) =>
    `${cap(plural(n, 'piece'))} of writing still open${wave ? `, and ${waveDistance(wave.label, wave.daysAway)}` : ''}.`,
}

/* ------------------------------------------------------------------ *
 * Flourishes — rare, gated, silent by default.
 *
 * `allClear` fires only when a student has genuinely nothing waiting, which
 * for a senior in October happens a handful of times all autumn. Rotation is
 * seeded by the day, so the same student never sees the same one twice
 * running unless the pool is exhausted.
 * ------------------------------------------------------------------ */

export const FLOURISH = {
  allClear: [
    'Genuinely — go outside.',
    'Nothing is on fire. Enjoy that.',
    'Close the laptop with a clear conscience.',
    'This is what ahead-of-it feels like.',
    'Go be seventeen for an evening.',
    'The desk can stay empty tonight.',
  ],
  firstFinish: [
    'That is the first one finished. It gets easier from here — a little.',
    'One down. The hardest part was starting it.',
  ],
} as const

/**
 * Should a flourish fire at all?
 *
 * TONE GATE — this is the rule that keeps character from becoming shtick, and
 * it is deliberately strict:
 *   · never while anything is overdue
 *   · never while a person is waiting on the student
 *   · never twice in a row (the caller passes the last one shown)
 *   · only when the qualifying state is actually rare
 */
export function flourishAllowed(opts: {
  overdue: number
  peopleWaiting: number
  lastFlourishOn?: string | null
  today: string
}): boolean {
  if (opts.overdue > 0) return false
  if (opts.peopleWaiting > 0) return false
  if (opts.lastFlourishOn === opts.today) return false
  return true
}

/* ------------------------------------------------------------------ *
 * Decay — a situation seen repeatedly gets quieter, not louder.
 * ------------------------------------------------------------------ */

export function decayed(base: string, subject: string, seen: number): string {
  if (seen <= 1) return base
  if (seen === 2) return `${subject} still hasn't moved.`
  return `${subject}, still.`
}

/* ------------------------------------------------------------------ *
 * Lane 1, "Your people", when nothing is waiting either way.
 *
 * A workspace where the student is the only member is NOT "done": nobody is
 * there to wait on. It gets the invite prompt instead of the all-clear (#30).
 * ------------------------------------------------------------------ */

export const PEOPLE_SOLO = {
  body: 'Nobody else is here yet. A counselor or parent sees what you see once they join.',
  action: 'Invite someone',
  to: '/app/people',
} as const

/* ------------------------------------------------------------------ *
 * The student headline when the desk below has nothing open (#49).
 *
 * The all-clear headline, its deck and a FLOURISH.allClear line are for
 * that state only: every lane item done. A desk that is settled but still
 * has one open item gets one of the OPEN_DESK pairs instead.
 * ------------------------------------------------------------------ */

export const ALL_CLEAR = {
  headline: (firstName: string): string => `Everything that needed you today is done, ${firstName}.`,
  deck: 'No feedback is waiting, nothing is late, and the list is sorted.',
  /** Deck when no school needs sorting but the list isn't categorised either
   *  (every uncategorised school is past applying, or there's a commitment), #165.
   *  Says nothing about the list, so it can't claim the list is sorted. */
  deckNoList: 'No feedback is waiting and nothing is late.',
} as const

/* ------------------------------------------------------------------ *
 * Feedback others left on the student's writing (#135, #136).
 *
 * The word comes from FEEDBACK_COPY: "Feedback" is the rail's heading and
 * covers every kind. "Comments" is one filter chip and "Notes" is a nav page
 * and a section on the essay page, so Today must use neither for these.
 * ------------------------------------------------------------------ */

const feedbackCount = (n: number): string => plural(n, FEEDBACK_COPY.one, FEEDBACK_COPY.many)

export const PEOPLE_COMMENTS = {
  /** People lane: "Luis Ortiz left one piece of feedback on your writing". */
  left: (name: string, n: number): string => `${name} left ${feedbackCount(n)} on your writing`,
  /** People lane, after `left`: ", and two others are waiting too". */
  others: (n: number): string => (n > 0 ? `, and ${plural(n, 'other')} ${n === 1 ? 'is' : 'are'} waiting too` : ''),
  /** People lane tail, after a TURNS.yourCall line. */
  notAgreeing: (n: number): string => `reading ${n === 1 ? 'it' : 'them'} is not agreeing with ${n === 1 ? 'it' : 'them'}.`,
  action: FEEDBACK_COPY.action,
  /** Headline tail: "Eight pieces of feedback waiting." */
  waiting: (n: number): string => `${cap(feedbackCount(n))} waiting.`,
  /** Deck under `waiting`. `n` is the feedback count (the pronoun agrees with it),
   *  `others` the other live items: "Answer it tonight and the draft can move. Two
   *  other things are worth a look; the rest can wait." (#151). */
  deck: (n: number, others: number): string => others > 0
    ? `Answer ${n === 1 ? 'it' : 'them'} tonight and the draft can move. ${cap(spell(others))} other ${others === 1 ? 'thing is' : 'things are'} worth a look; the rest can wait.`
    : 'Nothing else needs you today.',
} as const

/** The closing sentence of Today's "The list" card once every school is sorted
 *  (#174). Which one shows comes from balanceConcern (list-balance.ts), the rule
 *  Schools' advice uses, so Today never praises a list Schools flags. */
export const LIST_SHAPE = {
  /** Schools has no balance advice for this list. */
  defend: 'That is a shape you could defend to anyone.',
  /** No safety on a list of 4 or more (Schools: "No safeties yet"). */
  noSafety: 'It has no safety yet. Add one or two so you have a school you’re likely to get into.',
  /** Reaches outnumber targets and safeties together (Schools: "leans heavily toward reaches"). */
  reachHeavy: 'It leans heavily toward reaches. Add another target or safety to balance it.',
} as const

export const OPEN_DESK = {
  /** Someone asked the student to read something. */
  asks: {
    headline: 'Nothing is late. Someone is waiting on your read.',
    deck: 'The list is sorted and no writing is open, so start with what you were asked to read.',
  },
  /** Schools are on the list, but nothing has a date yet. */
  undated: {
    headline: 'The list is sorted. No school has a deadline yet.',
    deck: 'Once the first deadline is in, Today can tell you what is close and what can wait.',
  },
  /** A read the student asked for hasn't come back. */
  nudge: {
    headline: 'Nothing is late, and the list is sorted.',
    deck: 'The one loose end is a read you asked for that hasn’t come back yet.',
  },
  /** The student is the only member of the workspace. */
  solo: {
    headline: 'Nothing is late, and the list is sorted.',
    deck: 'One thing is still open: who else should see all this.',
  },
  /** Messages to the student sit unread (#186). */
  unread: {
    headline: 'Nothing is late, and the list is sorted.',
    deck: 'One thing is still open: what’s new in Messages.',
  },
  /** The unread count hasn't landed, so lane 1 can't be called done (#186). */
  pending: {
    headline: 'Nothing is late, and the list is sorted.',
    deck: 'Messages are still loading.',
  },
  /** Any other open item. Kept so the all-clear is never the fallback. */
  other: {
    headline: 'Nothing is late, and the list is sorted.',
    deck: 'One thing below is still open.',
  },
} as const

/** OPEN_DESK for a list with nothing left to sort that isn't categorised either
 *  (every uncategorised school is past applying, or there's a commitment), #165.
 *  Each line is the OPEN_DESK line with its list clause cut, the same rule as
 *  ALL_CLEAR.deckNoList, so it can't claim the list is sorted. */
export const OPEN_DESK_NO_LIST = {
  asks: { headline: OPEN_DESK.asks.headline, deck: 'No writing is open, so start with what you were asked to read.' },
  undated: { headline: 'No school has a deadline yet.', deck: OPEN_DESK.undated.deck },
  nudge: { headline: 'Nothing is late.', deck: OPEN_DESK.nudge.deck },
  solo: { headline: 'Nothing is late.', deck: OPEN_DESK.solo.deck },
  unread: { headline: 'Nothing is late.', deck: OPEN_DESK.unread.deck },
  pending: { headline: 'Nothing is late.', deck: OPEN_DESK.pending.deck },
  other: { headline: 'Nothing is late.', deck: OPEN_DESK.other.deck },
} as const satisfies Record<keyof typeof OPEN_DESK, { headline: string; deck: string }>

/* ------------------------------------------------------------------ *
 * The counselor Today deck, when a student leads the headline.
 *
 * "The other N students are moving without you" is only said when N >= 1.
 * When every student is behind there are no others, so the deck ends on the
 * queue sentence (#45: it used to say "the other zero students").
 * ------------------------------------------------------------------ */

export const COUNSELOR_DECK = {
  othersBehind: (n: number) => `${cap(spell(n))} more ${n === 1 ? 'needs' : 'need'} a nudge today.`,
  nobodyElseBehind: 'Nobody else is behind.',
  queueSits: (n: number) => `${cap(plural(n, 'essay'))} ${n === 1 ? 'sits' : 'sit'} in your queue`,
  queueClear: 'Your queue is clear',
  // #109: one calm student is "the other student", never "the other one student".
  othersMoving: (calm: number) =>
    calm === 1 ? 'the other student is moving without you' : `the other ${plural(calm, 'student')} are moving without you`,
  // #145: no lead, empty queue, n students with a deadline soon. Replaces the
  // "nothing on the roster has slipped its date" deck; no flourish follows it.
  deadlineSoon: (n: number) =>
    `Your queue is clear. ${cap(plural(n, 'student'))} ${n === 1 ? 'has' : 'have'} a deadline in the next three weeks and work still to do.`,
} as const

/* The roster lane on the counselor's Today when no student leads (#145).
   `soon` counts only deadline-soon students; `noList` counts students with no
   schools. Quiet students get no words here: "The quiet" item names them. */
export const COUNSELOR_ROSTER = {
  clear: 'Nothing is past due.',
  allClear: 'Nothing is past due across the roster.',
  soon: (n: number) =>
    `${cap(plural(n, 'student'))} ${n === 1 ? 'is' : 'are'} worth a look before their ${n === 1 ? 'deadline arrives' : 'deadlines arrive'}.`,
  noList: (n: number) =>
    `${cap(plural(n, 'student'))} ${n === 1 ? 'has' : 'have'} no schools on their ${n === 1 ? 'list' : 'lists'} yet.`,
} as const

/* The counselor headline when a student leads (#109). The deadline title keeps
   its own casing: it is a school name ("NYU deadline") or the user's own words
   ("Submit FAFSA"). Only a school round, "<School> deadline", takes "the". */
export const COUNSELOR_HEADLINE = {
  deadlineSubject: (title: string) => (title.endsWith(' deadline') ? `the ${title}` : title),
  startWith: (name: string, subject: string, when: string) => `Start with ${name} — ${subject} is ${when}.`,
  /* #175: the lead's past-due work, when no deadline is within the week. Both
     forms: plural() with one string would give "three thing iss". */
  pastDue: (name: string, n: number) =>
    `Start with ${name} — ${plural(n, 'thing is', 'things are')} past due.`,
} as const

/* "The quiet" item on the counselor's Today (#76). `allTouched` is a claim
   about EVERY student, so it may only appear when every row has activity;
   a student who has never been active is named by `notStarted` instead. */
export const COUNSELOR_QUIET = {
  allTouched: 'Nobody has gone dark. Everyone has touched their application in the last fortnight.',
  notStarted: (names: string, n: number) => `${names} ${n === 1 ? "hasn't" : "haven't"} started yet.`,
} as const

export const PEOPLE_CLEAR = {
  body: 'Nothing is waiting on you, and nobody is waiting on a reply.',
  action: 'Open messages',
  to: '/app/chat',
} as const

/* ------------------------------------------------------------------ *
 * Messages to the student that sit unread (#186).
 *
 * The count is the Messages badge's (useChatUnreadCount). null means it
 * hasn't landed yet, so no line may claim that nobody is waiting until it has.
 * Names are not in the badge count, so these lines never name a sender.
 * ------------------------------------------------------------------ */

const unreadMessages = (n: number): string => plural(n, 'unread message', 'unread messages')
const unreadWaiting = (n: number): string => `${cap(unreadMessages(n))} ${n === 1 ? 'is' : 'are'} waiting in Messages`

export const PEOPLE_UNREAD = {
  /** Lane 1 with unread ≥ 1: "Two unread messages are waiting in Messages." */
  body: (n: number): string => `${unreadWaiting(n)}.`,
  action: 'Open messages',
  to: '/app/chat',
  /** Lane 1 before the count lands, in place of PEOPLE_CLEAR. Says only what is known. */
  pendingBody: 'No feedback is waiting, and nobody has asked you to read anything. Messages are still loading.',
  /** Deck under a late-work headline. `unread` ≥ 1 or null; 0 keeps the old deck. */
  lateDeck: (unread: number | null, openSupps: number): string => {
    const supps = openSupps ? `${plural(openSupps, 'supplement')} ${openSupps === 1 ? 'sits' : 'sit'} open behind it` : ''
    if (unread === null) return supps ? `Finish it first; ${supps}.` : 'Finish it first.'
    return `${unreadWaiting(unread)}${supps ? `, and ${supps}` : ''}.`
  },
  /** Deck under a desk or open-writing headline. `unread` ≥ 1 or null. */
  writingDeck: (unread: number | null): string =>
    `Nothing is late.${unread === null ? '' : ` ${unreadWaiting(unread)}.`} Tonight is a writing night, if you want it to be.`,
  /** Headline when a school still needs sorting. `unread` ≥ 1 or null. */
  unsortedHeadline: (unread: number | null): string =>
    unread === null ? 'Nothing is late.' : `Nothing is late. ${unreadWaiting(unread)}.`,
} as const

/* The late deck, the writing deck and the unsorted headline when unread messages
 * don't decide them (#241). An incoming request comes before unread messages, as
 * in lane 1 and OPEN_DESK. `openSupps` is the open supplement count, 0 for none. */

const suppsBehind = (n: number): string =>
  n ? `, and ${plural(n, 'supplement')} ${n === 1 ? 'sits' : 'sit'} open behind it` : ''

/** Someone asked the student to read something. Never counts people: lane 1 does. */
export const PEOPLE_ASKS = {
  lateDeck: (openSupps: number): string => `Someone is waiting on your read${suppsBehind(openSupps)}.`,
  writingDeck: 'Nothing is late. Someone is waiting on your read. Tonight is a writing night, if you want it to be.',
  unsortedHeadline: OPEN_DESK.asks.headline,
} as const

/** No request and no unread messages. "On you" keeps it true while the student's
 *  own request is still unanswered: then the student is the one waiting. */
export const PEOPLE_NONE_WAITING = {
  lateDeck: (openSupps: number): string => `Nobody is waiting on you${suppsBehind(openSupps)}.`,
  writingDeck: 'Nothing is late and nobody is waiting on you. Tonight is a writing night, if you want it to be.',
  unsortedHeadline: 'Nothing is late, and nobody is waiting on you.',
} as const

/** Lane 3 "The list" and the deck while a school is still unsorted (#189).
    Echoes the Target definition (schools.ts): with no score or no range to
    compare, ask a counselor first. Conditional, so it never says this student
    has no score, and "before you sort" keeps sorting outstanding. `body`
    follows the namesAndOthers(...) prefix. Whole strings per form. */
export const LIST_UNSORTED = {
  body: (n: number): string => n === 1
    ? 'is still unsorted. With no score or no range to compare, ask a counselor before you sort it.'
    : 'are still unsorted. With no score or no range to compare, ask a counselor before you sort them.',
  deck: (n: number): string => n === 1
    ? `${cap(plural(n, 'school'))} still needs sorting, now or after you ask a counselor.`
    : `${cap(plural(n, 'school'))} still need sorting, now or after you ask a counselor.`,
} as const

/** Today's "From your people" block when no feedback is waiting (#186).
    `clear` is said only once the unread count is in and is 0. */
export const FROM_YOUR_PEOPLE = {
  clear: 'Nothing unanswered.',
  rest: "When your people leave notes, their words land here first — you'll never have to go hunting for feedback.",
} as const

/* ------------------------------------------------------------------ *
 * Lane 2, "Next up", when nothing is late and nothing is coming.
 *
 * Two different states reach it (#39):
 *   · nothing was ever dated — NOT done. A student's first dates are school
 *     deadlines (list_schools.round_date), set on the school's own page, so
 *     the action goes to the list or to the first school with no date. When
 *     there are no schools, lane 3 already asks for one; this lane talks about
 *     dates and does not repeat that ask.
 *   · every dated thing is finished — done, and says so truthfully.
 * ------------------------------------------------------------------ */

export const NEXT_UNDATED = {
  bodyNoSchools: 'Nothing has a date yet. Each school’s deadline shows up here once it is set.',
  bodySchools: 'Nothing has a date yet. Set a school’s deadline and the next one shows up here.',
  listAction: 'Open the list',
  /** The school list. There is no /app/list route; the list lives here. */
  listTo: '/app/schools',
  setAction: 'Set a deadline',
} as const

export const NEXT_ALL_DONE = {
  body: 'Everything with a date is done, and nothing is late.',
} as const

/* ------------------------------------------------------------------ *
 * Lane 2, "Next up", after a student commits (#197).
 *
 * Shown while the committed school has enrollment to-dos open. Committing is
 * not the same as finishing: Quad offers Commit on any accepted school, so no
 * line here may say or imply the student has finished applying, and the next
 * date always stays on the card. `n` is the open enrollment to-dos, never 0.
 * ------------------------------------------------------------------ */

export const NEXT_COMMITTED = {
  /** Always the card's first sentence. */
  committed: (school: string, n: number): string => n === 1
    ? `You committed to ${school}, and one enrollment to-do is open.`
    : `You committed to ${school}, and ${spell(n)} enrollment to-dos are open.`,
  /** Then one of three: a date ahead, */
  nextDate: (title: string, when: string): string => `Nothing is late. The next date is ${title}, ${when}.`,
  /** nothing ever dated, */
  undated: 'No deadlines are set yet. If you’re still applying somewhere, add that one on the school’s page.',
  /** or every dated item done. */
  noneAhead: 'Nothing is late, and no deadline you’ve set is coming up.',
  action: LATE_ACTION.todos,
  headline: (n: number): string => n === 1
    ? 'Nothing is late, and one enrollment to-do is open.'
    : `Nothing is late, and ${spell(n)} enrollment to-dos are open.`,
  /** Never counts what is open in total, so it holds with the People lane open too. */
  deck: (n: number, hasDate: boolean): string =>
    `${n === 1 ? 'It’s in your Planner, under To-dos.' : 'They’re in your Planner, under To-dos.'}${hasDate ? ' The next date is below.' : ''}`,
  /** Deck under OPEN_DESK.unread's headline, which still leads. */
  unreadDeck: (n: number): string => n === 1
    ? 'Start with what’s new in Messages. One enrollment to-do is open too.'
    : `Start with what’s new in Messages. ${cap(spell(n))} enrollment to-dos are open too.`,
} as const

/**
 * The Planner fact in the student's "The rest of the desk" when no
 * requirements are tracked (#127). With every dated item done it said
 * "zero things with a date" beside NEXT_ALL_DONE.
 */
export const DESK_PLANNER = {
  open: (n: number) => `${plural(n, 'thing')} with a date`,
  noneLeft: 'nothing left with a date',
  none: 'nothing dated',
} as const

/**
 * The student's Planner desk fact (#188). It describes the Planner page, so it
 * counts what Planner shows: the open dated items plus the planned tests
 * (already filtered by plannedTestItems: today or later, deduped against a
 * same-day "Test date" event). Planned tests never reach `dated`, so they stay
 * out of Next up and the brief (#182 C2). Tracked requirements keep their line.
 */
export function plannerDeskFact(
  reqCount: number,
  reqsDone: number,
  dated: ReadonlyArray<{ done?: boolean }>,
  plannedTests: ReadonlyArray<unknown>,
): string {
  if (reqCount) return `${reqsDone} of ${reqCount} requirements done`
  if (!dated.length && !plannedTests.length) return DESK_PLANNER.none
  const open = dated.filter((d) => !d.done).length + plannedTests.length
  return open ? DESK_PLANNER.open(open) : DESK_PLANNER.noneLeft
}

/**
 * The Planner row in the counselor's "The rest of the office" (#152). It counts
 * tasks on the counselor across the caseload and opens the To-dos of the
 * student holding the most. With tasks in 2+ students' workspaces it names
 * them, first names, up to two, then "and N more", first-named first, so the
 * row says whose Planner it opens.
 */
export const COUNSELOR_PLANNER_ROW = {
  none: 'nothing on you',
  /** `firstNames`: every student holding a task on you, first-named first. */
  fact: (n: number, firstNames: string[]): string => {
    const count = plural(n, 'task on you', 'tasks on you')
    if (firstNames.length < 2) return count
    const shown = firstNames.slice(0, 2).join(', ')
    const rest = firstNames.length - 2
    return `${count} · ${rest > 0 ? `${shown} and ${plural(rest, 'more', 'more')}` : shown}`
  },
} as const

/* ------------------------------------------------------------------
 * Counselor Today: the one line under "Next fourteen days" naming the
 * nearest student deadline beyond the fourteen days (#79).
 * ------------------------------------------------------------------ */
export const HORIZON_AFTER = {
  /** Lead line above the title; the date is fmtDayDate(), e.g. "Fri Jan 1". */
  lead: (date: string) => `After that · ${date}`,
  /** The days column, matching the list's "15d". */
  days: (d: number) => `${d}d`,
  /** Read instead of the days column by screen readers. d is always ≥ 15. */
  daysSr: (d: number) => `, in ${d} days`,
} as const

/* ------------------------------------------------------------------
 * The roster's "Next deadline" cell when there is no upcoming date
 * (Today, /app/students, and the public counselors page's replica).
 * Pick the key with nextDeadlineEmpty() in caseload-signals.ts:
 *   · noDate       nothing dated and nothing late — no round chosen yet.
 *   · noneUpcoming everything dated has passed and the row is late; the
 *                  Late column already says how late (#77).
 * Sentence case; Today's ledger lowercases its first letter.
 * ------------------------------------------------------------------ */
/* The age on a counselor Today "Past due" row (#187). The row names ONE late
 * item but its age is the OLDEST slip (overdue_oldest), so with 2+ late items
 * the age must say "oldest", in the roster LateCell's wording, never "Nd late"
 * beside another item's title.
 *   · one     exactly one late item: its own age.
 *   · oldest  2+ late items: the oldest one's age.
 *   · noAge   no overdue_oldest (before migration 048). */
export const PAST_DUE_AGE = {
  one: (days: number) => `${days}d late`,
  oldest: (days: number) => `oldest ${days}d`,
  noAge: 'past due',
} as const

export const ROSTER_NEXT_DEADLINE = {
  noDate: 'No date set',
  noneUpcoming: 'None upcoming',
} as const

/* ------------------------------------------------------------------
 * The parent Today subtitle under the page title (ParentDashboard).
 *   · tasks  n ≥ 1 tasks assigned to this parent. The verb agrees with
 *            the noun: "1 thing needs you", "2 things need you" (#149).
 *   · unread n ≥ 1 unread messages: the Messages badge count
 *            (chatUnreadTotal) for this student (#162).
 *   · both   tasks and unread both above 0, in one line.
 *   · none   nothing assigned and nothing unread; addressed by first name.
 * Words approved by the copywriter on #162.
 * ------------------------------------------------------------------ */
const parentTasks = (n: number) => (n === 1 ? '1 thing needs you' : `${n} things need you`)
const parentUnread = (n: number) => (n === 1 ? '1 unread message' : `${n} unread messages`)

export const PARENT_TODAY = {
  tasks: parentTasks,
  /** Unread = the Messages badge count (chatUnreadTotal) for this student. */
  unread: parentUnread,
  /** Both counts above 0: "1 thing needs you · 2 unread messages". */
  both: (tasks: number, unread: number) => `${parentTasks(tasks)} · ${parentUnread(unread)}`,
  none: (first: string) => `Nothing needs you right now, ${first}.`,
} as const

/** Which parent Today subtitle renders (#162). `unread` is null until the
    unread count has arrived: then only the task line shows, or nothing, and
    never `none`, which would claim nothing is waiting before we know. */
export function parentTodayLine(tasks: number, unread: number | null, first: string): string | null {
  if (unread === null) return tasks > 0 ? PARENT_TODAY.tasks(tasks) : null
  if (tasks > 0 && unread > 0) return PARENT_TODAY.both(tasks, unread)
  if (tasks > 0) return PARENT_TODAY.tasks(tasks)
  if (unread > 0) return PARENT_TODAY.unread(unread)
  return PARENT_TODAY.none(first)
}
