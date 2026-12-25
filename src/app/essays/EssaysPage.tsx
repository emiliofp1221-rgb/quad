import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import { Copy as CopyIcon, Dices, PenLine, Plus, Stamp } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useWorkspace, useTableVersion } from '../../lib/workspace-context'
import {
  DRAFT_STATUS_LABELS, ESSAY_STATUS_LABELS, clearFromDesk, putOnDesk,
} from '../../lib/essays'
import {
  isOpenSupplement, isOpenWriting, onDeckToday, shufflePick, suggestedBatch, waves,
} from '../../lib/brief'
import { cap, plural, spell, UC_COUNT_COPY } from '../../lib/brief-copy'
import { FEEDBACK_COPY } from '../../lib/feedback-copy'
import { openFeedback, openVersionId, unreadFeedback } from '../../lib/feedback'
import { UC_PIQ_CHOOSE, UC_PIQ_WORD_LIMIT, ucCampusFor, ucSchools } from '../../lib/uc'
import { cls, fmtAgo, fmtDate, toDateOnly, wordCount } from '../../lib/utils'
import { EmptyState, useToast } from '../../components/ui'
import { EssayInfoDialog } from './EssayInfoDialog'
import { PERSONAL_STATEMENT_TITLE } from '../../lib/essay-copy'
import type { Comment, Essay, EssayDraft, EssayReview, ListSchool } from '../../lib/types'

type LinkedEntry = { id: string; kind: 'activity' | 'honor'; title: string }

/**
 * Makes a change that removes the pressed button, then moves focus to `next` if the button
 * had it (#212). Focus moves with the change, not after the save, so it never
 * pulls back someone who has moved on.
 */
function removeButton(press: MouseEvent<HTMLElement>, next: HTMLElement | null | undefined, change: () => void) {
  const button = press.currentTarget
  // A click or tap counts itself in `detail`; a key press leaves it at 0. Only a
  // key press scrolls to `next`: a pointer user would lose their place (#235).
  const byPointer = press.detail > 0
  const hadFocus = document.activeElement === button
  flushSync(change)
  if (!hadFocus || !next) return
  next.focus({ preventScroll: byPointer })
  // Enter may still be held down: its repeats must not press `next` too.
  const ignoreRepeat = (k: KeyboardEvent) => {
    if (k.repeat) k.preventDefault()
  }
  next.addEventListener('keydown', ignoreRepeat)
  window.addEventListener('keyup', () => next.removeEventListener('keydown', ignoreRepeat), { once: true })
}

