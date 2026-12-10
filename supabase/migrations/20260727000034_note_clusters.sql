-- Note clusters (v0.26.0): named stacks of post-it notes on the whiteboard.
-- A cluster is a container a note can be "clipped" into; on the board it renders
-- as a stack, and opening it reveals a board-inside-the-board holding its notes.
--
-- Ownership mirrors `notes` exactly (migration 000024): a cluster is OWNED by
-- author_id and PRIVATE until shared. `view` on the notes module never exposes a
-- private cluster — only ones their author chose to share. The whole model is the
-- notes model, so the RLS/trigger/realtime shape below is a deliberate copy.

-- ---------- the note_clusters table ----------
create table public.note_clusters (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  author_id    uuid not null references public.profiles (id) on delete cascade,
  name         text not null default '',
  x            real not null default 60,             -- board position of the stack
  y            real not null default 60,
  z            int  not null default 0,
  shared       boolean not null default false,       -- false = private to author
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index note_clusters_workspace_idx on public.note_clusters (workspace_id);
create index note_clusters_author_idx    on public.note_clusters (author_id);

-- ---------- notes: cluster membership + in-cluster position ----------
-- cluster_id is the grouping pointer; on delete set null so deleting a cluster
-- spills its notes back onto the loose board rather than destroying them.
-- cluster_x/cluster_y are the note's position inside the cluster's "room" (its
-- own little board), distinct from x/y (the loose position on the main board).
alter table public.notes
  add column cluster_id uuid references public.note_clusters (id) on delete set null,
  add column cluster_x  real not null default 40,
  add column cluster_y  real not null default 40;

create index notes_cluster_idx on public.notes (cluster_id);

alter table public.note_clusters enable row level security;

-- ---------- RLS (mirrors notes: cross-table checks via SECURITY DEFINER helpers) ----------

-- Read: your own clusters always; anyone else's only if shared AND they have
-- view+ on the notes module. A private cluster is invisible to the workspace.
create policy "note_clusters_select" on public.note_clusters for select using (
  author_id = auth.uid()
  or (shared and can_view(workspace_id, 'notes'))
);

-- Insert: any member may create, but only as themselves (author_id spoof-proof).
create policy "note_clusters_insert" on public.note_clusters for insert with check (
  author_id = auth.uid() and is_member(workspace_id)
);

-- Update: the author, or a module-editor on a SHARED cluster. with-check
-- re-evaluates the NEW row so a module-editor cannot un-share or relocate one.
create policy "note_clusters_update" on public.note_clusters for update
  using (author_id = auth.uid() or (shared and can_edit(workspace_id, 'notes')))
  with check (author_id = auth.uid() or (shared and can_edit(workspace_id, 'notes')));

-- Delete: author only — a shared cluster is still only yours to delete.
create policy "note_clusters_delete" on public.note_clusters for delete using (
  author_id = auth.uid()
);

-- Self-ownership disjunct in the update policy → the cross-tenant relocation guard
-- (SECURITY.md): pin the tenant + author on every update.
create or replace function public.prevent_note_cluster_rehome()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.workspace_id <> old.workspace_id then
    raise exception 'immutable_workspace';
  end if;
  if new.author_id <> old.author_id then
    raise exception 'immutable_author';
  end if;
  return new;
end;
$$;

create trigger note_clusters_no_rehome
  before update on public.note_clusters
  for each row execute function public.prevent_note_cluster_rehome();

create trigger set_updated_at before update on public.note_clusters
  for each row execute function public.set_updated_at();

-- ---------- realtime ----------
-- Ride the schema-wide postgres_changes channel (every row carries workspace_id),
-- so the client bumps its per-table version counter. RLS filters the payload, so
-- a private cluster never reaches another member.
alter publication supabase_realtime add table public.note_clusters;
