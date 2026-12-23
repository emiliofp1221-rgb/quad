import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useWorkspace, useTableVersion } from '../../lib/workspace-context'
import { fetchDatedItems, type DatedItem } from '../../lib/deadlines'
import { dropPastPlannedTests } from '../../lib/deadlines-shape'
import { enrollmentFor, whereOpenEnrollment, type EnrollmentTask } from '../../lib/enrollment'
import {
  composeBrief, daysBetween, isOpenWriting, listDeskFact, onDeckToday, waves, weekAhead,
} from '../../lib/brief'
import { FROM_YOUR_PEOPLE, PEOPLE_UNREAD, plannerDeskFact, plural, todayKey } from '../../lib/brief-copy'
import { useChatUnreadCount } from '../chat-unread'
import { DESK_DECISIONS, DESK_ORDER, countOutcomes } from '../decisions-copy'
import { fmtAgo, fmtDate } from '../../lib/utils'
import { isOpenFeedback, openVersionId } from '../../lib/feedback'
import {
  BriefBlock, BriefHead, BriefIndex, BriefItemBlock, lastFlourishOn, rememberFlourish,
} from './BriefParts'
import type { Comment, Decision, Essay, EssayDraft, ListSchool, Requirement } from '../../lib/types'

/* The student's edition.

   The old dashboard led with "Are we on track? 50%" — a grade, in the largest
   type on the page, about how behind a seventeen-year-old was. This one leads
   with a sentence about what today needs, caps itself at three items (one per
   lane), and keeps every count in the index at the foot. Anxiety management is
   a layout decision. */

/** A first name, unless the name leads with a title — "Mr. Lee" must not
    become "Mr.". */
function shortPerson(name: string | null | undefined): string {
  if (!name) return ''
  const parts = name.trim().split(/\s+/)
  if (parts.length > 1 && /^(mr|mrs|ms|mx|dr|prof)\.?$/i.test(parts[0])) {
    return `${parts[0]} ${parts[1]}`
  }
  return parts[0]
}

interface AskRow {
  essay_id: string
  requested_of: string
  requested_by: string
  created_at: string
}

type OutcomeRow = Pick<Decision, 'outcome' | 'committed' | 'list_school_id'>

