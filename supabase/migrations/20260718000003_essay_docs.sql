-- Essay collaborative documents: Yjs CRDT persistence (Phase 1 of the
-- collab rebuild). The live draft's source of truth becomes a Yjs doc;
-- essays.content stays as derived plain text so cards, word counts,
-- versions, and diffs keep working unchanged.
--
-- Layout: one snapshot row per essay (essay_docs) plus an append-only tail
-- of incremental updates (essay_doc_updates). Clients load snapshot + tail,
-- append their own updates, and periodically compact via save_doc_snapshot().
-- Neither table joins the realtime publication — Phase 2 broadcasts updates
-- on a per-essay channel instead; counters/WAL noise stays out of db:{wsId}.
--
-- essay_access(essay_id, needed) is the single access choke point for the
-- whole essay family. Phase 5 extends THIS FUNCTION with share-link grants;
-- policies written against it never need touching again.
--
-- Down-script (rollback):
--   drop trigger if exists essays_no_rehome on public.essays;
--   drop function if exists public.prevent_essay_rehome();
--   drop function if exists public.save_doc_snapshot(uuid, text, bigint);
--   drop function if exists public.init_essay_doc(uuid, text);
--   drop table if exists public.essay_doc_updates;
--   drop table if exists public.essay_docs;
--   drop function if exists public.essay_access(uuid, text);

-- ---------- access choke point ----------
create or replace function public.essay_access(p_essay uuid, needed text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  ws uuid;
  lvl text;
begin
  select workspace_id into ws from essays where id = p_essay;
  if ws is null then
    return false;
  end if;
  lvl := perm_level(ws, 'essays');
  return case needed
    when 'view' then lvl in ('view', 'comment', 'edit')
    when 'comment' then lvl in ('comment', 'edit')
    when 'edit' then lvl = 'edit'
    else false
  end;
end;
$$;

-- ---------- doc snapshot + update tail ----------
create table public.essay_docs (
  essay_id uuid primary key references public.essays (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  state bytea not null,
  upto_id bigint not null default 0,
  updated_at timestamptz not null default now()
);

create table public.essay_doc_updates (
  id bigint generated always as identity primary key,
  essay_id uuid not null references public.essays (id) on delete cascade,
  update bytea not null,
  author_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index essay_doc_updates_essay_idx on public.essay_doc_updates (essay_id, id);

alter table public.essay_docs enable row level security;
alter table public.essay_doc_updates enable row level security;

create policy "essay_docs_select" on public.essay_docs for select
  using (essay_access(essay_id, 'view'));
-- Writes happen only inside the RPCs below (SECURITY DEFINER); no direct
-- insert/update/delete policies on essay_docs.

create policy "essay_doc_updates_select" on public.essay_doc_updates for select
  using (essay_access(essay_id, 'view'));
create policy "essay_doc_updates_insert" on public.essay_doc_updates for insert
  with check (essay_access(essay_id, 'edit') and author_id = auth.uid());
-- No update/delete policies: the tail is append-only for clients; deletion
-- happens only inside save_doc_snapshot().

-- ---------- bootstrap (first open of a legacy plain-text essay) ----------
-- Advisory-locked so two clients opening the same essay concurrently agree
-- on one canonical initial doc: the winner inserts, the loser gets the
-- winner's state back and discards its own candidate.
create or replace function public.init_essay_doc(p_essay_id uuid, p_state text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  existing record;
begin
  if not essay_access(p_essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_essay_id::text, 42));
  select * into existing from essay_docs where essay_id = p_essay_id;
  if found then
    return jsonb_build_object(
      'won', false,
      'state', encode(existing.state, 'base64'),
      'upto', existing.upto_id
    );
  end if;
  insert into essay_docs (essay_id, workspace_id, state)
  select id, workspace_id, decode(p_state, 'base64') from essays where id = p_essay_id;
  return jsonb_build_object('won', true);
end;
$$;

-- ---------- compaction ----------
-- The caller merges snapshot + fetched tail rows client-side (never the live
-- doc) and hands back the merged state. Monotonic upto guard + advisory lock
-- make concurrent compactions safe; covered tail rows are deleted atomically.
create or replace function public.save_doc_snapshot(p_essay_id uuid, p_state text, p_upto bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  cur bigint;
  maxid bigint;
begin
  if not essay_access(p_essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_essay_id::text, 42));
  select upto_id into cur from essay_docs where essay_id = p_essay_id;
  if cur is null then
    raise exception 'no_doc';
  end if;
  select max(id) into maxid from essay_doc_updates where essay_id = p_essay_id;
  if p_upto <= cur or p_upto > coalesce(maxid, 0) then
    raise exception 'stale_snapshot';
  end if;
  update essay_docs
    set state = decode(p_state, 'base64'), upto_id = p_upto, updated_at = now()
    where essay_id = p_essay_id;
  delete from essay_doc_updates where essay_id = p_essay_id and id <= p_upto;
end;
$$;

-- ---------- essays can never change workspace ----------
-- essay_access resolves workspace through the essay row; freezing the
-- mapping keeps every grant (including future share links) unambiguous.
create or replace function public.prevent_essay_rehome()
returns trigger
language plpgsql
as $$
begin
  if new.workspace_id <> old.workspace_id then
    raise exception 'immutable_workspace';
  end if;
  return new;
end;
$$;

create trigger essays_no_rehome
  before update on public.essays
  for each row execute function public.prevent_essay_rehome();
