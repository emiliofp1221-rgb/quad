-- Parallel essay versions (v0.19.0).
--
-- Replaces the linear single-live-draft cycle with coexisting, independently
-- editable "versions" (visions) of one essay. What changes:
--
--   * The partial-unique index that forbade >1 live draft is dropped, so an
--     essay can carry many non-frozen versions at once.
--   * Each version now owns its OWN Yjs doc. essay_docs / essay_doc_updates are
--     re-keyed from essay_id to draft_id, and live sync moves onto a per-version
--     realtime channel (`version:{draft_id}`) so two people can edit two
--     different visions of the same essay simultaneously without cross-talk.
--   * One version is the essay's ACTIVE version (essays.active_draft_id). That
--     version defines essays.content / essays.status — i.e. what viewers, cards,
--     the school-fit indicators, caseload counts, and the review queue see.
--   * essay_drafts.content / content_rich become each version's live derived
--     text (autosave keeps them fresh), not just a frozen snapshot.
--
-- Legacy rows migrate cleanly: every essay's current unfrozen draft becomes its
-- active version; older frozen drafts stay as read-only "archived drafts" the
-- writer can fork into a new version.
--
-- The old essay-keyed doc RPCs (init_essay_doc / save_doc_snapshot) and
-- start_next_draft are LEFT in place, unused, so a browser still on the previous
-- build keeps working during the deploy window (helped by the fill-draft
-- triggers below). A later migration can drop them once every session is on the
-- new build.
--
-- Down-script (rollback):
--   drop policy if exists "version_channel_recv" on realtime.messages;
--   drop policy if exists "version_channel_presence_send" on realtime.messages;
--   drop policy if exists "version_channel_broadcast_send" on realtime.messages;
--   drop function if exists public.topic_version_essay(text);
--   drop function if exists public.delete_essay_version(uuid);
--   drop function if exists public.set_active_version(uuid, uuid);
--   drop function if exists public.create_essay_version(uuid, text, uuid);
--   drop function if exists public.save_version_snapshot(uuid, text, bigint);
--   drop function if exists public.init_version_doc(uuid, text);
--   drop trigger if exists essay_doc_updates_fill_draft on public.essay_doc_updates;
--   drop trigger if exists essay_docs_fill_draft on public.essay_docs;
--   drop function if exists public.fill_doc_draft();
--   alter table public.essay_doc_updates drop column if exists draft_id;
--   -- (restoring essay_docs' PK to essay_id and the essay_drafts_one_live index
--   --  is left manual; see git history for the exact definitions.)
--   alter table public.essays drop column if exists active_draft_id;

-- ---------- 1. the essay's active version ----------
alter table public.essays
  add column active_draft_id uuid references public.essay_drafts (id) on delete set null;

-- Every existing essay has exactly one unfrozen draft today — that is its
-- active version.
update public.essays e
set active_draft_id = d.id
from public.essay_drafts d
where d.essay_id = e.id and d.frozen = false;

-- ---------- 2. drop the single-live-draft constraint ----------
drop index if exists public.essay_drafts_one_live;

-- ---------- 3. re-key the Yjs doc snapshot by version ----------
alter table public.essay_docs
  add column draft_id uuid references public.essay_drafts (id) on delete cascade;

update public.essay_docs ed
set draft_id = e.active_draft_id
from public.essays e
where e.id = ed.essay_id;

-- An essay_docs row whose essay somehow has no active version is orphaned; drop
-- it (bootstrap will recreate on next open). Shouldn't fire in practice.
delete from public.essay_docs where draft_id is null;

alter table public.essay_docs alter column draft_id set not null;
alter table public.essay_docs drop constraint essay_docs_pkey;
alter table public.essay_docs add primary key (draft_id);
create index essay_docs_essay_idx on public.essay_docs (essay_id);

-- ---------- 4. re-key the Yjs update tail by version ----------
alter table public.essay_doc_updates
  add column draft_id uuid references public.essay_drafts (id) on delete cascade;

update public.essay_doc_updates u
set draft_id = e.active_draft_id
from public.essays e
where e.id = u.essay_id;

delete from public.essay_doc_updates where draft_id is null;

alter table public.essay_doc_updates alter column draft_id set not null;
create index essay_doc_updates_draft_idx on public.essay_doc_updates (draft_id, id);

