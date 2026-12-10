import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from './supabase'
import type { ActivityRow } from './types'

/**
 * Fire-and-forget helpers for the activity feed and notifications.
 * Failures are logged, never thrown — feed writes must not break the action.
 * Pass `client` when acting from the guest surface (its own auth session).
 */

export function logActivity(opts: {
  workspaceId: string
  actorId: string
  verb: string
  summary: string
  entityType?: string
  entityId?: string
  meta?: Record<string, unknown>
  client?: SupabaseClient
}) {
  ;(opts.client ?? supabase)
    .from('activity')
    .insert({
      workspace_id: opts.workspaceId,
      actor_id: opts.actorId,
      verb: opts.verb,
      summary: opts.summary,
      entity_type: opts.entityType ?? null,
      entity_id: opts.entityId ?? null,
      meta: opts.meta ?? {},
    })
    .then(({ error }) => {
      if (error) console.warn('activity insert failed', error.message)
    })
}

export function notifyUsers(opts: {
  workspaceId: string
  actorId: string
  /** Nullish entries are dropped — e.g. the author of a comment who has since
   *  deleted their account, who no longer exists to notify. */
  userIds: Array<string | null | undefined>
  kind: string
  title: string
  body?: string
  link?: string
  client?: SupabaseClient
}) {
  const targets = [...new Set(opts.userIds)].filter(
    (id): id is string => !!id && id !== opts.actorId,
  )
  if (targets.length === 0) return
  ;(opts.client ?? supabase)
    .from('notifications')
    .insert(
      targets.map((user_id) => ({
        user_id,
        workspace_id: opts.workspaceId,
        actor_id: opts.actorId,
        kind: opts.kind,
        title: opts.title,
        body: opts.body ?? null,
        link: opts.link ?? null,
      })),
    )
    .then(({ error }) => {
      if (error) console.warn('notification insert failed', error.message)
    })
}

// ---------- feed compression ----------
// A run of the same actor doing the same thing several times in a day is noise
// in the feed. We collapse each such run into one summarized row ("added 5
// schools") instead of five near-identical lines. Milestone verbs (a commit)
// deliberately return null so each keeps its own row.

/** Plural, actor-less phrasing for a run of `n` same-verb activities in one day,
 *  matching the singular summaries logged at each call site. `null` = never
 *  compress this verb (every occurrence deserves its own line). */
function compressedPhrase(verb: string, n: number): string | null {
  switch (verb) {
    case 'school_added':
      return `added ${n} schools to the list`
    case 'school_removed':
      return `removed ${n} schools from the list`
    case 'school_updated':
      return `updated ${n} schools`
    case 'school_suggested':
      return `suggested ${n} schools`
    case 'school_categorized':
      return `re-categorized ${n} schools`
    case 'task_added':
      return `added ${n} tasks`
    case 'task_done':
      return `finished ${n} tasks`
    case 'event_added':
      return `added ${n} events to the calendar`
    case 'event_removed':
      return `removed ${n} events from the calendar`
    case 'essay_added':
      return `added ${n} essays`
    case 'essay_reviewed':
      return `reviewed ${n} essays`
    case 'essay_removed':
      return `deleted ${n} essays`
    case 'essay_comment':
      return `left feedback on ${n} essays`
    case 'essay_suggestion':
      return `suggested edits on ${n} essays`
    case 'commented':
      return `left ${n} comments`
    case 'scholarship_added':
      return `added ${n} scholarships`
    case 'scholarship_won':
      return `won ${n} scholarships 🎉`
    case 'doc_added':
      return `added ${n} files to the vault`
    case 'rec_submitted':
      return `logged ${n} recommendation submissions`
    case 'invite_created':
      return `created ${n} invites`
    case 'perms_changed':
      return `updated ${n} access settings`
    case 'brag_submitted':
      return `completed ${n} brag sheets`
    case 'accepted':
      return `got into ${n} schools 🎉`
    default:
      // Unknown or milestone verbs (committed / uncommitted): show individually.
      return null
  }
}

/** Local-calendar-day bucket for grouping ("in one day"). */
function dayKey(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

export interface FeedGroup {
  /** Stable React key — the id of the run's newest row. */
  key: string
  actorId: string | null
  /** Newest timestamp in the run, for "x ago". */
  createdAt: string
  /** How many raw rows this represents (1 when not compressed). */
  count: number
  /** Single row's summary, or the compressed phrase when count > 1. */
  summary: string
  compressed: boolean
}

/**
 * Collapse consecutive runs of the same actor + verb on the same calendar day
 * into one summarized row. `rows` MUST be sorted newest-first (as the feed
 * queries return them); non-adjacent runs are left separate so ordering holds.
 */
export function groupActivityFeed(rows: ActivityRow[]): FeedGroup[] {
  const out: FeedGroup[] = []
  let i = 0
  while (i < rows.length) {
    const head = rows[i]
    const day = dayKey(head.created_at)
    let j = i + 1
    while (
      j < rows.length &&
      rows[j].actor_id === head.actor_id &&
      rows[j].verb === head.verb &&
      dayKey(rows[j].created_at) === day
    ) {
      j++
    }
    const count = j - i
    const phrase = count > 1 ? compressedPhrase(head.verb, count) : null
    if (phrase) {
      out.push({
        key: head.id,
        actorId: head.actor_id,
        createdAt: head.created_at,
        count,
        summary: phrase,
        compressed: true,
      })
    } else {
      for (let k = i; k < j; k++) {
        out.push({
          key: rows[k].id,
          actorId: rows[k].actor_id,
          createdAt: rows[k].created_at,
          count: 1,
          summary: rows[k].summary,
          compressed: false,
        })
      }
    }
    i = j
  }
  return out
}

/** Extract @mentions ("@First Last" matched against member names) from a comment body. */
export function extractMentions(
  body: string,
  members: Array<{ user_id: string; name: string }>,
): string[] {
  const ids: string[] = []
  for (const m of members) {
    if (body.toLowerCase().includes(`@${m.name.toLowerCase()}`)) ids.push(m.user_id)
  }
  return ids
}
