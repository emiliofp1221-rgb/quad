-- Draft cycles (Phase 6 of the collab rebuild), ported from the older app's
-- best idea: numbered drafts with a feedback status, frozen checkpoints, and
-- comments scoped to the draft they were made on. The live draft is the Yjs
-- doc; "start next draft" copies the current text + rich JSON into the frozen
-- row and simply continues in the same doc (frozen drafts never need a ydoc).
--
-- Policies ride on essay_access(), so share-link guests see drafts at their
-- grant level automatically.
--
-- Down-script (rollback):
--   alter publication supabase_realtime drop table public.essay_drafts;
--   drop function if exists public.prune_essay_versions(uuid);
--   drop function if exists public.start_next_draft(uuid, text, jsonb);
--   drop trigger if exists essays_create_initial_draft on public.essays;
--   drop function if exists public.create_initial_essay_draft();
--   alter table public.essay_versions drop column if exists draft_id;
--   alter table public.comments drop column if exists draft_id;
--   drop table if exists public.essay_drafts;

create table public.essay_drafts (
  id uuid primary key default gen_random_uuid(),
  essay_id uuid not null references public.essays (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  draft_number int not null,
  name text,
  status text not null default 'drafting'
    check (status in ('drafting', 'awaiting_feedback', 'feedback_in', 'final')),
  content text not null default '',
  content_rich jsonb,
  frozen boolean not null default false,
  frozen_at timestamptz,
  created_at timestamptz not null default now(),
  unique (essay_id, draft_number)
);

-- Exactly one live (unfrozen) draft per essay, enforced by the database.
create unique index essay_drafts_one_live on public.essay_drafts (essay_id) where not frozen;

alter table public.essay_drafts enable row level security;

create policy "essay_drafts_select" on public.essay_drafts for select
  using (essay_access(essay_id, 'view'));
create policy "essay_drafts_update" on public.essay_drafts for update
  using (essay_access(essay_id, 'edit') and not frozen)
  with check (essay_access(essay_id, 'edit'));
-- No insert/delete policies: rows are created only by the trigger and RPC.

alter table public.comments
  add column draft_id uuid references public.essay_drafts (id) on delete cascade;
alter table public.essay_versions
  add column draft_id uuid references public.essay_drafts (id) on delete cascade;

create index comments_draft_idx on public.comments (draft_id);
create index essay_versions_draft_idx on public.essay_versions (draft_id);

-- ---------- backfill: every existing essay gets Draft 1 ----------
insert into public.essay_drafts (essay_id, workspace_id, draft_number, status, content)
select
  e.id,
  e.workspace_id,
  1,
  case e.status
    when 'final' then 'final'
    when 'in_review' then 'awaiting_feedback'
    else 'drafting'
  end,
  e.content
from public.essays e
where not exists (select 1 from public.essay_drafts d where d.essay_id = e.id);

update public.comments c
set draft_id = d.id
from public.essay_drafts d
where c.draft_id is null
  and c.entity_type = 'essay'
  and d.essay_id = c.entity_id
  and d.draft_number = 1;

update public.essay_versions v
set draft_id = d.id
from public.essay_drafts d
where v.draft_id is null
  and d.essay_id = v.essay_id
  and d.draft_number = 1;

-- ---------- Draft 1 on every new essay ----------
create or replace function public.create_initial_essay_draft()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into essay_drafts (essay_id, workspace_id, draft_number, content)
  values (new.id, new.workspace_id, 1, coalesce(new.content, ''));
  return new;
end;
$$;

create trigger essays_create_initial_draft
  after insert on public.essays
  for each row execute function public.create_initial_essay_draft();

-- ---------- freeze-and-continue ----------
-- The client passes the current text + ProseMirror JSON (SQL can't read the
-- ydoc). Freezes the live draft with them and opens draft N+1; the live ydoc
-- keeps going untouched.
create or replace function public.start_next_draft(p_essay_id uuid, p_content text, p_content_rich jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  cur record;
  nid uuid;
begin
  if not essay_access(p_essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  select * into cur from essay_drafts where essay_id = p_essay_id and not frozen for update;
  if not found then
    raise exception 'no_live_draft';
  end if;
  update essay_drafts
    set frozen = true,
        frozen_at = now(),
        content = p_content,
        content_rich = p_content_rich,
        status = case when cur.status = 'drafting' then 'feedback_in' else cur.status end
    where id = cur.id;
  insert into essay_drafts (essay_id, workspace_id, draft_number)
  values (p_essay_id, cur.workspace_id, cur.draft_number + 1)
  returning id into nid;
  return nid;
end;
$$;

-- ---------- snapshot pruning ----------
-- Labeled versions are kept forever; unlabeled autosaves older than 7 days
-- coalesce to the last one per day (per draft).
create or replace function public.prune_essay_versions(p_essay_id uuid)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  if not essay_access(p_essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  delete from essay_versions v
  using (
    select id,
           row_number() over (
             partition by essay_id, draft_id, date_trunc('day', created_at)
             order by created_at desc
           ) as rn
    from essay_versions
    where essay_id = p_essay_id
      and label is null
      and created_at < now() - interval '7 days'
  ) old
  where v.id = old.id and old.rn > 1;
  get diagnostics n = row_count;
  return n;
end;
$$;

alter publication supabase_realtime add table public.essay_drafts;