-- Transition safety: a client still on the previous build inserts doc rows
-- keyed by essay only. Fill draft_id from the active version so those writes
-- land on the right doc (and never violate the not-null above).
create or replace function public.fill_doc_draft()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.draft_id is null then
    select active_draft_id into new.draft_id from essays where id = new.essay_id;
  end if;
  return new;
end;
$$;

create trigger essay_docs_fill_draft
  before insert on public.essay_docs
  for each row execute function public.fill_doc_draft();

create trigger essay_doc_updates_fill_draft
  before insert on public.essay_doc_updates
  for each row execute function public.fill_doc_draft();

-- ---------- 5. per-version Yjs bootstrap + compaction (keyed by draft) ----------
-- Mirrors init_essay_doc / save_doc_snapshot, but the doc identity is the
-- version, not the essay. Advisory lock is per draft so concurrent bootstraps of
-- the same version agree on one canonical initial state.
create or replace function public.init_version_doc(p_draft_id uuid, p_state text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  d record;
  existing record;
begin
  select dr.id, dr.essay_id, dr.workspace_id into d
  from essay_drafts dr where dr.id = p_draft_id;
  if d.id is null then
    raise exception 'no_draft';
  end if;
  if not essay_access(d.essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_draft_id::text, 42));
  select * into existing from essay_docs where draft_id = p_draft_id;
  if found then
    return jsonb_build_object(
      'won', false,
      'state', encode(existing.state, 'base64'),
      'upto', existing.upto_id
    );
  end if;
  insert into essay_docs (essay_id, workspace_id, draft_id, state)
  values (d.essay_id, d.workspace_id, p_draft_id, decode(p_state, 'base64'));
  return jsonb_build_object('won', true);
end;
$$;

grant execute on function public.init_version_doc(uuid, text) to authenticated;

create or replace function public.save_version_snapshot(p_draft_id uuid, p_state text, p_upto bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  ess uuid;
  cur bigint;
  maxid bigint;
begin
  select essay_id into ess from essay_drafts where id = p_draft_id;
  if ess is null then
    raise exception 'no_draft';
  end if;
  if not essay_access(ess, 'edit') then
    raise exception 'not_authorized';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_draft_id::text, 42));
  select upto_id into cur from essay_docs where draft_id = p_draft_id;
  if cur is null then
    raise exception 'no_doc';
  end if;
  select max(id) into maxid from essay_doc_updates where draft_id = p_draft_id;
  if p_upto <= cur or p_upto > coalesce(maxid, 0) then
    raise exception 'stale_snapshot';
  end if;
  update essay_docs
    set state = decode(p_state, 'base64'), upto_id = p_upto, updated_at = now()
    where draft_id = p_draft_id;
  delete from essay_doc_updates where draft_id = p_draft_id and id <= p_upto;
end;
$$;

grant execute on function public.save_version_snapshot(uuid, text, bigint) to authenticated;

