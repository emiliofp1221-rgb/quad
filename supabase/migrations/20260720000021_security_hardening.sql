-- ============================================================
-- Security hardening — closes findings from the 2026-07-20 sweeping audit
-- (companion to the pre-launch audit fixes in v0.17.0). Full write-up and the
-- standing rules are in SECURITY.md; each fix below is tagged with its audit id.
--
--   H-1  cross-tenant comment relocation via comments_update WITH CHECK
--   M-2  cross-conversation chat_messages relocation
--   M-3  task / requirement / suggestion / review-request relocation
--   M-4  share-guest email (PII) harvest via profiles RLS
--   M-5  comment->edit escalation via the essay realtime broadcast channel
--   L-6  cross-tenant membership oracle (user_is_member exposed to PostgREST)
--   L-7  deny-by-exception: future functions default to anon-executable
--   L-8  share-guest arbitrary notification injection
--   L-11 age attestation not recorded immutably (client-writable metadata only)
--   L-14 caseload open_comments counts modules the caller cannot view
--
-- All changes are strictly tightening. The one client-coupled change is M-4
-- (guests now get collaborator NAMES via essay_share_people() instead of a raw
-- profiles read) — GuestEssayPage is updated in the same PR.
-- ============================================================

-- ---------- L-7: future functions are not anon-executable by default ----------
-- The init grants set `alter default privileges ... grant execute on functions
-- to anon`, so EVERY function in EVERY later migration silently became callable
-- by the unauthenticated role. Flip the default now (existing functions were
-- reviewed — the definer RPCs all derive the actor from auth.uid() and no-op for
-- anon; a per-function REVOKE audit is tracked in SECURITY.md). Set BEFORE the
-- new functions below so they don't inherit the old anon grant.
alter default privileges in schema public revoke execute on functions from anon;

-- ============================================================
-- Relocation class (H-1 / M-2 / M-3): an UPDATE policy whose WITH CHECK is
-- satisfied by an ownership disjunct (author_id = auth.uid(), assigned_to =
-- auth.uid(), …) never re-validates the NEW workspace_id, so a caller can move
-- their own row into ANOTHER tenant's workspace. `essays` was already immune via
-- prevent_essay_rehome (000003); every sibling table needs the same guard.
--
-- A single parameterised BEFORE UPDATE trigger pins the tenant key (+ the
-- polymorphic parent pointers). These columns never change on a legitimate edit,
-- so this closes the hole with zero behavioural cost, independent of the policy.
-- ============================================================
create or replace function public.prevent_rehome()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  col text;
begin
  foreach col in array tg_argv loop
    if to_jsonb(new) ->> col is distinct from to_jsonb(old) ->> col then
      raise exception 'immutable_column % on %', col, tg_table_name
        using errcode = '42501';
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists comments_no_rehome on public.comments;
create trigger comments_no_rehome before update on public.comments
  for each row execute function public.prevent_rehome('workspace_id', 'entity_type', 'entity_id', 'draft_id');

drop trigger if exists chat_messages_no_rehome on public.chat_messages;
create trigger chat_messages_no_rehome before update on public.chat_messages
  for each row execute function public.prevent_rehome('workspace_id', 'conversation_id');

drop trigger if exists tasks_no_rehome on public.tasks;
create trigger tasks_no_rehome before update on public.tasks
  for each row execute function public.prevent_rehome('workspace_id');

drop trigger if exists requirements_no_rehome on public.requirements;
create trigger requirements_no_rehome before update on public.requirements
  for each row execute function public.prevent_rehome('workspace_id');

drop trigger if exists school_suggestions_no_rehome on public.school_suggestions;
create trigger school_suggestions_no_rehome before update on public.school_suggestions
  for each row execute function public.prevent_rehome('workspace_id');

drop trigger if exists essay_review_requests_no_rehome on public.essay_review_requests;
create trigger essay_review_requests_no_rehome before update on public.essay_review_requests
  for each row execute function public.prevent_rehome('workspace_id', 'essay_id');

