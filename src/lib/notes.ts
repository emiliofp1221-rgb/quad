import { supabase } from './supabase'

/**
 * Notes (the whiteboard). Color-coded post-it notes on a workspace: ONE shared
 * board that every member sees and every role but Observer can write on
 * (migration 000044 — it was private-until-shared before that).
 * Thin fetch/mutate helpers over the `notes` table — no business logic here.
 * Not a Yjs doc: `body` is plain text written directly (see migration 000024).
 */

export type NoteTopic = 'essay' | 'research' | 'ask' | 'todo' | 'visit' | 'note'

export interface ChecklistItem {
  id: string
  text: string
  done: boolean
}

export interface Note {
  id: string
  workspace_id: string
  author_id: string
  topic: NoteTopic
  title: string
  body: string
  checklist: ChecklistItem[]
  color: string | null
  x: number
  y: number
  rotation: number
  z: number
  /** DORMANT since migration 000044 — no policy or view reads it. See RETIRED.md. */
  shared: boolean
  link_type: 'school' | 'essay' | null
  link_id: string | null
  // Cluster membership (migration 000034). null = a loose note on the main board.
  // cluster_x/cluster_y are the position INSIDE the cluster's room, distinct from
  // x/y (the loose board position).
  cluster_id: string | null
  cluster_x: number
  cluster_y: number
  created_at: string
  updated_at: string
}

/**
 * A cluster: a named stack of notes on the whiteboard (migration 000034). Same
 * model as a note — workspace-wide since 000044. A note points at one via
 * `cluster_id`; on the board a cluster renders as a stack, and opening it reveals
 * a board-inside-the-board holding its notes.
 */
export interface NoteCluster {
  id: string
  workspace_id: string
  author_id: string
  name: string
  x: number
  y: number
  z: number
  /** DORMANT since migration 000044 — no policy or view reads it. See RETIRED.md. */
  shared: boolean
  created_at: string
  updated_at: string
}

/** Fixed display order for the six preset topics. */
export const TOPIC_ORDER: NoteTopic[] = ['essay', 'research', 'ask', 'todo', 'visit', 'note']

/**
 * Optional per-note color override. When a note's `color` is one of these keys
 * the post-it uses that palette instead of the one its topic implies; when it's
 * null the color follows the topic. Same six DS hues, decoupled from the topic
 * so a note can be tagged one thing and colored another. Rendered via the
 * `.note-color-<key>` classes in app.css.
 */
export type NoteColor = 'sun' | 'sky' | 'plum' | 'clay' | 'ivy' | 'stone'
export const NOTE_COLORS: { key: NoteColor; label: string }[] = [
  { key: 'sun', label: 'Gold' },
  { key: 'sky', label: 'Blue' },
  { key: 'plum', label: 'Plum' },
  { key: 'clay', label: 'Clay' },
  { key: 'ivy', label: 'Green' },
  { key: 'stone', label: 'Gray' },
]

/** The palette class a post-it / note-space wears: an explicit color wins over topic. */
export function paletteClass(note: Pick<Note, 'color' | 'topic'>): string {
  return note.color ? `note-color-${note.color}` : `topic-${note.topic}`
}

/**
 * Preset topics. Colors are NOT carried here — they derive from the topic key
 * via the `.topic-<key>` classes in app.css (per the DS no-inline-styles rule),
 * which set --note-tint / --note-accent / --note-dot. Keep this the label lookup.
 */
export const TOPICS: Record<NoteTopic, { label: string }> = {
  essay: { label: 'Essay ideas' },
  research: { label: 'Research' },
  ask: { label: 'Ask counselor' },
  todo: { label: 'To-do' },
  visit: { label: 'Visit vibes' },
  note: { label: 'Note' },
}

export async function fetchNotes(wsId: string): Promise<Note[]> {
  const { data } = await supabase
    .from('notes')
    .select('*')
    .eq('workspace_id', wsId)
    .order('updated_at', { ascending: false })
  return (data as Note[]) ?? []
}

/** Create a note authored by the current user. RLS forbids spoofing author_id. */
export async function createNote(wsId: string, patch: Partial<Note> = {}): Promise<Note> {
  const { data: sess } = await supabase.auth.getSession()
  const authorId = sess.session?.user.id
  if (!authorId) throw new Error('not signed in')
  const { data, error } = await supabase
    .from('notes')
    .insert({ workspace_id: wsId, author_id: authorId, ...patch })
    .select()
    .single()
  if (error) throw error
  return data as Note
}

export async function updateNote(id: string, patch: Partial<Note>): Promise<void> {
  await supabase.from('notes').update(patch).eq('id', id)
}

/** Board drags call this — the caller debounces so a drag is one write, not fifty. */
export async function updateNotePosition(id: string, x: number, y: number, z?: number): Promise<void> {
  const patch: Partial<Note> = { x, y }
  if (z != null) patch.z = z
  await supabase.from('notes').update(patch).eq('id', id)
}

export async function deleteNote(id: string): Promise<void> {
  await supabase.from('notes').delete().eq('id', id)
}

/** A short, collision-resistant id for a new checklist row (no crypto needed). */
export function newChecklistId(): string {
  return Math.random().toString(36).slice(2, 10)
}

/* ---------------- clusters (migration 000034) ---------------- */

export async function fetchClusters(wsId: string): Promise<NoteCluster[]> {
  const { data } = await supabase
    .from('note_clusters')
    .select('*')
    .eq('workspace_id', wsId)
    .order('created_at', { ascending: true })
  return (data as NoteCluster[]) ?? []
}

/** Create a cluster authored by the current user. RLS forbids spoofing author_id. */
export async function createCluster(
  wsId: string,
  patch: Partial<NoteCluster> = {},
): Promise<NoteCluster> {
  const { data: sess } = await supabase.auth.getSession()
  const authorId = sess.session?.user.id
  if (!authorId) throw new Error('not signed in')
  const { data, error } = await supabase
    .from('note_clusters')
    .insert({ workspace_id: wsId, author_id: authorId, ...patch })
    .select()
    .single()
  if (error) throw error
  return data as NoteCluster
}

export async function updateCluster(id: string, patch: Partial<NoteCluster>): Promise<void> {
  await supabase.from('note_clusters').update(patch).eq('id', id)
}

/** Delete a cluster; the FK's `on delete set null` spills its notes back loose. */
export async function deleteCluster(id: string): Promise<void> {
  await supabase.from('note_clusters').delete().eq('id', id)
}