-- ---------- 6. create a new version ----------
-- p_from_draft_id != null seeds content/content_rich from that version so the
-- fork starts as a copy (its Yjs doc is bootstrapped client-side from the source
-- doc's exact state, or from content_rich on a cold open). Blank otherwise.
create or replace function public.create_essay_version(
  p_essay_id uuid, p_name text, p_from_draft_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  ws uuid;
  nextnum int;
  src record;
  nid uuid;
begin
  if not essay_access(p_essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  select workspace_id into ws from essays where id = p_essay_id;
  if ws is null then
    raise exception 'no_essay';
  end if;
  select coalesce(max(draft_number), 0) + 1 into nextnum
  from essay_drafts where essay_id = p_essay_id;
  if p_from_draft_id is not null then
    select content, content_rich into src
    from essay_drafts where id = p_from_draft_id and essay_id = p_essay_id;
  end if;
  insert into essay_drafts (essay_id, workspace_id, draft_number, name, content, content_rich, frozen)
  values (p_essay_id, ws, nextnum, nullif(btrim(coalesce(p_name, '')), ''),
          coalesce(src.content, ''), src.content_rich, false)
  returning id into nid;
  return nid;
end;
$$;

grant execute on function public.create_essay_version(uuid, text, uuid) to authenticated;

-- ---------- 7. switch the active version ----------
-- Makes p_draft_id the essay's active version and mirrors its derived text +
-- status onto the essay row (the single source cards / school-fit / the review
-- queue read). Refuses a draft from another essay or an archived (frozen) one.
create or replace function public.set_active_version(p_essay_id uuid, p_draft_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  d record;
begin
  if not essay_access(p_essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  select * into d from essay_drafts where id = p_draft_id and essay_id = p_essay_id;
  if not found then
    raise exception 'no_draft';
  end if;
  if d.frozen then
    raise exception 'archived_version';
  end if;
  update essays set
    active_draft_id = d.id,
    content = d.content,
    status = case
      when d.status = 'final' then 'final'
      when d.status = 'drafting' then 'drafting'
      else 'in_review'
    end,
    updated_at = now()
  where id = p_essay_id;
end;
$$;

grant execute on function public.set_active_version(uuid, uuid) to authenticated;

-- ---------- 8. delete a version ----------
-- Cascades take the version's doc, its update tail, its scoped comments,
-- snapshots, and review-requests with it. Refuses the active version and the
-- last remaining version, so an essay always has one live vision.
create or replace function public.delete_essay_version(p_draft_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  d record;
  act uuid;
  live_count int;
begin
  select * into d from essay_drafts where id = p_draft_id;
  if not found then
    raise exception 'no_draft';
  end if;
  if not essay_access(d.essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  select active_draft_id into act from essays where id = d.essay_id;
  if act = p_draft_id then
    raise exception 'cannot_delete_active';
  end if;
  select count(*) into live_count
  from essay_drafts where essay_id = d.essay_id and frozen = false;
  if live_count <= 1 then
    raise exception 'cannot_delete_last';
  end if;
  delete from essay_drafts where id = p_draft_id;
end;
$$;

grant execute on function public.delete_essay_version(uuid) to authenticated;

-- ---------- 9. Draft 1 on every new essay ALSO becomes its active version ----------
create or replace function public.create_initial_essay_draft()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  nid uuid;
begin
  insert into essay_drafts (essay_id, workspace_id, draft_number, content)
  values (new.id, new.workspace_id, 1, coalesce(new.content, ''))
  returning id into nid;
  update essays set active_draft_id = nid where id = new.id;
  return new;
end;
$$;

-- ---------- 10. caseload / review-queue: "live draft" -> "active version" ----------
-- The two aggregate RPCs identified the essay's working draft by `frozen=false`.
-- With parallel versions that no longer picks one row, so both now key on
-- essays.active_draft_id. (SECURITY DEFINER — the choke-point re-check per row
-- via mine/perm_level is unchanged; see CLAUDE.md.)
create or replace function public.caseload_summary()
returns table (
  workspace_id uuid,
  workspace_name text,
  grad_year int,
  student_id uuid,
  student_name text,
  student_email text,
  my_role text,
  schools_total int,
  schools_submitted int,
  reqs_total int,
  reqs_done int,
  reqs_overdue int,
  essays_total int,
  essays_not_started int,
  essays_drafting int,
  essays_in_review int,
  essays_final int,
  drafts_awaiting int,
  open_comments int,
  my_pending_requests int,
  tasks_assigned_to_me int,
  next_deadline date,
  next_deadline_title text,
  last_activity_at timestamptz,
  net_price_total numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select m.workspace_id as ws, m.role
    from workspace_members m
    where m.user_id = auth.uid()
  ),
  perms as (
    select ws, role,
      perm_level(ws, 'essays')   as p_essays,
      perm_level(ws, 'planning') as p_planning,
      perm_level(ws, 'schools')  as p_schools,
      perm_level(ws, 'finance')  as p_finance
    from mine
  ),
  sch as (
    select s.workspace_id as ws,
      count(*)::int as total,
      count(*) filter (where s.app_status in ('submitted', 'decided'))::int as submitted,
      sum(s.net_price) as net_price_total
    from list_schools s join mine on mine.ws = s.workspace_id
    group by s.workspace_id
  ),
  req as (
    select r.workspace_id as ws,
      count(*)::int as total,
      count(*) filter (where r.status in ('done', 'na'))::int as done,
      count(*) filter (
        where r.status not in ('done', 'na')
          and r.due_date is not null
          and r.due_date < current_date
      )::int as overdue
    from requirements r join mine on mine.ws = r.workspace_id
    group by r.workspace_id
  ),
  ess as (
    select e.workspace_id as ws,
      count(*)::int as total,
      count(*) filter (where e.status = 'not_started')::int as not_started,
      count(*) filter (where e.status = 'drafting')::int as drafting,
      count(*) filter (where e.status = 'in_review')::int as in_review,
      count(*) filter (where e.status = 'final')::int as final
    from essays e join mine on mine.ws = e.workspace_id
    group by e.workspace_id
  ),
  awaiting as (
    select e.workspace_id as ws, count(*)::int as n
    from essays e
    join essay_drafts d on d.id = e.active_draft_id
    join mine on mine.ws = e.workspace_id
    where d.status = 'awaiting_feedback'
    group by e.workspace_id
  ),
  cmt as (
    select c.workspace_id as ws, count(*)::int as n
    from comments c join mine on mine.ws = c.workspace_id
    where c.status = 'open'
      and (c.visibility = 'shared' or c.author_id = auth.uid())
    group by c.workspace_id
  ),
  reqs_of_me as (
    select r.workspace_id as ws, count(*)::int as n
    from essay_review_requests r join mine on mine.ws = r.workspace_id
    where r.requested_of = auth.uid() and r.status = 'pending'
    group by r.workspace_id
  ),
  my_tasks as (
    select t.workspace_id as ws, count(*)::int as n
    from tasks t join mine on mine.ws = t.workspace_id
    where t.assigned_to = auth.uid() and t.status <> 'done'
    group by t.workspace_id
  ),
  dated as (
    select s.workspace_id as ws, s.round_date as d,
           s.name || ' deadline' as title
    from list_schools s join perms p on p.ws = s.workspace_id
    where s.round_date is not null
      and s.app_status not in ('submitted', 'decided')
      and p.p_schools <> 'none'
    union all
    select r.workspace_id, r.due_date, r.title
    from requirements r join perms p on p.ws = r.workspace_id
    where r.due_date is not null
      and r.status not in ('done', 'na')
      and p.p_planning <> 'none'
    union all
    select t.workspace_id, t.due_date, t.title
    from tasks t join perms p on p.ws = t.workspace_id
    where t.due_date is not null
      and t.status <> 'done'
      and p.p_planning <> 'none'
    union all
    select e.workspace_id, e.date, e.title
    from events e join perms p on p.ws = e.workspace_id
    where p.p_planning <> 'none'
    union all
    select sc.workspace_id, sc.deadline, sc.name
    from scholarships sc join perms p on p.ws = sc.workspace_id
    where sc.deadline is not null
      and sc.status not in ('submitted', 'won', 'lost')
      and p.p_finance <> 'none'
  ),
  next_up as (
    select distinct on (ws) ws, d, title
    from dated
    where d >= current_date
    order by ws, d asc
  ),
  act as (
    select a.workspace_id as ws, max(a.created_at) as last_at
    from activity a join mine on mine.ws = a.workspace_id
    group by a.workspace_id
  )
  select
    w.id,
    w.name,
    w.grad_year,
    w.owner_id,
    coalesce(pr.name, 'Student'),
    pr.email,
    p.role,
    coalesce(sch.total, 0),
    coalesce(sch.submitted, 0),
    coalesce(req.total, 0),
    coalesce(req.done, 0),
    coalesce(req.overdue, 0),
    case when p.p_essays = 'none' then 0 else coalesce(ess.total, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(ess.not_started, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(ess.drafting, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(ess.in_review, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(ess.final, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(awaiting.n, 0) end,
    coalesce(cmt.n, 0),
    coalesce(reqs_of_me.n, 0),
    coalesce(my_tasks.n, 0),
    next_up.d,
    next_up.title,
    act.last_at,
    case when p.p_finance = 'none' then null else sch.net_price_total end
  from perms p
  join workspaces w on w.id = p.ws
  left join profiles pr on pr.id = w.owner_id
  left join sch on sch.ws = p.ws
  left join req on req.ws = p.ws
  left join ess on ess.ws = p.ws
  left join awaiting on awaiting.ws = p.ws
  left join cmt on cmt.ws = p.ws
  left join reqs_of_me on reqs_of_me.ws = p.ws
  left join my_tasks on my_tasks.ws = p.ws
  left join next_up on next_up.ws = p.ws
  left join act on act.ws = p.ws
  order by w.name;
$$;

grant execute on function public.caseload_summary() to authenticated;

create or replace function public.review_queue()
returns table (
  essay_id uuid,
  workspace_id uuid,
  workspace_name text,
  student_name text,
  title text,
  prompt text,
  kind text,
  word_limit int,
  word_count int,
  school_name text,
  draft_id uuid,
  draft_number int,
  draft_status text,
  requested boolean,
  requested_at timestamptz,
  requested_note text,
  open_comments int,
  last_edited_at timestamptz,
  due_date date
)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select m.workspace_id as ws
    from workspace_members m
    where m.user_id = auth.uid()
      and perm_level(m.workspace_id, 'essays') in ('comment', 'edit')
  ),
  -- The essay's active version is the one a reviewer is asked to read.
  live as (
    select d.*
    from essay_drafts d
    join essays e on e.active_draft_id = d.id
    join mine on mine.ws = d.workspace_id
  ),
  asked as (
    select r.essay_id, r.created_at, r.note
    from essay_review_requests r join mine on mine.ws = r.workspace_id
    where r.requested_of = auth.uid() and r.status = 'pending'
  ),
  stamped as (
    select v.essay_id, v.created_at
    from essay_reviews v join mine on mine.ws = v.workspace_id
    where v.user_id = auth.uid()
  ),
  oc as (
    select c.entity_id as essay_id, count(*)::int as n
    from comments c join mine on mine.ws = c.workspace_id
    where c.entity_type = 'essay' and c.status = 'open'
      and (c.visibility = 'shared' or c.author_id = auth.uid())
    group by c.entity_id
  )
  select
    e.id,
    e.workspace_id,
    w.name,
    coalesce(pr.name, 'Student'),
    e.title,
    e.prompt,
    e.kind,
    e.word_limit,
    coalesce(array_length(regexp_split_to_array(btrim(e.content), '\s+'), 1), 0),
    ls.name,
    live.id,
    live.draft_number,
    live.status,
    (asked.essay_id is not null),
    asked.created_at,
    asked.note,
    coalesce(oc.n, 0),
    e.last_edited_at,
    ls.round_date
  from essays e
  join mine on mine.ws = e.workspace_id
  join workspaces w on w.id = e.workspace_id
  left join profiles pr on pr.id = w.owner_id
  left join live on live.essay_id = e.id
  left join asked on asked.essay_id = e.id
  left join stamped on stamped.essay_id = e.id
  left join oc on oc.essay_id = e.id
  left join list_schools ls on ls.id = e.list_school_id
  where
    (asked.essay_id is not null or live.status = 'awaiting_feedback')
    -- Unstamped, or stamped before the active version opened (stale sign-off).
    and (stamped.essay_id is null
         or (live.created_at is not null and stamped.created_at < live.created_at))
  order by asked.created_at asc nulls last, ls.round_date asc nulls last;
$$;

grant execute on function public.review_queue() to authenticated;

-- ---------- 11. per-version realtime channel authorization ----------
-- Live sync moves to `version:{draft_id}`. Resolve the draft's essay and gate on
-- the same essay_access levels as the old per-essay channel. SECURITY DEFINER so
-- the draft lookup doesn't depend on the caller's RLS (essay_access is the
-- single decider, matching the essay: channel).
create or replace function public.topic_version_essay(t text)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  d uuid;
  e uuid;
begin
  if t like 'version:%' then
    begin
      d := substring(t from 9)::uuid;
    exception when others then
      return null;
    end;
    select essay_id into e from essay_drafts where id = d;
    return e;
  end if;
  return null;
end;
$$;

create policy "version_channel_recv" on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and public.essay_access(public.topic_version_essay(realtime.topic()), 'view')
  );

create policy "version_channel_presence_send" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension = 'presence'
    and public.essay_access(public.topic_version_essay(realtime.topic()), 'view')
  );

create policy "version_channel_broadcast_send" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension = 'broadcast'
    and public.essay_access(public.topic_version_essay(realtime.topic()), 'comment')
  );
