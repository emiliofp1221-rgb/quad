-- ============================================================================
-- FOUR FACTS THE HOME SCREENS WERE GUESSING AT.
--
-- Found by the October 2026 evaluation (shots/council/2026-10-07). Every adult
-- first screen is drawn from caseload_summary(), and four of the things those
-- screens say could not be said truthfully from what the function returned.
--
--   1. "GONE QUIET" / "LAST SEEN" COUNTED THE WRONG PEOPLE.
--      `last_activity_at` is the newest `activity` row by ANY actor. Writing an
--      essay logs nothing (autosave does not write to `activity`); an adult's
--      comment does. So a student who wrote every night read "quiet 21d", and a
--      silent student read "today" the moment the counselor commented — the
--      walker watched "1 Gone quiet" turn into "Nobody has gone dark" after his
--      own comment.
--      NEW COLUMN `student_last_active_at`: the STUDENT's own last action —
--      their activity rows, their edits to their own essays, their requests for
--      a read. `last_activity_at` is unchanged and still returned.
--
--   2. "TYPICAL COST A YEAR" HAD NO HONEST DIVISOR.
--      `net_price_total` is the sum of the net-price estimates that exist; the
--      parent's page divided it by every school on the list. Seven estimates
--      from $16,200 to $31,200 on a ten-school list printed $16,020 — lower
--      than the cheapest of them.
--      NEW COLUMN `net_price_count`: how many schools have an estimate. Gated
--      on finance exactly as `net_price_total` is.
--
--   3. A STALE DATE COULD NOT BE TOLD FROM YESTERDAY'S.
--      Only `overdue_oldest` came back, so "Start with …" ranked on the COUNT
--      of late items: five dates that slipped last cycle on schools nobody ever
--      marked submitted outranked an application due in four days.
--      NEW COLUMN `overdue_newest`: the date of the most recent slip.
--
--   4. NOTHING SAID WHAT THE NAMED LATE ITEM WAS.
--      A passed application round needs its own sentence ("did it go in?") and
--      the client could not tell a round from a chore without parsing a title.
--      NEW COLUMN `overdue_kind`: the kind of the item `overdue_title` names.
--
-- TWO THINGS CHANGE IN MEANING, deliberately:
--
--   · `overdue_title` names the most consequential item as before (application
--     commitments before chores), but within a kind it is now the most RECENT
--     one, not the oldest. 000052 took the oldest, which let a date from last
--     cycle headline a row above a form that slipped on Tuesday.
--
--   · `late` gains a fifth source: an essay's own target date
--     (`essays.due_date`) that has passed on an essay not yet final, gated on
--     essays. The Planner has always listed these under "Slipped past"; the
--     roll-up did not count them, so the two disagreed about the same student.
--     This is the ONE definition of late written in SQL — open, dated before
--     today, never a calendar event — and it mirrors `standing()` in
--     src/lib/deadlines-shape.ts. Change one and you owe the other.
--     (`on_deck_at` is NOT read here and must never be: a pick is not a date.)
--
-- Nothing else moves. Every existing column keeps its position and its
-- arithmetic; the four new ones are appended, and the client types them
-- OPTIONAL with a fallback each (src/lib/caseload-signals.ts), so the UI is
-- correct against 000052 and simply more precise against this.
--
-- ADDITIVE ONLY: no table, column or row is dropped or rewritten.
--
-- A `returns table` signature cannot gain a column via `create or replace`, so
-- this drops and recreates — which means the built-in `EXECUTE TO PUBLIC` comes
-- back and has to be revoked EXPLICITLY (revoking the named `anon` grant alone
-- is a no-op against PUBLIC; see CLAUDE.md and migration 000049).
-- Re-run scripts/smoke-caseload.mjs and scripts/smoke-grants.mjs after this.
--
-- NOT APPLIED when written: the database was paused, so this has never run.
-- The client is safe to ship ahead of it — every new column is optional there —
-- but until `supabase db push` applies it, "Gone quiet" is labelled "Nothing
-- logged" (it is still measuring anybody's activity) and the parent's "Typical
-- cost a year" card is not drawn at all (there is no honest divisor yet).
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
  overdue_title text,
  next_deadline_kind text,
  overdue_newest date,
  overdue_kind text,
  student_last_active_at timestamptz,
  net_price_count int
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
      sum(lf.net_price) as net_price_total,
      -- How many schools HAVE an estimate: the divisor the sum needs.
      count(lf.net_price)::int as net_price_count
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
           s.name || ' deadline' as title, 'round'::text as kind
    from list_schools s join perms p on p.ws = s.workspace_id
    where s.round_date is not null
      and s.app_status not in ('submitted', 'decided')
      and p.p_schools <> 'none'
    union all
    select r.workspace_id, r.due_date, r.title, 'requirement'
    from requirements r join perms p on p.ws = r.workspace_id
    where r.due_date is not null
      and r.status not in ('done', 'na')
      and p.p_planning <> 'none'
    union all
    select t.workspace_id, t.due_date, t.title, 'task'
    from tasks t join perms p on p.ws = t.workspace_id
    where t.due_date is not null
      and t.status <> 'done'
      and p.p_planning <> 'none'
    union all
    select e.workspace_id, e.date, e.title, 'event'
    from events e join perms p on p.ws = e.workspace_id
    where p.p_planning <> 'none'
    union all
    select sc.workspace_id, sc.deadline, sc.name, 'scholarship'
    from scholarships sc join perms p on p.ws = sc.workspace_id
    where sc.deadline is not null
      and sc.status not in ('submitted', 'won', 'lost')
      and p.p_finance <> 'none'
  ),
  -- APPLICATION COMMITMENTS ONLY (unchanged from 000052).
  next_up as (
    select distinct on (ws) ws, d, title, kind
    from dated
    where d >= current_date
      and kind in ('round', 'requirement', 'scholarship')
    order by ws, d asc
  ),
  -- THE ONE DEFINITION OF LATE: open, dated before today, never a calendar
  -- event (a date, not a debt). Mirrors standing() in deadlines-shape.ts.
  late as (
    select s.workspace_id as ws, s.round_date as d,
           s.name || ' deadline' as title, 'round'::text as kind
    from list_schools s join perms p on p.ws = s.workspace_id
    where s.round_date is not null
      and s.round_date < current_date
      and s.app_status not in ('submitted', 'decided')
      and p.p_schools <> 'none'
    union all
    select r.workspace_id, r.due_date, r.title, 'requirement'
    from requirements r join perms p on p.ws = r.workspace_id
    where r.due_date is not null
      and r.due_date < current_date
      and r.status not in ('done', 'na')
      and p.p_planning <> 'none'
    union all
    select t.workspace_id, t.due_date, t.title, 'task'
    from tasks t join perms p on p.ws = t.workspace_id
    where t.due_date is not null
      and t.due_date < current_date
      and t.status <> 'done'
      and p.p_planning <> 'none'
    union all
    select sc.workspace_id, sc.deadline, sc.name, 'scholarship'
    from scholarships sc join perms p on p.ws = sc.workspace_id
    where sc.deadline is not null
      and sc.deadline < current_date
      and sc.status not in ('submitted', 'won', 'lost')
      and p.p_finance <> 'none'
    union all
    -- NEW: a target date the student set on a piece of writing. `due_date`
    -- only — never `on_deck_at`.
    select e.workspace_id, e.due_date, e.title, 'essay'
    from essays e join perms p on p.ws = e.workspace_id
    where e.due_date is not null
      and e.due_date < current_date
      and e.status <> 'final'
      and p.p_essays <> 'none'
  ),
  late_ranked as (
    select ws, d, title, kind,
      row_number() over (
        partition by ws
        order by
          -- Most consequential first: what a college set, then what a
          -- checklist or a funder set, then a plan somebody made.
          (case kind
             when 'round' then 0
             when 'requirement' then 1
             when 'scholarship' then 1
             else 2
           end) asc,
          -- …and within that, the most RECENT slip — the one still worth
          -- chasing. 000052 took the oldest.
          d desc,
          title asc
      ) as rn
    from late
  ),
  late_agg as (
    select ws,
      count(*)::int as n,
      min(d) as oldest,
      max(d) as newest,
      max(title) filter (where rn = 1) as lead_title,
      max(kind) filter (where rn = 1) as lead_kind
    from late_ranked
    group by ws
  ),
  act as (
    select a.workspace_id as ws, max(a.created_at) as last_at
    from activity a join mine on mine.ws = a.workspace_id
    group by a.workspace_id
  ),
  -- NEW: the student's OWN last action, three ways. Each is "the workspace
  -- owner did this", which is what "last seen" was always meant to say.
  own_act as (
    select a.workspace_id as ws, max(a.created_at) as at
    from activity a
    join mine on mine.ws = a.workspace_id
    join workspaces w on w.id = a.workspace_id
    where a.actor_id = w.owner_id
    group by a.workspace_id
  ),
  own_edit as (
    select e.workspace_id as ws, max(e.last_edited_at) as at
    from essays e
    join perms p on p.ws = e.workspace_id
    join workspaces w on w.id = e.workspace_id
    where e.last_edited_by = w.owner_id
      and e.last_edited_at is not null
      and p.p_essays <> 'none'
    group by e.workspace_id
  ),
  own_ask as (
    select r.workspace_id as ws, max(r.created_at) as at
    from essay_review_requests r
    join perms p on p.ws = r.workspace_id
    join workspaces w on w.id = r.workspace_id
    where r.requested_by = w.owner_id
      and p.p_essays <> 'none'
    group by r.workspace_id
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
    late_agg.lead_title,
    next_up.kind,
    late_agg.newest,
    late_agg.lead_kind,
    -- greatest() skips nulls, so this is null only when the student has done
    -- none of the three — which the client renders as "never".
    greatest(own_act.at, own_edit.at, own_ask.at),
    -- Null wherever the total is: no finance access, or nothing entered.
    case
      when p.p_finance = 'none' or sch.net_price_total is null then null
      else sch.net_price_count
    end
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
  left join own_act on own_act.ws = p.ws
  left join own_edit on own_edit.ws = p.ws
  left join own_ask on own_ask.ws = p.ws
  order by w.name;
$$;

-- A recreated function comes back with PostgreSQL's built-in EXECUTE TO PUBLIC.
-- Revoke PUBLIC explicitly — revoking the named `anon` grant is a no-op against
-- it — then hand execute to the one audience that has ever called this.
revoke execute on function public.caseload_summary() from public, anon;
grant execute on function public.caseload_summary() to authenticated;
