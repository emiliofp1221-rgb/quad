-- ============================================================================
-- EVERY UPCOMING DEADLINE ACROSS THE CASELOAD (#137).
--
-- caseload_summary (000065) gives each student ONE next_deadline, picked by
-- `distinct on (ws) … order by ws, d` — so same-day ties fall arbitrarily and
-- a student's other deadlines in the window never reach the counselor's Today
-- "Next fourteen days" panel. That function can't be changed (the release
-- vetter refuses drop and create or replace of an existing function), so this
-- one returns the items themselves, one row each:
--
--   * every open item due from today to today + p_days + 1 (the extra day
--     covers a browser whose date differs from the database's UTC date; the
--     client decides what counts as 0–14 days);
--   * plus each workspace's FIRST item after that, so the panel's "After that"
--     line can find the nearest later item even for a student with items
--     inside the window.
--
-- WHAT COUNTS. Exactly the kinds and filters of next_up in 000065: school
-- rounds (not submitted or decided; hidden schools stay in, as there),
-- requirements (not done or n/a) and scholarships (not submitted, won or
-- lost). No tasks or events. `considering` is true only for a school round
-- the student is still just considering; ties on a date order not-considering
-- first, then title, then kind, so the order is deterministic and matches the
-- roster's tie rule in the client.
--
-- p_days is clamped to 0–60, so a caller can't ask for an unbounded window.
--
-- WHY SECURITY INVOKER IS THE ACCESS RULE. It runs as the caller, under the
-- caller's row-level security: list_schools_select, requirements_select and
-- scholarships_select are can_view(workspace_id, 'schools' | 'planning' |
-- 'finance'), the same gates 000065 applies by hand with perm_level. On top,
-- every source is joined to the caller's own workspace_members rows, so only
-- workspaces the caller belongs to are ever returned. Refused to anon.
--
-- ADDITIVE ONLY: one new function; no table, column, row or policy changes.
-- ============================================================================

create function public.caseload_upcoming(p_days int default 14)
returns table (workspace_id uuid, due date, title text, kind text, considering boolean)
language sql stable security invoker set search_path = public
as $$
  with mine as (
    select m.workspace_id as ws from workspace_members m where m.user_id = auth.uid()
  ),
  dated as (
    select s.workspace_id as ws, s.round_date as d, s.name || ' deadline' as title,
           'round'::text as kind, (s.app_status = 'considering') as considering
    from list_schools s join mine on mine.ws = s.workspace_id
    where s.round_date >= current_date and s.app_status not in ('submitted', 'decided')
    union all
    select r.workspace_id, r.due_date, r.title, 'requirement', false
    from requirements r join mine on mine.ws = r.workspace_id
    where r.due_date >= current_date and r.status not in ('done', 'na')
    union all
    select sc.workspace_id, sc.deadline, sc.name, 'scholarship', false
    from scholarships sc join mine on mine.ws = sc.workspace_id
    where sc.deadline >= current_date and sc.status not in ('submitted', 'won', 'lost')
  ),
  ranked as (
    select ws, d, title, kind, considering,
      row_number() over (
        partition by ws, (d > current_date + least(greatest(p_days, 0), 60) + 1)
        order by d asc, considering asc, title asc, kind asc
      ) as rn
    from dated
  )
  select ws, d, title, kind, considering from ranked
  where d <= current_date + least(greatest(p_days, 0), 60) + 1 or rn = 1
  order by d asc, ws asc, considering asc, title asc, kind asc;
$$;
revoke execute on function public.caseload_upcoming(int) from public, anon;
grant execute on function public.caseload_upcoming(int) to authenticated;