export default function Dashboard() {
  const { wsId, workspace, profile, members, session, canView } = useWorkspace()
  const version = useTableVersion(
    'list_schools', 'requirements', 'tasks', 'events', 'essays', 'comments',
    'essay_review_requests', 'school_suggestions',
    // fetchDatedItems reads scholarships too (#124).
    'scholarships',
    // The Decisions fact counts outcomes (#127).
    'decisions',
    // Which version each essay opens on, for the feedback count (#136).
    'essay_drafts',
    // Planned tests, for the Planner desk row (#188, #195).
    'test_scores',
  )
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [reqs, setReqs] = useState<Requirement[]>([])
  const [essays, setEssays] = useState<Essay[]>([])
  const [dated, setDated] = useState<DatedItem[]>([])
  // #188: only for the Planner desk row; never in `dated` (#182 C2).
  const [plannedTests, setPlannedTests] = useState<DatedItem[]>([])
  const [comments, setComments] = useState<Comment[]>([])
  const [drafts, setDrafts] = useState<Array<Pick<EssayDraft, 'id' | 'essay_id' | 'draft_number' | 'frozen'>>>([])
  const [asks, setAsks] = useState<AskRow[]>([])
  const [suggestions, setSuggestions] = useState(0)
  const [outcomes, setOutcomes] = useState<OutcomeRow[]>([])
  const [enrollTasks, setEnrollTasks] = useState<EnrollmentTask[]>([])
  const [loaded, setLoaded] = useState(false)

  const uid = session?.user.id

  const load = useCallback(async () => {
    if (!wsId) return
    const seeEssays = canView('essays')
    // Dated tasks reach Today through fetchDatedItems (#130). The one tasks
    // query here is the enrollment to-dos, which have no date (#197).
    const [ls, rq, es, cm, rr, sg, dt, dc, dr, et] = await Promise.all([
      supabase.from('list_schools').select('*').eq('workspace_id', wsId).order('position'),
      supabase.from('requirements').select('*').eq('workspace_id', wsId),
      seeEssays
        ? supabase.from('essays').select('*').eq('workspace_id', wsId)
        : Promise.resolve({ data: [] }),
      // Open feedback on this workspace's essays. The brief's People lane is
      // the whole reason the redesign exists — the old dashboard never once
      // said "your counselor answered you".
      seeEssays
        ? supabase
            .from('comments')
            .select('*')
            .eq('workspace_id', wsId)
            .eq('entity_type', 'essay')
            .eq('status', 'open')
            .order('created_at', { ascending: false })
            .limit(40)
        : Promise.resolve({ data: [] }),
      supabase
        .from('essay_review_requests')
        .select('essay_id, requested_of, requested_by, created_at')
        .eq('workspace_id', wsId)
        .eq('status', 'pending'),
      supabase
        .from('school_suggestions')
        .select('*', { count: 'exact', head: true })
        .eq('workspace_id', wsId)
        .eq('status', 'pending'),
      // #188: tests too (gated on profile inside), split off below so Next up,
      // counts and the brief never see them.
      fetchDatedItems(wsId, canView('finance'), canView('essays'), {
        includeTests: true,
        includeProfile: canView('profile'),
      }),
      // #127: outcomes for the Decisions fact. Same guard as the student file:
      // no decisions view, no request, and the fact stays a quiet line.
      canView('decisions')
        // #165: committed too, so Today stops asking a committed senior to sort.
        ? supabase.from('decisions').select('outcome, committed, list_school_id').eq('workspace_id', wsId)
        : Promise.resolve({ data: [] }),
      // #136: the version each essay opens on, so Today counts what its rail shows.
      seeEssays
        ? supabase.from('essay_drafts').select('id, essay_id, draft_number, frozen').eq('workspace_id', wsId)
        : Promise.resolve({ data: [] }),
      // #197: asked for only with both views; a failed read is null data, so
      // Today says nothing about the commitment.
      canView('decisions') && canView('planning')
        ? whereOpenEnrollment(
            supabase.from('tasks').select('title, list_school_id, status').eq('workspace_id', wsId),
          )
        : Promise.resolve({ data: [] }),
    ])
    setSchools((ls.data as ListSchool[]) ?? [])
    setReqs((rq.data as Requirement[]) ?? [])
    setEssays((es.data as Essay[]) ?? [])
    setComments((cm.data as Comment[]) ?? [])
    setDrafts((dr.data as typeof drafts) ?? [])
    setAsks((rr.data as AskRow[]) ?? [])
    setSuggestions(sg.count ?? 0)
    setDated(dt.filter((d) => d.kind !== 'test'))
    setPlannedTests(dt.filter((d) => d.kind === 'test'))
    setOutcomes((dc.data as OutcomeRow[]) ?? [])
    setEnrollTasks((et.data as EnrollmentTask[]) ?? [])
    setLoaded(true)
  }, [wsId, canView])

  useEffect(() => {
    load()
  }, [load, version])

  const firstName = profile?.name.split(' ')[0] ?? 'there'
  const nameOf = useCallback(
    (id: string | null) => members.find((m) => m.user_id === id)?.profile?.name ?? 'Someone',
    [members],
  )

  const essayById = useMemo(() => new Map(essays.map((e) => [e.id, e])), [essays])
  const openVersionOf = useMemo(
    () =>
      new Map(
        essays.map((e) => [e.id, openVersionId(e.active_draft_id, drafts.filter((d) => d.essay_id === e.id))]),
      ),
    [essays, drafts],
  )

  /* Feedback written by somebody else — the student's own comments are not
     news to the student. #136: only what the essay's Feedback rail counts (open
     root threads on the open version), so Today never promises more. */
  const incoming = useMemo(
    () =>
      comments
        .filter((c) => {
          if (!essayById.has(c.entity_id)) return false
          return isOpenFeedback(c, { draftId: openVersionOf.get(c.entity_id), userId: uid })
        })
        .filter((c) => c.author_id && c.author_id !== uid)
        .map((c) => ({
          essayId: c.entity_id,
          author: nameOf(c.author_id),
          body: c.body,
          at: c.created_at,
        })),
    [comments, uid, essayById, openVersionOf, nameOf],
  )

  const outgoing = useMemo(
    () =>
      asks
        .filter((a) => a.requested_by === uid)
        .map((a) => ({
          essayId: a.essay_id,
          of: nameOf(a.requested_of),
          days: Math.abs(daysBetween(new Date(), a.created_at.slice(0, 10))),
        })),
    [asks, uid, nameOf],
  )

  const incomingAsks = useMemo(
    () => asks.filter((a) => a.requested_of === uid).length,
    [asks, uid],
  )

  // Everyone in this workspace but me. The dashboard renders only once `me`
  // (and so the member list) has loaded, so 0 really means alone (#30).
  const othersInWorkspace = useMemo(
    () => members.filter((m) => m.user_id !== uid).length,
    [members, uid],
  )

  // #165: no decisions view means no rows, so no commitment is assumed.
  const committed = outcomes.some((d) => d.committed)

  const enrollment = useMemo(
    () => enrollmentFor(outcomes, enrollTasks, schools),
    [outcomes, enrollTasks, schools],
  )

  // #186: the Messages badge's own count; null until it lands.
  const unreadMessages = useChatUnreadCount()

  const brief = useMemo(
    () =>
      composeBrief({
        firstName,
        schools,
        essays,
        dated,
        incomingComments: incoming,
        outgoingAsks: outgoing,
        incomingAsks,
        othersInWorkspace,
        userId: uid ?? 'anon',
        now: new Date(),
        lastFlourishOn: uid ? lastFlourishOn(uid) : null,
        gradYear: workspace?.grad_year ?? null,
        committed,
        unreadMessages,
        enrollment,
      }),
    [firstName, schools, essays, dated, incoming, outgoing, incomingAsks, othersInWorkspace, uid, workspace?.grad_year, committed, unreadMessages, enrollment],
  )

  // Record the day a flourish fired so the rare line never lands twice running.
  useEffect(() => {
    if (!uid) return
    const today = todayKey()
    if (brief.items.every((i) => i.done) && lastFlourishOn(uid) !== today) {
      rememberFlourish(uid, today)
    }
  }, [brief, uid])

  /* ---- the week (today through 7 days), same-date clusters collapsed ---- */
  const week = useMemo(() => weekAhead(dated, new Date()), [dated])

  const letters = useMemo(() => incoming.slice(0, 3), [incoming])
  const openWriting = essays.filter(isOpenWriting).length
  const onDesk = onDeckToday(essays).length
  const nextWave = waves(schools, new Date())[0]
  const done = reqs.filter((r) => r.status === 'done' || r.status === 'na').length
  const outcomeParts = countOutcomes(outcomes, DESK_ORDER)

  if (!loaded) {
    return (
      <div className="brief-sheet">
        <div className="skel" style={{ height: 14, width: 260 }} />
        <div className="skel" style={{ height: 40, width: '90%', marginTop: 32 }} />
        <div className="skel" style={{ height: 40, width: '70%', marginTop: 10 }} />
      </div>
    )
  }

  return (
    <div className="brief-sheet page rise-in">
      <BriefHead brief={brief} />

      <div className="brief-items">
        {brief.items.map((item, i) => (
          <BriefItemBlock key={item.lane} item={item} index={i} />
        ))}
      </div>

      {suggestions > 0 && (
        <BriefBlock title="Waiting for a yes or no">
          <p className="brief-aside">
            Someone suggested {plural(suggestions, 'school')} for your list. Nothing is added
            until you accept.
            <Link className="golink" to="/app/schools" style={{ marginLeft: 8 }}>
              Have a look
            </Link>
          </p>
        </BriefBlock>
      )}

      {week.length > 0 && (
        <BriefBlock
          title="Also this week"
          action={<Link to="/app/planner">Open the planner</Link>}
        >
          <div className="rows plain">
            {week.map((w) => (
              <Link key={w.date} to={w.link} className="row hoverable" style={{ gridTemplateColumns: '78px minmax(0,1fr) auto' }}>
                <span className="meta strong">{fmtDate(w.date, false)}</span>
                <span>
                  {w.big ? <strong>{w.title}</strong> : w.title}
                  {w.sub && <span className="rsub">{w.sub}</span>}
                </span>
                {w.big && <span className="tag tag-clay" style={{ justifySelf: 'end' }}>the big one</span>}
              </Link>
            ))}
          </div>
        </BriefBlock>
      )}

      <BriefBlock
        title="From your people"
        action={<Link to="/app/chat">All conversation</Link>}
      >
        {letters.length === 0 ? (
          unreadMessages !== null && unreadMessages > 0 ? (
            <p className="brief-empty">{PEOPLE_UNREAD.body(unreadMessages)}</p>
          ) : (
            <p className="brief-empty">
              {unreadMessages === 0 ? `${FROM_YOUR_PEOPLE.clear} ` : ''}{FROM_YOUR_PEOPLE.rest}
            </p>
          )
        ) : (
          <div>
            {letters.map((l, i) => (
              <article className="brief-letter" key={`${l.essayId}-${i}`}>
                <div className="who">
                  <strong>{l.author}</strong>
                  <span className="what">on {essayById.get(l.essayId)?.title ?? 'your writing'}</span>
                  <time>{fmtAgo(l.at)}</time>
                </div>
                <blockquote>“{l.body}”</blockquote>
                <div className="act">
                  <Link className="golink" to={`/app/essays/${l.essayId}`}>
                    Answer
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
        {/* Only a real wait is worth mentioning. An ask sent this morning is
            not news, and reporting it back reads as nagging the student about
            something they already did. */}
        {outgoing.some((o) => o.days >= 3) && (
          <p className="brief-aside">
            You asked <strong>{outgoing.find((o) => o.days >= 3)!.of}</strong> for a read{' '}
            {plural(outgoing.find((o) => o.days >= 3)!.days, 'day')} ago — still waiting.
            <Link className="golink" to="/app/chat" style={{ marginLeft: 8 }}>
              Send a nudge
            </Link>
          </p>
        )}
      </BriefBlock>

      <BriefIndex
        rows={[
          {
            mod: 'Schools',
            fact: listDeskFact(schools, committed) ?? 'none yet',
            to: '/app/schools',
          },
          {
            mod: 'Essays',
            // Counted `isOpenSupplement`, so a student whose only writing was
            // the personal statement read "nothing open" against a live draft.
            fact: essays.length
              ? `${openWriting ? `${openWriting} open` : 'nothing open'}${onDesk ? ` · ${onDesk} on the desk` : ''}`
              : 'none yet',
            to: '/app/essays',
          },
          {
            mod: 'Planner',
            /* #127 (no "0 of 0", no "zero things"); #188: counts what
               Planner shows, planned tests included. */
            fact: plannerDeskFact(reqs.length, done, dated, dropPastPlannedTests(plannedTests, todayKey())),
            to: '/app/planner',
          },
          { mod: 'Materials', fact: 'recommenders and the vault', to: '/app/materials' },
          { mod: 'Aid & costs', fact: canView('finance') ? 'costs and scholarships' : 'hidden for you', to: '/app/aid' },
          { mod: 'Profile', fact: 'grades, scores, activities', to: '/app/profile' },
          { mod: 'Notes', fact: 'your board', to: '/app/notes' },
          {
            mod: 'Decisions',
            // #127: a recorded outcome is news; "quiet" only while none is.
            fact: outcomeParts.length
              ? DESK_DECISIONS.counted(outcomeParts)
              : nextWave ? DESK_DECISIONS.quietSoon : DESK_DECISIONS.quietSpring,
            to: '/app/decisions',
          },
          {
            mod: 'People',
            fact: members.length
              ? members.map((m) => shortPerson(m.profile?.name)).filter(Boolean).slice(0, 4).join(' · ')
              : 'just you',
            to: '/app/people',
          },
        ]}
      />

      <p className="brief-foot">
        QUAD v{__APP_VERSION__} · {workspace?.name?.toUpperCase()} · PRINTED FRESH AT EVERY VISIT
      </p>
    </div>
  )
}