-- ---------- H-1: comments_update WITH CHECK must re-assert write access ----------
-- Beyond the rehome trigger (defence in depth): require the editor to actually
-- have comment access to the row's location, not merely to own it. This also
-- blocks a guest whose share was revoked from editing an old comment.
drop policy if exists "comments_update" on public.comments;
create policy "comments_update" on public.comments for update
  using (
    author_id = auth.uid()
    or can_edit(workspace_id, comment_module(entity_type))
    or (entity_type = 'essay' and has_essay_share(entity_id, 'edit'))
  )
  with check (
    (
      can_comment(workspace_id, comment_module(entity_type))
      or (entity_type = 'essay' and has_essay_share(entity_id, 'comment'))
    )
    and (
      author_id = auth.uid()
      or can_edit(workspace_id, comment_module(entity_type))
      or (entity_type = 'essay' and has_essay_share(entity_id, 'edit'))
    )
  );

-- ---------- M-2: chat_messages_update must re-check conversation access ----------
-- Symmetric with chat_messages_insert; blocks editing a message after being
-- removed from the conversation, and (with the trigger) any cross-conversation move.
drop policy if exists "chat_messages_update" on public.chat_messages;
create policy "chat_messages_update" on public.chat_messages for update
  using (author_id = auth.uid())
  with check (author_id = auth.uid() and chat_can_access(conversation_id));

-- ============================================================
-- M-5: comment-level participants could inject document mutations. All Yjs doc
-- updates, awareness carets and refetch pings travel as the `broadcast`
-- extension on the private essay channel, which authorised SEND at only
-- 'comment'. The collab client applies every received Yjs broadcast into the
-- shared doc, so a comment-level sender could push edits. RLS on
-- realtime.messages cannot see the event name, so gate the whole broadcast-send
-- at 'edit'. Comment-level users keep receive + presence; their comments still
-- propagate to peers via the schema-wide postgres_changes channel.
-- ============================================================
drop policy if exists "essay_channel_broadcast_send" on realtime.messages;
create policy "essay_channel_broadcast_send" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension = 'broadcast'
    and public.essay_access(public.topic_essay_id(realtime.topic()), 'edit')
  );

-- ============================================================
-- M-4: a share-link guest could read the FULL profile row (incl. email) of
-- every workspace member and co-guest. RLS is row-level, so the fix is to stop
-- giving guests row visibility into members' profiles, and hand them names only
-- through a narrow RPC.
-- ============================================================
-- Names only — no email or other PII ever crosses to a guest. Access gated by
-- essay_access (member perm OR share grant), the single essay choke point.
create or replace function public.essay_share_people(p_essay_id uuid)
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.name
  from profiles p
  where public.essay_access(p_essay_id, 'view')
    and (
      p.id in (
        select wm.user_id
        from workspace_members wm
        join essays e on e.workspace_id = wm.workspace_id
        where e.id = p_essay_id
      )
      or p.id in (
        select m.user_id from essay_share_members m where m.essay_id = p_essay_id
      )
    );
$$;
grant execute on function public.essay_share_people(uuid) to authenticated;

-- Keep the members->guests direction (share-management UI shows who joined);
-- drop the guests->members direction that leaked member profiles to guests.
create or replace function public.essay_share_profile_link(p_target uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from workspace_members wm
    join essay_share_members g on g.workspace_id = wm.workspace_id
    where wm.user_id = auth.uid() and g.user_id = p_target
  );
$$;

-- ============================================================
-- L-6 + L-8: notifications. Move the third-party membership oracle out of the
-- PostgREST-exposed public schema (L-6), and require a guest to hold a
-- COMMENT-level share (not merely any share) before they may notify a member,
-- and forbid self-notification (L-8). Member-to-member notification is
-- unchanged (trusted collaborators).
--
-- NB (L-6): this relies on `private` NOT being in Supabase's exposed schemas
-- (the default). Verify in Dashboard → API → Exposed schemas. If it is exposed,
-- add a Dashboard change to remove it — the function move is otherwise harmless.
-- ============================================================
create schema if not exists private;
grant usage on schema private to authenticated, service_role;

