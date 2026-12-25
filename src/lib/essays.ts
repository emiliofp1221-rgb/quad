import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { logActivity, notifyUsers } from './activity'
import { essayFeedbackPath } from './essay-links'
import { wordCount } from './utils'
import type { Comment, Essay, EssayDraft } from './types'

/** Current-cycle Common App personal statement prompts (2025–26). */
export const COMMON_APP_PROMPTS: string[] = [
  'Some students have a background, identity, interest, or talent that is so meaningful they believe their application would be incomplete without it. If this sounds like you, then please share your story.',
  'The lessons we take from obstacles we encounter can be fundamental to later success. Recount a time when you faced a challenge, setback, or failure. How did it affect you, and what did you learn from the experience?',
  'Reflect on a time when you questioned or challenged a belief or idea. What prompted your thinking? What was the outcome?',
  'Reflect on something that someone has done for you that has made you happy or thankful in a surprising way. How has this gratitude affected or motivated you?',
  'Discuss an accomplishment, event, or realization that sparked a period of personal growth and a new understanding of yourself or others.',
  'Describe a topic, idea, or concept you find so engaging that it makes you lose all track of time. Why does it captivate you? What or who do you turn to when you want to learn more?',
  'Share an essay on any topic of your choice. It can be one you’ve already written, one that responds to a different prompt, or one of your own design.',
]

export const ESSAY_STATUS_LABELS: Record<Essay['status'], string> = {
  not_started: 'Not started',
  drafting: 'Drafting',
  in_review: 'In review',
  final: 'Final',
}

export const DRAFT_STATUS_LABELS: Record<EssayDraft['status'], string> = {
  drafting: 'Drafting',
  awaiting_feedback: 'Awaiting feedback',
  feedback_in: 'Feedback in',
  final: 'Final',
}

/**
 * What an essay's row says about it: its current version's label, or its own
 * when it has no version. The database starts every essay's first version at
 * "drafting", so an essay with no words in it keeps its own "Not started" (#225).
 * The words are checked too: switching version right after typing saves them
 * but leaves the essay's status at "not_started".
 */
export function essayStatusLabel(
  essay: Pick<Essay, 'status' | 'content'>,
  version: Pick<EssayDraft, 'status'> | null | undefined,
): string {
  const untouched = essay.status === 'not_started' && version?.status === 'drafting' && !essay.content.trim()
  return version && !untouched ? DRAFT_STATUS_LABELS[version.status] : ESSAY_STATUS_LABELS[essay.status]
}

/** essays.status stays a one-way mirror of the live draft's status. */
export function draftStatusToEssayStatus(s: EssayDraft['status']): Essay['status'] {
  return s === 'final' ? 'final' : s === 'drafting' ? 'drafting' : 'in_review'
}

/** A version's display name: its custom name, or "Version N". */
export function versionLabel(d: EssayDraft): string {
  return d.name?.trim() || `Version ${d.draft_number}`
}

/** Snapshot the current content as a version (called on meaningful saves). */
export async function snapshotVersion(opts: {
  essay: Essay
  userId: string
  label?: string
  content?: string
  draftId?: string | null
  client?: SupabaseClient
}) {
  const content = opts.content ?? opts.essay.content
  await (opts.client ?? supabase).from('essay_versions').insert({
    essay_id: opts.essay.id,
    workspace_id: opts.essay.workspace_id,
    content,
    word_count: wordCount(content),
    saved_by: opts.userId,
    label: opts.label ?? null,
    draft_id: opts.draftId ?? null,
  })
}

/**
 * Anchors reference a quote plus short prefix/suffix for disambiguation.
 * Returns [start, end) of the anchored region in `content`, or null if the
 * text has drifted too far to find it.
 */
export function locateAnchor(
  content: string,
  anchor: { quote: string; prefix?: string; suffix?: string },
): [number, number] | null {
  const { quote, prefix = '', suffix = '' } = anchor
  if (!quote) return null

  // Try full context first, then fall back to the bare quote.
  const full = prefix + quote + suffix
  let idx = full ? content.indexOf(full) : -1
  if (idx >= 0) return [idx + prefix.length, idx + prefix.length + quote.length]

  idx = content.indexOf(quote)
  if (idx >= 0) {
    // If the quote appears multiple times without context, treat as ambiguous
    // only when context existed and failed AND multiple matches exist.
    const second = content.indexOf(quote, idx + 1)
    if (second >= 0 && (prefix || suffix)) return null
    return [idx, idx + quote.length]
  }
  return null
}

export function makeAnchor(content: string, start: number, end: number) {
  return {
    quote: content.slice(start, end),
    prefix: content.slice(Math.max(0, start - 24), start),
    suffix: content.slice(end, end + 24),
  }
}