export default function EssaysPage() {
  const { wsId, session, canEdit, members, isSupportingAdult, ownerName } = useWorkspace()
  const version = useTableVersion('essays', 'comments', 'essay_reviews', 'list_schools', 'essay_reads', 'essay_drafts', 'activities_entries')
  const [essays, setEssays] = useState<Essay[]>([])
  const [schools, setSchools] = useState<Map<string, string>>(new Map())
  const [schoolOrder, setSchoolOrder] = useState<Array<{ id: string; name: string }>>([])
  const [comments, setComments] = useState<Comment[]>([])
  const [reviews, setReviews] = useState<EssayReview[]>([])
  const [myReads, setMyReads] = useState<Map<string, string>>(new Map())
  const [draftsById, setDraftsById] = useState<Map<string, EssayDraft>>(new Map())
  const [versionCounts, setVersionCounts] = useState<Map<string, number>>(new Map())
  const [entries, setEntries] = useState<LinkedEntry[]>([])
  const [dialog, setDialog] = useState<{ copyFrom?: Essay; kind?: Essay['kind']; title?: string } | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [schoolList, setSchoolList] = useState<ListSchool[]>([])
  const pickRef = useRef<HTMLButtonElement>(null)
  const toast = useToast()
  const editable = canEdit('essays')

  const load = useCallback(async () => {
    if (!wsId) return
    const uid = session?.user.id
    const [es, ls, cm, rv, rd, dr, ae] = await Promise.all([
      supabase.from('essays').select('*').eq('workspace_id', wsId).order('created_at'),
      supabase.from('list_schools').select('*').eq('workspace_id', wsId).order('position'),
      supabase
        .from('comments')
        .select('id, entity_id, parent_id, draft_id, status, kind, created_at, author_id, visibility')
        .eq('workspace_id', wsId)
        .eq('entity_type', 'essay'),
      supabase.from('essay_reviews').select('*').eq('workspace_id', wsId),
      uid
        ? supabase.from('essay_reads').select('essay_id, last_viewed_at').eq('workspace_id', wsId).eq('user_id', uid)
        : Promise.resolve({ data: [] }),
      supabase.from('essay_drafts').select('*').eq('workspace_id', wsId),
      supabase.from('activities_entries').select('id, kind, title').eq('workspace_id', wsId).order('kind').order('position'),
    ])
    setEssays((es.data as Essay[]) ?? [])
    const schoolRows = (ls.data as ListSchool[]) ?? []
    setSchoolList(schoolRows)
    setSchools(new Map(schoolRows.map((r) => [r.id, r.name])))
    setSchoolOrder(schoolRows.map((r) => ({ id: r.id, name: r.name })))
    setComments((cm.data as Comment[]) ?? [])
    setReviews((rv.data as EssayReview[]) ?? [])
    setMyReads(
      new Map(
        ((rd.data as Array<{ essay_id: string; last_viewed_at: string }>) ?? []).map((r) => [
          r.essay_id,
          r.last_viewed_at,
        ]),
      ),
    )
    const allDrafts = (dr.data as EssayDraft[]) ?? []
    setDraftsById(new Map(allDrafts.map((d) => [d.id, d])))
    const counts = new Map<string, number>()
    for (const d of allDrafts) if (!d.frozen) counts.set(d.essay_id, (counts.get(d.essay_id) ?? 0) + 1)
    setVersionCounts(counts)
    setEntries((ae.data as LinkedEntry[]) ?? [])
    setLoaded(true)
  }, [wsId, session?.user.id])

  useEffect(() => {
    load()
  }, [load, version])

  // Activity/honor drafting essays live in their own section, not the columns.
  const own = useMemo(() => essays.filter((e) => e.activity_entry_id == null), [essays])
  const personal = useMemo(() => own.filter((e) => e.kind === 'personal'), [own])
  /* UC Personal Insight Questions are `kind: 'supplement'` on purpose (so they
     stay in the pile, the desk and the shuffle — see migration 000054), but they
     belong to NO campus, so they must not fall through `supplementGroups` into
     the "Not tied to a school" bucket. Pulled out here and given their own
     section below. */
  const ucPiqs = useMemo(
    () => own.filter((e) => e.uc_piq_number != null)
      .sort((a, b) => (a.uc_piq_number ?? 0) - (b.uc_piq_number ?? 0)),
    [own],
  )
  const supplements = useMemo(
    () => own.filter((e) => e.kind === 'supplement' && e.uc_piq_number == null),
    [own],
  )
  /** The UC campuses on the list — what gates the UC section existing at all. */
  const ucCampuses = useMemo(() => ucSchools(schoolList), [schoolList])
  const otherEssays = useMemo(
    () => own.filter((e) => e.kind !== 'personal' && e.kind !== 'supplement'),
    [own],
  )

  // Supplements gathered per school (in list order), so a school's supplements
  // sit together; anything not tied to a school falls to the end.
  const supplementGroups = useMemo(() => {
    const bySchool = new Map<string, Essay[]>()
    const unlinked: Essay[] = []
    for (const e of supplements) {
      if (e.list_school_id) {
        const arr = bySchool.get(e.list_school_id) ?? []
        arr.push(e)
        bySchool.set(e.list_school_id, arr)
      } else {
        unlinked.push(e)
      }
    }
    const out: Array<{ key: string; name: string; list: Essay[] }> = []
    for (const s of schoolOrder) {
      const list = bySchool.get(s.id)
      if (list?.length) {
        out.push({ key: s.id, name: s.name, list })
        bySchool.delete(s.id)
      }
    }
    for (const [sid, list] of bySchool) out.push({ key: sid, name: schools.get(sid) ?? 'Other school', list })
    if (unlinked.length) out.push({ key: '__none__', name: 'Not tied to a school', list: unlinked })
    return out
  }, [supplements, schoolOrder, schools])

  // Only break the supplements into per-school groups once there's a real school
  // to group under — a lone "not tied to a school" bucket stays flat.
  const groupSupplements =
    supplementGroups.length > 1 ||
    (supplementGroups.length === 1 && supplementGroups[0].key !== '__none__')

  // One card per activity/honor that has drafting essays, keeping the entry's
  // current name (the essay title can drift after a rename).
  const linkedGroups = useMemo(() => {
    const byEntry = new Map<string, Essay[]>()
    for (const e of essays) {
      if (!e.activity_entry_id) continue
      if (!byEntry.has(e.activity_entry_id)) byEntry.set(e.activity_entry_id, [])
      byEntry.get(e.activity_entry_id)!.push(e)
    }
    return entries
      .map((entry) => ({ entry, essays: byEntry.get(entry.id) ?? [] }))
      .filter((g) => g.essays.length > 0)
  }, [essays, entries])



  /* ---------------- the pile + the picker ----------------
     Emilio's design: name the pile out loud, suggest a batch sized by the time
     left, and hand the choice back. A pick is never a debt — the desk clears
     itself at midnight and nothing anywhere reports what went unfinished. */

  /* TWO DEFINITIONS OF "SUPPLEMENT" LIVE ON THIS PAGE AND THE ASYMMETRY IS
     DELIBERATE. `openSupps` is the PILE's pool and deliberately still INCLUDES
     UC PIQs — `isOpenSupplement()` matches on `kind`, a PIQ is UC's supplemental
     writing, and dropping them would take them out of the pile count, the desk
     shuffle and `shufflePick()`. The `supplements` bucket above EXCLUDES them
     because they render in their own section. So the Supplements section header
     must count opens within its own bucket (see `openInSupplements` below) —
     using `openSupps.length` there claims more open rows than the section shows.
     Do not "fix" these to agree. */
  const openSupps = useMemo(() => essays.filter(isOpenSupplement), [essays])
  const openInSupplements = useMemo(() => supplements.filter(isOpenSupplement).length, [supplements])
  const onDesk = useMemo(() => onDeckToday(essays), [essays])
  const nextWave = useMemo(() => waves(schoolList, new Date())[0], [schoolList])
  const batch = suggestedBatch(openSupps.length, nextWave?.daysAway ?? null)
  const shorties = openSupps.filter((e) => (e.word_limit ?? 500) <= 200).length

  async function pickForMe() {
    const e = shufflePick(essays, schoolList)
    if (!e) {
      toast('Everything open is already on the desk.')
      return
    }
    setEssays((list) => list.map((x) => (x.id === e.id ? { ...x, on_deck_at: new Date().toISOString() } : x)))
    await putOnDesk(e.id)
    toast(`Tonight: ${e.title}${e.word_limit ? ` — ${e.word_limit} words` : ''}.`)
  }

  async function takeOff(e: Essay, press: MouseEvent<HTMLElement>) {
    removeButton(press, pickRef.current, () =>
      setEssays((list) => list.map((x) => (x.id === e.id ? { ...x, on_deck_at: null } : x))),
    )
    await clearFromDesk(e.id)
    toast('Back in the pile — nothing recorded.')
  }

  async function putOn(e: Essay, press: MouseEvent<HTMLElement>) {
    // The title, not Adapt: UC questions have no Adapt button.
    const title = press.currentTarget.closest('.row')?.querySelector<HTMLElement>('.essay-row-title')
    removeButton(press, title, () =>
      setEssays((list) => list.map((x) => (x.id === e.id ? { ...x, on_deck_at: new Date().toISOString() } : x))),
    )
    await putOnDesk(e.id)
    toast(`${e.title} is on tonight's desk.`)
  }

  /** Open feedback on the version this essay opens on: the Feedback rail's own count (#136). */
  function openFeedbackOn(e: Essay): number {
    const drafts = [...draftsById.values()].filter((d) => d.essay_id === e.id)
    const draftId = openVersionId(e.active_draft_id, drafts)
    return openFeedback(
      comments.filter((c) => c.entity_id === e.id),
      { draftId, userId: session?.user.id },
    ).length
  }

  /* Called as a function, never as <EssayRow/>: a component declared in here is a
     new type on every render, so React would rebuild every row and drop focus (#212). */
  function essayRow(e: Essay) {
    const words = wordCount(e.content)
    const over = e.word_limit != null && words > e.word_limit
    const uid = session?.user.id
    const lastViewed = myReads.get(e.id)
    const mine = comments.filter((c) => c.entity_id === e.id)
    // #136: the same scopes the essay's Feedback rail uses, so the number here
    // is the number the student finds there.
    const unread = unreadFeedback(mine, { userId: uid, lastViewed }).length
    const open = openFeedbackOn(e)
    const revs = reviews.filter((r) => r.essay_id === e.id).length
    const vc = versionCounts.get(e.id) ?? 0
    const active = e.active_draft_id ? draftsById.get(e.active_draft_id) : undefined
    const deckToday = onDesk.some((d) => d.id === e.id)
    const late = !!e.due_date && e.due_date < toDateOnly(new Date()) && e.status !== 'final'
    const st = active ? DRAFT_STATUS_LABELS[active.status] : ESSAY_STATUS_LABELS[e.status]
    const tone =
      e.status === 'final' ? 'tag-ivy'
        : e.status === 'in_review' ? 'tag-sky'
          : e.status === 'drafting' ? 'tag-sun'
            : 'tag-line'

    return (
      <div key={e.id} className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) 112px 224px' }}>
        <span style={{ minWidth: 0 }}>
          <Link to={`/app/essays/${e.id}`} className="essay-row-title">
            <strong>{e.title}</strong>
          </Link>
          {deckToday && <span className="tag tag-clay" style={{ marginLeft: 8 }}>on the desk</span>}
          {/* Only the essays the student dated themselves say anything here —
              a blank due date is the norm and never appears as an empty slot.
              Set it in the essay itself; it shows up on the Planner too. */}
          {e.due_date && (
            <span className={cls('rsub essay-due', late && 'warn')}>due {fmtDate(e.due_date, false)}</span>
          )}
          {unread > 0 ? (
            <span className="rsub unread-dot">{FEEDBACK_COPY.listNew(unread)}</span>
          ) : open > 0 ? (
            <span className="rsub">{FEEDBACK_COPY.listWaiting(open)}</span>
          ) : null}
          {revs > 0 && (
            <span className="rsub" style={{ color: 'var(--ivy-600)' }}>
              <Stamp className="inline-icon" style={{ width: 11, height: 11, verticalAlign: '-1px' }} /> signed off
            </span>
          )}
        </span>
        <span className="essay-counts">
          <span className={cls('meta', over && 'warn')}>
            {words}
            {e.word_limit ? ` / ${e.word_limit}` : ''}
          </span>
          {/* Kept when empty: on a phone it is a flex item, and dropping it shifts the row. */}
          <span className="meta">{vc > 1 ? `${spell(vc)} versions` : ''}</span>
        </span>
        <span className="essay-actions">
          {/* isOpenWriting, not isOpenSupplement: the desk takes any unfinished
              piece. A student whose only live draft was the personal statement
              could not put it on tonight's desk at all. */}
          {editable && isOpenWriting(e) && !deckToday && (
            <button className="linkish desk-add" onClick={(ev) => putOn(e, ev)} data-tip="Put on tonight's desk">
              + desk
            </button>
          )}
          {/* No Adapt on a UC PIQ: it is already shared with every UC campus,
              so "adapt for another school" has nothing to mean. (The copy would
              also be a plain supplement — `fields()` never carries
              `uc_piq_number` — which is right, but not what the button says.) */}
          {editable && e.uc_piq_number == null && (
            <button
              className="btn-icon essay-reuse"
              aria-label={`Adapt ${e.title} for another school`}
              data-tip="Adapt / reuse"
              onClick={() => setDialog({ copyFrom: e })}
            >
              <CopyIcon />
            </button>
          )}
          <span className={`tag ${tone}`}>{st}</span>
        </span>
      </div>
    )
  }

  /* ---------------- UC Personal Insight Questions ----------------
     GATED ON A UC BEING ON THE LIST (Emilio, 2026-07-30): a student
     who is not applying to UC must never see this. The second clause
     is not a way in — `ucPiqs` can only be non-empty if a UC was on
     the list when they were written — it keeps that writing REACHABLE
     if every UC is later removed from the list. Hiding drafted essays
     is not something a school-list edit should be able to do.
     Rendered on the empty page too (#103): with no essays yet, this
     is the way into the PIQs, which are the essays due first. */
  const ucSection = (ucCampuses.length > 0 || ucPiqs.length > 0) && (
    <section className="sec">
      <div className="rule-head">
        <span>UC Personal Insight Questions</span>
        <span className="quiet">
          {ucPiqs.length} OF {UC_PIQ_CHOOSE} CHOSEN · {UC_PIQ_WORD_LIMIT} WORDS EACH
        </span>
      </div>
      <div className="uc-banner">
        <span className="uc-banner-mark">UC</span>
        <div>
          <p>
            One application, every campus. These answers go to{' '}
            <strong>{UC_COUNT_COPY.onYourList(ucCampuses.length)}</strong>{' '}
            — you write them once.
          </p>
          {ucCampuses.length > 0 && (
            <div className="uc-campuses">
              {ucCampuses.map((s) => (
                <Link key={s.id} to={`/app/schools/${s.id}`} className="tag tag-ivy">
                  {ucCampusFor(s)?.short ?? s.name}
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
      {ucPiqs.length > 0 && (
        <div className="rows" style={{ marginTop: 16 }}>
          {ucPiqs.map(essayRow)}
        </div>
      )}
      {editable && (
        <div className="act" style={{ marginTop: 12 }}>
          <Link className="linkish" to="/app/essays/uc">
            {ucPiqs.length === 0
              ? 'Choose your four questions →'
              : ucPiqs.length < UC_PIQ_CHOOSE
                ? `Choose ${spell(UC_PIQ_CHOOSE - ucPiqs.length)} more →`
                : 'All eight questions →'}
          </Link>
        </div>
      )}
    </section>
  )

  return (
    <div className="psheet page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">Essays</h1>
          <p className="ph-sub">
            Every piece of writing in one place —{' '}
            {isSupportingAdult
              ? `the long one, the short ones, and the ones nobody warns ${ownerName ?? 'them'} about.`
              : 'the long one, the short ones, and the ones nobody warns you about.'}
          </p>
        </div>
        {editable && (
          <div className="ph-actions">
            <button className="linkish" onClick={() => setDialog({})}>
              <Plus className="inline-icon" style={{ width: 13, height: 13, verticalAlign: '-2px' }} /> New essay
            </button>
          </div>
        )}
      </div>

      {loaded && essays.length === 0 ? (
        <>
          <EmptyState
            icon={<PenLine />}
            title="No essays yet"
            action={
              editable ? (
                <button className="btn btn-accent" onClick={() => setDialog({ kind: 'personal', title: PERSONAL_STATEMENT_TITLE })}>
                  <Plus /> {isSupportingAdult ? 'Start the personal statement' : 'Start your personal statement'}
                </button>
              ) : undefined
            }
          >
            Track the Common App personal statement and every supplement. Reviewers can
            comment inline, suggest edits, and sign off — {isSupportingAdult ? 'their words stay theirs' : 'your words stay yours'}.
          </EmptyState>
          {ucSection}
        </>
      ) : (
        <>
          {/* The pile. Forty supplements is a sentence, not a wall. */}
          {editable && openSupps.length > 0 && (
            <div className="pile">
              <p className="pile-line">
                <strong>
                  {cap(plural(openSupps.length, 'supplement'))} {openSupps.length === 1 ? 'is' : 'are'} open
                </strong>
                {nextWave ? ` before ${nextWave.label}` : ''}.{' '}
                {shorties > 0 && (
                  <>
                    {cap(spell(shorties))} of them {shorties === 1 ? 'is' : 'are'} 200 words or fewer — that's an
                    evening, not a season.{' '}
                  </>
                )}
                Pick {batch === 1 ? 'one' : `${spell(batch)} or so`} for tonight.
              </p>
              <div className="pile-acts">
                <button ref={pickRef} className="btn btn-accent" onClick={pickForMe}>
                  <Dices /> Pick one for me
                </button>
                <span className="quiet">TONIGHT'S PICKS CLEAR AT MIDNIGHT — NOTHING CARRIES OVER</span>
              </div>
              <div className="desk">
                {onDesk.length === 0 ? (
                  <p className="desk-empty">
                    The desk is empty. Pick something from the list below, or let Quad pick — it
                    will hand you a short one.
                  </p>
                ) : (
                  onDesk.map((e) => (
                    <div className="desk-item" key={e.id}>
                      <span className="tag tag-clay">tonight</span>
                      <span>
                        <Link to={`/app/essays/${e.id}`}>
                          <strong>{e.title}</strong>
                        </Link>
                        <span className="rsub">
                          {/* A PIQ has no `list_school_id` by design, so without
                              this it would read as a bare "350 words". */}
                          {[
                            e.uc_piq_number != null
                              ? 'University of California'
                              : e.list_school_id ? schools.get(e.list_school_id) : null,
                            e.word_limit ? `${e.word_limit} words` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                      <button className="off linkish" onClick={(ev) => takeOff(e, ev)}>
                        put back
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {personal.length > 0 && (
            <section className="sec">
              <div className="rule-head">
                <span>The long one</span>
              </div>
              <div className="rows">
                {personal.map(essayRow)}
              </div>
            </section>
          )}

          {ucSection}

          {supplements.length > 0 && (
            <section className="sec">
              <div className="rule-head">
                <span>Supplements</span>
                <span className="quiet">
                  {supplements.length} TOTAL · {openInSupplements} OPEN
                </span>
              </div>
              {groupSupplements ? (
                supplementGroups.map((g) => (
                  <div key={g.key} style={{ marginTop: 18 }}>
                    <div className="quiet" style={{ paddingBottom: 6 }}>{g.name}</div>
                    <div className="rows plain">
                      {g.list.map(essayRow)}
                    </div>
                  </div>
                ))
              ) : (
                <div className="rows">
                  {supplements.map(essayRow)}
                </div>
              )}
            </section>
          )}

          {otherEssays.length > 0 && (
            <section className="sec">
              <div className="rule-head">
                <span>Scholarship &amp; other</span>
              </div>
              <div className="rows">
                {otherEssays.map(essayRow)}
              </div>
            </section>
          )}
        </>
      )}

      {linkedGroups.length > 0 && (
        <section className="sec">
          <div className="rule-head">
            <span>Activities &amp; honors</span>
            <span className="quiet">DRAFTED LIKE ESSAYS, FILED WITH THE ENTRY</span>
          </div>
          <div className="rows">
            {linkedGroups.map(({ entry, essays: list }) => {
              const words = list.reduce((sum, e) => sum + wordCount(e.content), 0)
              // The hub shows every essay of the entry, so this is the sum of their rails.
              const open = list.reduce((sum, e) => sum + openFeedbackOn(e), 0)
              const lastEdited = list.map((e) => e.last_edited_at).filter(Boolean).sort().pop() as string | undefined
              return (
                <Link
                  key={entry.id}
                  to={`/app/essays/activity/${entry.id}`}
                  className="row hoverable"
                  style={{ gridTemplateColumns: 'minmax(0,1fr) 110px 96px 92px' }}
                >
                  <span>
                    <strong>{entry.title || 'Untitled'}</strong>
                    <span className="rsub">Position &amp; description</span>
                    {open > 0 && <span className="rsub">{FEEDBACK_COPY.listWaiting(open)}</span>}
                  </span>
                  <span className="meta">{words} words</span>
                  <span className="meta">{lastEdited ? fmtAgo(lastEdited) : ''}</span>
                  <span style={{ textAlign: 'right' }}>
                    <span className="tag tag-stone">
                      {entry.kind === 'honor' ? 'honor' : 'activity'}
                    </span>
                  </span>
                </Link>
              )
            })}
          </div>
        </section>
      )}

      {members.length === 1 && essays.length > 0 && (
        <p className="note-line" style={{ marginTop: 34 }}>
          Writing alone? <Link to="/app/people">Invite a reviewer</Link> — parents and
          counselors can leave inline feedback without touching {isSupportingAdult ? (ownerName ? `${ownerName}’s` : 'their') : 'your'} draft.
        </p>
      )}

      {dialog && (
        <EssayInfoDialog
          copyFrom={dialog.copyFrom}
          defaultKind={dialog.kind}
          defaultTitle={dialog.title}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  )
}