drop policy if exists "notifications_insert" on public.notifications;
alter function public.user_is_member(uuid, uuid) set schema private;
alter function private.user_is_member(uuid, uuid) set search_path = public;
revoke execute on function private.user_is_member(uuid, uuid) from anon;
grant execute on function private.user_is_member(uuid, uuid) to authenticated;

create policy "notifications_insert" on public.notifications for insert
  with check (
    actor_id = auth.uid()
    and workspace_id is not null
    and user_id <> auth.uid()
    and (
      is_member(workspace_id)
      or exists (
        select 1
        from public.essay_share_members m
        join public.essay_shares s on s.id = m.share_id
        where m.user_id = auth.uid()
          and m.workspace_id = notifications.workspace_id
          and s.access in ('comment', 'edit')
          and s.revoked = false
          and (s.expires_at is null or s.expires_at > now())
      )
    )
    and private.user_is_member(workspace_id, user_id)
  );

-- ============================================================
-- L-11: record the 13+ age attestation in a client-immutable table. The
-- attestation was only in raw_user_meta_data, which the account holder can
-- rewrite via updateUser — no auditable trail. handle_new_user now stamps a
-- locked row (server clock, so the timestamp is trustworthy too). This records,
-- it does not verify age — true age assurance is a product/legal decision
-- (tracked with the Privacy/ToS work in SECURITY.md).
-- ============================================================
create table if not exists public.signup_attestations (
  user_id uuid primary key references auth.users (id) on delete cascade,
  age_attested boolean not null default false,
  attested_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.signup_attestations enable row level security;
-- Select-own only. No insert/update/delete policy: written solely by
-- handle_new_user (SECURITY DEFINER), so the client can never forge or alter it.
drop policy if exists "signup_attestations_select_own" on public.signup_attestations;
create policy "signup_attestations_select_own" on public.signup_attestations
  for select using (user_id = auth.uid());

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, name, email)
  values (
    new.id,
    coalesce(
      nullif(new.raw_user_meta_data ->> 'name', ''),
      nullif(new.raw_user_meta_data ->> 'full_name', ''),
      split_part(new.email, '@', 1)
    ),
    new.email
  )
  on conflict (id) do nothing;

  insert into public.signup_attestations (user_id, age_attested, attested_at)
  values (
    new.id,
    coalesce((new.raw_user_meta_data ->> 'age_attested') = 'true', false),
    case when coalesce((new.raw_user_meta_data ->> 'age_attested') = 'true', false)
      then now() else null end
  )
  on conflict (user_id) do nothing;

  return new;
end;
$$;

-- ---------- L-14: caseload_summary open_comments respects module perms ----------
-- Full function re-created below with a one-line filter added to the `cmt` CTE
-- (see the inline L-14 note). caseload_summary is SECURITY DEFINER and bypasses
-- RLS, so per-module gating must be explicit — the essay counts and net_price
-- already do this; the comment count did not.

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
    where e.activity_entry_id is null
    group by e.workspace_id
  ),
  awaiting as (
    select d.workspace_id as ws, count(*)::int as n
    from essay_drafts d join mine on mine.ws = d.workspace_id
    where d.frozen = false and d.status = 'awaiting_feedback'
    group by d.workspace_id
  ),
  cmt as (
    select c.workspace_id as ws, count(*)::int as n
    from comments c join mine on mine.ws = c.workspace_id
    where c.status = 'open'
      and (c.visibility = 'shared' or c.author_id = auth.uid())
      -- L-14: only count comments in modules the caller may view; caseload_summary
      -- is SECURITY DEFINER (bypasses RLS), so this gate must be explicit.
      and perm_level(c.workspace_id, comment_module(c.entity_type)) <> 'none'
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
