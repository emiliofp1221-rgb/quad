-- Caseload layer: the aggregates a supporting adult needs across every student
-- they support, plus the "someone asked me to read this" concept the essay
-- family was missing.
--
-- Until now every rollup in the product was computed client-side after fetching
-- whole tables. That is fine for one workspace and untenable for thirty, which
-- is what a counselor has. These are the first aggregate RPCs in the schema.
--
-- SECURITY NOTE. Every function here is SECURITY DEFINER, so RLS does not apply
-- inside it. Each one therefore starts from `workspace_members where user_id =
-- auth.uid()` and joins outward — the membership set IS the authorization
-- boundary, enforced by the function itself rather than by policy. This is the
-- mirror image of the trap in migration 000008: there, a raw subquery inside a
-- policy silently ran under the caller's row visibility; here, nothing runs
-- under the caller's visibility at all, so the filter must be explicit.
-- Module-level permissions are re-checked per row with perm_level().

-- ---------- teachers can leave feedback ----------
-- Dual-implemented with defaultPerm() in src/lib/permissions.ts.
--
-- A `viewer` is the Teacher persona (src/lib/dev.ts). Read-only access made
-- them inert: the one thing a teacher is invited to do is react to an essay,
-- and the review-stamp button in the workbench only renders for members who
-- can comment. Everything else about `viewer` is unchanged, and an owner can
-- still pin a specific member back to read-only through workspace_members.perms.
create or replace function public.default_perm(r text, module text)
returns text
language sql
immutable
as $$
  select case r
    when 'owner' then 'edit'
    when 'supporter' then case module
      when 'profile' then 'view'
      when 'docs' then 'view'
      else 'comment' end
    when 'advisor' then case module
      when 'finance' then 'none'
      when 'profile' then 'view'
      when 'decisions' then 'view'
      when 'docs' then 'view'
      else 'comment' end
    when 'viewer' then case module
      when 'finance' then 'none'
      when 'docs' then 'none'
      when 'essays' then 'comment'
      else 'view' end
    else 'none' end;
$$;

-- ---------- review requests ----------
-- essay_reviews is a self-serve "I signed off" stamp with no requester and no
-- pending state, so nothing ever told an adult that work was waiting on them.
-- This is the other half: a student (or any editor) asks a specific person to
-- read a specific draft.
create table public.essay_review_requests (
  id uuid primary key default gen_random_uuid(),
  essay_id uuid not null references public.essays (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  draft_id uuid references public.essay_drafts (id) on delete cascade,
  requested_of uuid not null references public.profiles (id) on delete cascade,
  -- Null once the requester deletes their account; the request still stands.
  requested_by uuid references public.profiles (id) on delete set null,
  note text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'done', 'declined', 'cancelled')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index essay_review_requests_of_idx
  on public.essay_review_requests (requested_of, status, created_at desc);
create index essay_review_requests_essay_idx
  on public.essay_review_requests (essay_id, status);
-- One live ask per (essay, person) — re-asking updates rather than stacks.
create unique index essay_review_requests_live_idx
  on public.essay_review_requests (essay_id, requested_of)
  where status = 'pending';

alter table public.essay_review_requests enable row level security;

-- Visible to the person asked and to anyone who can see the essay's workspace.
create policy "err_select" on public.essay_review_requests for select
  using (requested_of = auth.uid() or can_view(workspace_id, 'essays'));
-- Only someone who can comment may ask, and only of an actual member.
create policy "err_insert" on public.essay_review_requests for insert
  with check (
    can_comment(workspace_id, 'essays')
    and requested_by = auth.uid()
    and user_is_member(workspace_id, requested_of)
  );
-- The asker's side (cancel) or the asked person's side (done/declined).
create policy "err_update" on public.essay_review_requests for update
  using (requested_of = auth.uid() or can_comment(workspace_id, 'essays'))
  with check (requested_of = auth.uid() or can_comment(workspace_id, 'essays'));
create policy "err_delete" on public.essay_review_requests for delete
  using (requested_by = auth.uid() or can_edit(workspace_id, 'essays'));

alter publication supabase_realtime add table public.essay_review_requests;

-- ---------- caseload summary ----------
-- One row per workspace the caller belongs to. The student is the workspace
-- owner. Module permissions are honoured per row: a counselor has no finance
-- access, so cost figures come back null rather than being filtered out of the
-- row entirely (the row still matters, the money does not belong to them).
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
  -- Every dated thing that is still outstanding, mirroring fetchDatedItems()
  -- in src/lib/deadlines.ts. Finance-dated rows (scholarships) are excluded
  -- for members without finance access.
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
    -- Money is the supporter's business, nobody else's.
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

-- ---------- review queue ----------
-- What is actually waiting on me, across every student I support. Two sources:
-- an explicit request addressed to me, or a live draft the student has moved to
-- 'awaiting_feedback' (an open call to everyone who can comment).
--
-- "Already handled" is essay_reviews, which is keyed (essay_id, user_id) with no
-- draft column — so a stamp left on draft 1 would silently suppress draft 2.
-- Comparing the stamp's created_at against the live draft's created_at makes an
-- old sign-off go stale exactly when a new draft opens.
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
  live as (
    select distinct on (d.essay_id) d.*
    from essay_drafts d join mine on mine.ws = d.workspace_id
    where d.frozen = false
    order by d.essay_id, d.draft_number desc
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
    -- Cheap word count over the derived plain text; good enough for a queue.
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
    -- Unstamped, or stamped before the current draft opened (stale sign-off).
    and (stamped.essay_id is null
         or (live.created_at is not null and stamped.created_at < live.created_at))
  order by asked.created_at asc nulls last, ls.round_date asc nulls last;
$$;

grant execute on function public.review_queue() to authenticated;
