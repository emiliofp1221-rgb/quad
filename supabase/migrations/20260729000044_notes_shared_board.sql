-- The whiteboard becomes a shared workspace surface (Emilio, 2026-07-29).
--
-- Migration 000024 made `notes` a deliberate departure from every other module:
-- a row was OWNED by author_id and PRIVATE until `shared = true`, so `view` on
-- the notes module never exposed a private row. 000034 copied that model onto
-- note_clusters. Both are reversed here. There is now ONE board per workspace
-- that everybody can see and everybody but an Observer can write on — no hidden
-- notes, and the same board on every account.
--
-- The role matrix: owner / supporter / advisor / teacher -> edit, viewer -> view.
-- Observer (`viewer`) keeps its one defining property — strictly read-only on
-- every module — and is the ONLY role that cannot write to the board.
--
-- Current state being replaced is NOT 000024's text: notes_insert/notes_update
-- were hardened by 000029 (MED-4) and the cluster pair by 000037, both moving
-- from a bare `is_member` to `can_view(...,'notes')` on the grounds that
-- `viewer`/`teacher` had notes='none' and a read-only role must not perform a
-- workspace-visible write. **That is why the insert gate below is can_edit, not
-- can_view.** Observer now HAS view on notes, so re-using 000029's can_view gate
-- would silently reinstate exactly the hole 000029 and 000037 each closed once.
-- The write gate has to move with the matrix, or the matrix moves the hole back.
--
-- Five consequences, all deliberate:
--
--   * `notes.shared` / `note_clusters.shared` stop being consulted by anything.
--     The columns and every stored value STAY (the additive-only rule): they are
--     the record of what people chose under the old model. Logged in RETIRED.md.
--     Nothing is back-filled — the 48 existing `shared = false` notes are
--     visible to their workspace now because the policies no longer read the
--     column, not because anyone rewrote the data.
--
--   * SELECT widens from "mine, plus shared ones I can view" to "anything in a
--     workspace whose notes I can view". This is the change in one line.
--
--   * INSERT tightens for Observer and widens for nobody: can_view -> can_edit.
--     See the paragraph above — this is the load-bearing half of the migration.
--
--   * UPDATE widens to any notes-editor, on anyone's note — that is the point of
--     "people can add and edit it". The author-with-view path is gone; an editor
--     no longer needs the note to be `shared` first.
--
--   * DELETE widens by exactly one actor: the author, or the workspace owner.
--     It follows chat message deletion (000033), not edit — the ask was that
--     everyone can add and edit, not that everyone can delete a student's note.
--     This also settles the residual 000037 noted in passing: a cluster someone
--     else left on a student's board was author-only to delete, so "one the
--     student cannot remove". The student owns the workspace, so now they can.
--
-- The rehome guards matter MORE after this, not less. SECURITY.md's relocation
-- class is usually about a self-ownership disjunct, and these policies no longer
-- have one — but `using` sees the OLD row and `with check` sees the NEW one, so
-- without the trigger a counselor who is a notes-editor in two workspaces could
-- move one student's note onto another student's board. The triggers also pin
-- author_id, so an editor cannot re-attribute someone else's note to themselves.
-- Both are unchanged from 000024/000034 and are load-bearing here.

-- ---------- notes module: every role but Observer can write ----------
-- Re-create the whole function (as 000013 / 000014 / 000024 did) so the pinned
-- search_path from migration 000020 survives — a bare create-or-replace drops it.
create or replace function public.default_perm(r text, module text)
returns text
language sql
immutable
set search_path = public
as $$
  select case r
    when 'owner' then 'edit'
    when 'supporter' then case module
      when 'profile' then 'view'
      when 'docs' then 'view'
      when 'notes' then 'edit'      -- shared board (000044); was 'view'
      else 'comment' end
    when 'advisor' then case module
      when 'finance' then 'none'
      when 'profile' then 'view'
      when 'decisions' then 'view'
      when 'docs' then 'view'
      when 'notes' then 'edit'      -- shared board (000044); was 'view'
      else 'comment' end
    when 'teacher' then case module
      when 'finance' then 'none'
      when 'docs' then 'none'
      when 'notes' then 'edit'      -- shared board (000044); was 'none'
      when 'essays' then 'comment'
      else 'view' end
    when 'viewer' then case module
      when 'finance' then 'none'
      when 'docs' then 'none'
      when 'notes' then 'view'      -- sees the board, cannot write (000044); was 'none'
      else 'view' end
    else 'none' end;
$$;

-- ---------- notes RLS: one board per workspace ----------

-- Read: anyone with view+ on the module. The author disjunct survives only for
-- the hand-override case — an owner can set a member's notes perm to 'none' via
-- workspace_members.perms, and your own writing should stay yours to read.
drop policy if exists "notes_select" on public.notes;
create policy "notes_select" on public.notes for select using (
  can_view(workspace_id, 'notes')
  or author_id = auth.uid()
);

-- Insert: a notes-EDITOR, as themselves (author_id stays spoof-proof). can_edit,
-- not can_view — an Observer has view now, and must still not write.
drop policy if exists "notes_insert" on public.notes;
create policy "notes_insert" on public.notes for insert with check (
  author_id = auth.uid() and can_edit(workspace_id, 'notes')
);

-- Update: any notes-editor, on any note in the workspace. Both clauses are the
-- same check, so an editor cannot push a row out of a workspace they can edit;
-- notes_no_rehome then pins workspace_id + author_id (see the header).
drop policy if exists "notes_update" on public.notes;
create policy "notes_update" on public.notes for update
  using (can_edit(workspace_id, 'notes'))
  with check (can_edit(workspace_id, 'notes'));

-- Delete: the author, or the workspace owner (mirrors chat, migration 000033).
drop policy if exists "notes_delete" on public.notes;
create policy "notes_delete" on public.notes for delete using (
  author_id = auth.uid() or is_owner(workspace_id)
);

-- ---------- note_clusters RLS: the same four, mirrored ----------
-- Clusters were a deliberate copy of the notes model, so they move with it. The
-- copy is what let 000034 reinstate a hole 000029 had already closed; keeping the
-- two tables literally identical here is the cheapest defence against a repeat.

drop policy if exists "note_clusters_select" on public.note_clusters;
create policy "note_clusters_select" on public.note_clusters for select using (
  can_view(workspace_id, 'notes')
  or author_id = auth.uid()
);

drop policy if exists "note_clusters_insert" on public.note_clusters;
create policy "note_clusters_insert" on public.note_clusters for insert with check (
  author_id = auth.uid() and can_edit(workspace_id, 'notes')
);

drop policy if exists "note_clusters_update" on public.note_clusters;
create policy "note_clusters_update" on public.note_clusters for update
  using (can_edit(workspace_id, 'notes'))
  with check (can_edit(workspace_id, 'notes'));

drop policy if exists "note_clusters_delete" on public.note_clusters;
create policy "note_clusters_delete" on public.note_clusters for delete using (
  author_id = auth.uid() or is_owner(workspace_id)
);

-- No new functions, so no grants change: can_view / can_edit / is_owner are the
-- existing SECURITY DEFINER helpers and default_perm keeps its own ACL.
