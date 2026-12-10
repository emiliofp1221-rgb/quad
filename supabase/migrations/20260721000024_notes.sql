-- Notes (the whiteboard): per-user, color-coded "post-it" notes on a workspace.
-- The permission model is a deliberate departure from every other module:
-- rows are OWNED by author_id, PRIVATE by default, and only leak to the
-- workspace when shared = true. `view` on the notes module never exposes a
-- private row — it only ever exposes rows their author chose to share.
--
-- Not a Yjs doc: notes are scratch, so `body` is plain text written directly
-- (deliberately lighter than essays, which stay on the essay_docs/Yjs path).
-- link_type/link_id mirror the activity entity_type/entity_id pattern: no
-- cross-table FK, resolved in the client.

-- ---------- notes module: extend default_perm() ----------
-- Re-create the whole function (the same move migration 000013/000014 used) so
-- the notes case joins the existing role/module matrix. search_path stays
-- pinned here — a create-or-replace would otherwise drop the pin that migration
-- 000020 added via `alter function`.
--
-- Matrix for `notes`:  owner -> edit, supporter -> view, advisor -> view,
--                      teacher -> none, viewer -> none.
-- The plan's §A.1 enumerated only owner/supporter/advisor/viewer; `teacher`
-- (label "Other") predates neither the plan nor the five-role set. It is a
-- read-only role (viewer plus essay-comment), so notes = none for it too —
-- least privilege, and consistent with the intent that a personal scratch board
-- is visible only to the active support team (Parent + Counselor), never to a
-- read-only observer. Dual-implemented in src/lib/permissions.ts.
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
      when 'notes' then 'view'
      else 'comment' end
    when 'advisor' then case module
      when 'finance' then 'none'
      when 'profile' then 'view'
      when 'decisions' then 'view'
      when 'docs' then 'view'
      when 'notes' then 'view'
      else 'comment' end
    when 'teacher' then case module
      when 'finance' then 'none'
      when 'docs' then 'none'
      when 'notes' then 'none'
      when 'essays' then 'comment'
      else 'view' end
    when 'viewer' then case module
      when 'finance' then 'none'
      when 'docs' then 'none'
      when 'notes' then 'none'
      else 'view' end
    else 'none' end;
$$;

-- ---------- the notes table ----------
create table public.notes (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  author_id    uuid not null references public.profiles (id) on delete cascade,
  topic        text not null default 'note',        -- preset key; colors derive client-side
  title        text not null default '',
  body         text not null default '',            -- plain/markdown, NOT a Yjs doc
  checklist    jsonb not null default '[]'::jsonb,  -- [{id,text,done}]
  color        text,                                -- optional per-note override
  x            real not null default 40,            -- board position (Phase 2)
  y            real not null default 40,
  rotation     real not null default 0,
  z            int  not null default 0,
  shared       boolean not null default false,      -- false = private to author
  link_type    text check (link_type in ('school','essay')),
  link_id      uuid,                                -- resolved client-side, no FK
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index notes_workspace_idx on public.notes (workspace_id);
create index notes_author_idx    on public.notes (author_id);

alter table public.notes enable row level security;

-- ---------- RLS ----------
-- Cross-table checks reuse the SECURITY DEFINER helpers (can_view/can_edit/
-- is_member) — never a raw subquery inside a policy (the migration-000008 trap:
-- raw subqueries run under the caller's row visibility).

-- Read: your own rows always; anyone else's only if it's shared AND they have
-- view+ on the notes module. A private row is invisible to the whole workspace.
create policy "notes_select" on public.notes for select using (
  author_id = auth.uid()
  or (shared and can_view(workspace_id, 'notes'))
);

-- Insert: any member may create, but only as themselves (author_id spoof-proof).
create policy "notes_insert" on public.notes for insert with check (
  author_id = auth.uid() and is_member(workspace_id)
);

-- Update: the author, or a module-editor on a SHARED note. Because with-check
-- re-evaluates the NEW row, a module-editor cannot un-share (shared=false would
-- fail both disjuncts) or relocate a note they don't own.
create policy "notes_update" on public.notes for update
  using (author_id = auth.uid() or (shared and can_edit(workspace_id, 'notes')))
  with check (author_id = auth.uid() or (shared and can_edit(workspace_id, 'notes')));

-- Delete: author only — a shared note is still only yours to delete.
create policy "notes_delete" on public.notes for delete using (
  author_id = auth.uid()
);

-- The notes_update policy has a self-ownership disjunct, so per SECURITY.md
-- (the cross-tenant relocation class) it needs a BEFORE UPDATE trigger pinning
-- the tenant + author — a shared note edited by a module-editor cannot be moved
-- into another workspace or re-attributed.
create or replace function public.prevent_notes_rehome()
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

create trigger notes_no_rehome
  before update on public.notes
  for each row execute function public.prevent_notes_rehome();

create trigger set_updated_at before update on public.notes
  for each row execute function public.set_updated_at();

-- ---------- realtime ----------
-- Register with the schema-wide postgres_changes channel so the client bumps
-- its per-table version counter (useTableVersion('notes')). RLS filters the
-- realtime payload too, so a private note never reaches another member.
alter publication supabase_realtime add table public.notes;
