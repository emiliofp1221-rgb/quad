-- Profile tab rework (v0.13.0): a richer academic snapshot.
--
--   * test_scores  — every SAT / ACT / AP / PSAT sitting AND planned future
--     tests with goal scores. The SAT superscore (best EBRW + best Math across
--     all taken sittings) is computed client-side; the rows are the source.
--   * courses      — individual classes with grade level, term, grade, and
--     course level (regular / honors / AP / dual-enrollment / IB), arranged
--     into a per-grade chart on the profile.
--   * essays gains a link back to an activity/honor entry so the "position" and
--     "description" for an activity can be drafted with the FULL essay surface
--     (Yjs collab, inline comments, drafts, reviews). Two linked essays per
--     entry — activity_section in ('position','description') — appear in the
--     writing tab grouped under the entry's name.
--
-- All three ride the existing `profile` / `essays` module permissions; no new
-- role or module, so default_perm() / permissions.ts are untouched. Because the
-- linked essays are real rows, caseload_summary() is amended to leave them out
-- of a supporter's essay counts (they are activity supporting-writing, not
-- application essays) — hence the function is re-created below. Re-run
-- smoke-caseload after this migration.
--
-- Down-script (rollback):
--   alter publication supabase_realtime drop table public.test_scores, public.courses;
--   drop table if exists public.test_scores;
--   drop table if exists public.courses;
--   alter table public.essays drop column if exists activity_entry_id;
--   alter table public.essays drop column if exists activity_section;
--   alter table public.essays drop constraint if exists essays_kind_check;
--   alter table public.essays add constraint essays_kind_check
--     check (kind in ('personal','supplement','scholarship','other'));
--   (then restore caseload_summary from migration 000013)

-- ---------- test scores ----------
create table public.test_scores (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('sat', 'act', 'ap', 'psat')),
  -- AP subject / a free label; empty for the single-total tests.
  subject text not null default '',
  -- section1: SAT EBRW · ACT composite · PSAT total · AP score (1-5)
  -- section2: SAT Math (null for every other kind)
  section1 int,
  section2 int,
  test_date date,
  -- A planned/upcoming test whose scores are a goal rather than a result.
  planned boolean not null default false,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index test_scores_workspace_idx on public.test_scores (workspace_id, kind, position);

alter table public.test_scores enable row level security;

create policy "test_scores_select" on public.test_scores for select
  using (can_view(workspace_id, 'profile'));
create policy "test_scores_insert" on public.test_scores for insert
  with check (can_edit(workspace_id, 'profile'));
create policy "test_scores_update" on public.test_scores for update
  using (can_edit(workspace_id, 'profile')) with check (can_edit(workspace_id, 'profile'));
create policy "test_scores_delete" on public.test_scores for delete
  using (can_edit(workspace_id, 'profile'));

-- ---------- individual classes ----------
create table public.courses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  grade_level int,   -- 9..12, or null for "other"
  term text not null default 'full_year' check (term in ('full_year', 's1', 's2')),
  grade text not null default '',   -- letter or number, e.g. 'A', 'A-', '95'
  level text not null default 'regular'
    check (level in ('regular', 'honors', 'ap', 'dual_enrollment', 'ib')),
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index courses_workspace_idx on public.courses (workspace_id, grade_level, position);

alter table public.courses enable row level security;

create policy "courses_select" on public.courses for select
  using (can_view(workspace_id, 'profile'));
create policy "courses_insert" on public.courses for insert
  with check (can_edit(workspace_id, 'profile'));
create policy "courses_update" on public.courses for update
  using (can_edit(workspace_id, 'profile')) with check (can_edit(workspace_id, 'profile'));
create policy "courses_delete" on public.courses for delete
  using (can_edit(workspace_id, 'profile'));

-- ---------- link essays back to an activity/honor entry ----------
alter table public.essays
  add column if not exists activity_entry_id uuid
    references public.activities_entries (id) on delete cascade,
  add column if not exists activity_section text
    check (activity_section in ('position', 'description'));

create index if not exists essays_activity_idx on public.essays (activity_entry_id);

-- At most one essay per (entry, section). NULLs are distinct in a Postgres
-- unique index, so ordinary essays (both columns null) are unaffected; this
-- only stops a save-then-navigate race from creating a second 'position' or
-- 'description' draft for the same entry.
create unique index if not exists essays_activity_section_idx
  on public.essays (activity_entry_id, activity_section);

-- Allow the new 'activity' kind (both activities and honors use it; the linked
-- entry's own kind distinguishes them).
alter table public.essays drop constraint if exists essays_kind_check;
alter table public.essays add constraint essays_kind_check
  check (kind in ('personal', 'supplement', 'scholarship', 'other', 'activity'));

-- ---------- updated_at maintenance for the new tables ----------
create trigger set_updated_at before update on public.test_scores
  for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.courses
  for each row execute function public.set_updated_at();

-- ---------- realtime ----------
alter publication supabase_realtime add table
  public.test_scores,
  public.courses;

-- ---------- caseload_summary: activity supporting-writing is not an essay ----------
-- Re-created verbatim from migration 000013 with one change: the essays rollup
-- now excludes activity-linked rows, so a supporter's essay counts stay about
-- the application essays, not the position/description drafts behind an activity.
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
