-- ============================================================================
-- caseload_summary: a requirement-independent OVERDUE signal.
--
-- WHY
-- `next_deadline` is computed by the `next_up` CTE with `where d >= current_date`,
-- so it is never in the past. That left `reqs_overdue` as the ONLY cross-student
-- lateness signal a supporting adult had — and requirements are becoming
-- opt-in (they were auto-stamped onto every school until 2026-07-29), so
-- `reqs_overdue` is about to read 0 for almost every student. A counselor
-- carrying thirty students would then have no way to see what is actually late.
--
-- WHAT
-- Three additive output columns, sourced from a new `late` CTE that unions the
-- same commitment tables `dated` already unions, with `d < current_date` and the
-- same per-module permission gates:
--   overdue_total   int    how many open commitments are past their date
--   overdue_oldest  date   the oldest one's date (→ "18 days late")
--   overdue_title   text   the oldest one's title, so the UI can name it
--
-- Two deliberate exclusions:
--   * `events` — `dated` includes them with no status filter because a calendar
--     entry is a date, not a debt. A past event is simply past; counting them
--     would flood the number with every meeting that already happened.
--   * `essays.due_date` — the desk's optional student-set target. "A pick is
--     never a debt" (CLAUDE.md, migration 000035); `dated` never included it and
--     neither does this.
--
-- SECURITY
-- caseload_summary is SECURITY DEFINER, so RLS does not protect it. The new CTE
-- inherits the existing boundary rather than inventing one: it joins `perms`
-- (which is built from `mine` = `workspace_members where user_id = auth.uid()`)
-- and re-checks `perm_level` per module exactly as `dated` does — p_schools for
-- list_schools, p_planning for requirements and tasks, p_finance for
-- scholarships. No new table is reachable and no filter is relaxed.
--
-- A `returns table` signature cannot gain columns via `create or replace`, so
-- this drops and recreates. Everything else is the byte-for-byte 000032
-- definition, with the three new columns APPENDED to both the returns table and
-- the final select so every existing column keeps its position. The execute
-- grant is re-stated because post-000037 default privileges revoke execute from
-- public and anon — a recreated function starts with no client grant at all.
-- ============================================================================

drop function if exists public.caseload_summary();

create function public.caseload_summary()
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
  net_price_total numeric,
  overdue_total int,
  overdue_oldest date,
  overdue_title text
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
      sum(lf.net_price) as net_price_total
    from list_schools s
    join mine on mine.ws = s.workspace_id
    left join list_school_finance lf on lf.list_school_id = s.id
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
  -- Open commitments whose date has passed. Same tables and same perm gates as
  -- `dated`, minus events (a date, not a debt) — see the header.
  late as (
    select s.workspace_id as ws, s.round_date as d,
           s.name || ' deadline' as title
    from list_schools s join perms p on p.ws = s.workspace_id
    where s.round_date is not null
      and s.round_date < current_date
      and s.app_status not in ('submitted', 'decided')
      and p.p_schools <> 'none'
    union all
    select r.workspace_id, r.due_date, r.title
    from requirements r join perms p on p.ws = r.workspace_id
    where r.due_date is not null
      and r.due_date < current_date
      and r.status not in ('done', 'na')
      and p.p_planning <> 'none'
    union all
    select t.workspace_id, t.due_date, t.title
    from tasks t join perms p on p.ws = t.workspace_id
    where t.due_date is not null
      and t.due_date < current_date
      and t.status <> 'done'
      and p.p_planning <> 'none'
    union all
    select sc.workspace_id, sc.deadline, sc.name
    from scholarships sc join perms p on p.ws = sc.workspace_id
    where sc.deadline is not null
      and sc.deadline < current_date
      and sc.status not in ('submitted', 'won', 'lost')
      and p.p_finance <> 'none'
  ),
  late_agg as (
    select ws,
      count(*)::int as n,
      min(d) as oldest,
      (array_agg(title order by d asc, title asc))[1] as oldest_title
    from late
    group by ws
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
    case when p.p_schools = 'none' then 0 else coalesce(sch.total, 0) end,
    case when p.p_schools = 'none' then 0 else coalesce(sch.submitted, 0) end,
    case when p.p_planning = 'none' then 0 else coalesce(req.total, 0) end,
    case when p.p_planning = 'none' then 0 else coalesce(req.done, 0) end,
    case when p.p_planning = 'none' then 0 else coalesce(req.overdue, 0) end,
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
    case when p.p_finance = 'none' then null else sch.net_price_total end,
    coalesce(late_agg.n, 0),
    late_agg.oldest,
    late_agg.oldest_title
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
  left join late_agg on late_agg.ws = p.ws
  left join act on act.ws = p.ws
  order by w.name;
$$;

-- Post-000037 default privileges revoke execute from public AND anon, so a
-- freshly created function is callable by nobody. Hand it back to the one
-- audience that has ever called it. (A `revoke` statement is not evidence — the
-- ACL is. smoke-grants asserts anon stays refused here.)
grant execute on function public.caseload_summary() to authenticated;
