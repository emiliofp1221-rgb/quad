-- Comments++ (Phase 3 of the collab rebuild): praise/question tags and
-- per-user essay read markers (unread badges + "seen by student").
--
-- `tag` is deliberately separate from `kind` — kind drives structural
-- comment-vs-suggestion behavior everywhere; a tag is orthogonal flavor.
--
-- Down-script (rollback):
--   alter publication supabase_realtime drop table public.essay_reads;
--   drop table if exists public.essay_reads;
--   alter table public.comments drop column if exists tag;

alter table public.comments
  add column tag text check (tag in ('praise', 'question'));

create table public.essay_reads (
  essay_id uuid not null references public.essays (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  last_viewed_at timestamptz not null default now(),
  primary key (essay_id, user_id)
);

alter table public.essay_reads enable row level security;

create policy "essay_reads_select" on public.essay_reads for select
  using (essay_access(essay_id, 'view'));
create policy "essay_reads_insert" on public.essay_reads for insert
  with check (user_id = auth.uid() and essay_access(essay_id, 'view'));
create policy "essay_reads_update" on public.essay_reads for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

alter publication supabase_realtime add table public.essay_reads;