/** Apply an accepted suggestion; returns the new content or null if it can't anchor. */
export function applySuggestion(content: string, comment: Comment): string | null {
  if (!comment.suggestion || !comment.anchor) return null
  const loc = locateAnchor(content, comment.anchor)
  if (!loc) return null
  return content.slice(0, loc[0]) + comment.suggestion.replacement + content.slice(loc[1])
}

export async function postEssayComment(opts: {
  workspaceId: string
  essay: Essay
  authorId: string
  authorName: string
  body: string
  anchor?: Comment['anchor']
  suggestion?: { original: string; replacement: string } | null
  isPrivate?: boolean
  mentionIds?: string[]
  ownerId: string
  parentId?: string | null
  parentAuthorId?: string | null
  tag?: 'praise' | 'question' | null
  draftId?: string | null
  /** Share-link guests can't write the workspace activity feed — pass false to skip it. */
  logToFeed?: boolean
  client?: SupabaseClient
}) {
  const { error } = await (opts.client ?? supabase).from('comments').insert({
    workspace_id: opts.workspaceId,
    entity_type: 'essay',
    entity_id: opts.essay.id,
    author_id: opts.authorId,
    body: opts.body,
    kind: opts.suggestion ? 'suggestion' : 'comment',
    anchor: opts.anchor ?? null,
    suggestion: opts.suggestion ?? null,
    visibility: opts.isPrivate ? 'private' : 'shared',
    parent_id: opts.parentId ?? null,
    tag: opts.tag ?? null,
    draft_id: opts.draftId ?? null,
  })
  if (error) throw error
  if (!opts.isPrivate) {
    const targets = new Set<string>(opts.mentionIds ?? [])
    targets.add(opts.ownerId)
    if (opts.parentAuthorId) targets.add(opts.parentAuthorId)
    notifyUsers({
      client: opts.client,
      workspaceId: opts.workspaceId,
      actorId: opts.authorId,
      userIds: [...targets],
      kind: opts.suggestion ? 'suggestion' : 'comment',
      title: opts.suggestion
        ? `${opts.authorName} suggested an edit on “${opts.essay.title}”`
        : `${opts.authorName} commented on “${opts.essay.title}”`,
      body: opts.body.length > 90 ? opts.body.slice(0, 90) + '…' : opts.body,
      link: essayFeedbackPath(opts.essay.id),
    })
    if (opts.logToFeed !== false) {
      logActivity({
        client: opts.client,
        workspaceId: opts.workspaceId,
        actorId: opts.authorId,
        verb: opts.suggestion ? 'essay_suggestion' : 'essay_comment',
        entityType: 'essay',
        entityId: opts.essay.id,
        summary: opts.suggestion
          ? `suggested an edit on “${opts.essay.title}”`
          : `left feedback on “${opts.essay.title}”`,
      })
    }
  }
}

/* ------------------------------------------------------------------ *
 * The desk — tonight's picks (v0.27.0)
 *
 * A pick is NEVER a debt. `on_deck_at` is stamped when the student chooses
 * something; anything stamped before today is stale and quietly rejoins the
 * pile. No caller may report unfinished picks from a previous day — see
 * `tests/brief.spec.ts`, which guards that promise.
 * ------------------------------------------------------------------ */

/** Put an essay on tonight's desk. */
export async function putOnDesk(essayId: string): Promise<void> {
  await supabase.from('essays').update({ on_deck_at: new Date().toISOString() }).eq('id', essayId)
}

/** Take it back off. Leaves no trace — that is the point. */
export async function clearFromDesk(essayId: string): Promise<void> {
  await supabase.from('essays').update({ on_deck_at: null }).eq('id', essayId)
}

/**
 * Set — or clear — an essay's optional target date.
 *
 * `due_date` is the OTHER desk column, and it is nothing like `on_deck_at`: a
 * pick is tonight's intention and evaporates at midnight, while this is a date
 * the student chose to be held to, so it does show up on the calendar (as the
 * one `essay` kind in `fetchDatedItems`). What the two share is that both are
 * opt-in. NULL is the norm and the norm must never nag — never bulk-fill this,
 * and never derive it from a school's `round_date`.
 *
 * Members only: `prevent_guest_desk_writes()` raises on an edit-share guest
 * (migration 000035/000036), because `essays_update` is column-agnostic and
 * would otherwise let one set the student's targets. Callers must gate on
 * membership too — this returns the refusal rather than throwing.
 *
 * Returns an error message, or null on success. An RLS-refused UPDATE is not an
 * error: PostgREST filters it to zero rows and hands back `error: null`, so the
 * rows are counted rather than the absence of an error trusted.
 */
export async function setEssayDueDate(
  essayId: string,
  due: string | null,
  client: SupabaseClient = supabase,
): Promise<string | null> {
  const { data, error } = await client
    .from('essays')
    .update({ due_date: due })
    .eq('id', essayId)
    .select('id')
  if (error) return error.message
  if (!data?.length) return 'Not allowed'
  return null
}
