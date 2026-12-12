-- Run on the quad-company Supabase project, after schema.sql:
--   psql "$NOTEBOOK_URL" -1 -v ON_ERROR_STOP=1 -v owner_email="..." -f sql/schema.sql -f sql/supabase.sql
-- -1 runs both files as one transaction: a bad owner_email (or any error) leaves nothing half-applied, so the
-- tables are never left open to the public key and the owner is never locked out.
-- The engine connects as the database owner and is not limited by these rules.
-- They make the dashboard's public key useless to anyone but the owner.
--
-- Safe to re-run. It MUST be re-run after every schema.sql change: tables created
-- later get no grants and no row-level security until this file runs again.
--
-- Setup-day checklist (in the Supabase dashboard, not in SQL):
--   * Keep "Confirm email" on.
--   * Sign in once as the owner, then turn off new sign-ups, anonymous sign-ins,
--     and every auth provider except email.
--   * Probe with the anon key, and expect all six of these (docs/company/setup-day-checklist.md has the commands):
--       1. anon GET  /rest/v1/settings        is denied (401 or 403, "permission denied")
--       2. anon POST /rest/v1/messages        is denied
--       3. anon POST /rest/v1/rpc/set_paused (and every other owner function: set_boost, owner_file, ...)  is denied
--       4. select has_schema_privilege('anon','private','usage')   is false
--       5. a throwaway signed-in user (not the owner) reads nothing
--       6. the owner, signed in, reads rows (GET /rest/v1/settings returns the one row): proves is_owner() can read auth.users

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.owner (email text primary key);
revoke all on private.owner from public, anon, authenticated;
delete from private.owner;
insert into private.owner (email) values (lower(:'owner_email'));

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.users u
    join private.owner o on o.email = lower(u.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null
  );
$$;

create or replace function public.set_paused(p boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  -- paused_reason explains a pause the company made itself (the breaker). The owner's own pause or resume replaces it.
  update public.settings set paused = p, paused_reason = null where id = 1;
end $$;

-- The owner's other dashboard controls. Each checks for the owner itself and validates as the engine does.
-- set_boost mirrors governor.ts setBoost: a cap from 0.5 to 0.9 that lasts until the next weekly reset (the seven_day
-- usage row's resets_at when it is in the future, else 7 days from now). recordRateLimit may end it sooner.
create or replace function public.set_boost(p_cap double precision) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare v_reset timestamptz; v_until timestamptz;
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_cap is null or not (p_cap >= 0.5 and p_cap <= 0.9) then
    raise exception 'boost cap must be between 0.5 and 0.9, got %', p_cap;
  end if;
  select resets_at into v_reset from public.usage where window_type = 'seven_day';
  v_until := case when v_reset > now() then v_reset else now() + interval '7 days' end;
  update public.settings set boost_cap = p_cap, boost_until = v_until where id = 1;
  return v_until;
end $$;

create or replace function public.clear_boost() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  update public.settings set boost_cap = null, boost_until = null where id = 1;
end $$;

create or replace function public.set_usage_cap(p_cap double precision) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_cap is null or not (p_cap >= 0.1 and p_cap <= 0.9) then
    raise exception 'usage cap must be between 0.1 and 0.9, got %', p_cap;
  end if;
  update public.settings set usage_cap = p_cap where id = 1;
end $$;

create or replace function public.set_max_concurrent(p_n integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_n is null or not (p_n between 1 and 10) then
    raise exception 'shifts at once must be between 1 and 10, got %', p_n;
  end if;
  update public.settings set max_concurrent = p_n where id = 1;
end $$;

-- The owner's focus line, which employees see in wide briefings (briefing.ts quotes it). Empty clears it.
create or replace function public.set_focus(p_text text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_text is null or char_length(btrim(p_text, E' \t\r\n')) > 200 then
    raise exception 'the focus line must be at most 200 characters';
  end if;
  update public.settings set owner_focus = btrim(p_text, E' \t\r\n') where id = 1;
end $$;

-- The owner pitches an idea or reports a bug, as file_idea / file_bug in actions.ts would (same kind, stage, and a bug
-- filed small for the product manager to size), but with the body as he wrote it. It queues no jobs: the dispatcher
-- starts the debate or the triage for an owner's item that has never had a job.
create or replace function public.owner_file(p_kind text, p_title text, p_body text, p_size text default 'medium',
  p_touches_data boolean default false) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_kind is null or p_kind not in ('idea', 'bug') then raise exception 'kind must be idea or bug, got %', p_kind; end if;
  if p_title is null or char_length(btrim(p_title, E' \t\r\n')) not between 3 and 120
     or btrim(p_title, E' \t\r\n') ~ '[[:cntrl:]]' then
    raise exception 'the title must be one line of 3 to 120 characters';
  end if;
  if p_body is null or p_body !~ '[^[:space:]]' or char_length(p_body) > 4000 then
    raise exception 'the body must be 1 to 4000 characters';
  end if;
  if p_size is null or p_size not in ('small', 'medium', 'large') then
    raise exception 'size must be small, medium or large, got %', p_size;
  end if;
  if p_touches_data is null then raise exception 'touches_data must be true or false'; end if;
  insert into public.work_items (kind, title, body, stage, author, size, touches_data)
  values (p_kind, btrim(p_title, E' \t\r\n'), p_body, case p_kind when 'idea' then 'debate' else 'decided' end, 'owner',
          case p_kind when 'idea' then p_size else 'small' end, p_touches_data)
  returning id into v_id;
  return v_id;
end $$;

-- The owner's note on a work item. Briefings show notes with author 'owner' under their own heading.
create or replace function public.owner_post(p_item bigint, p_body text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_item is null or not exists (select 1 from public.work_items where id = p_item) then
    raise exception 'there is no work item #%', p_item;
  end if;
  if p_body is null or p_body !~ '[^[:space:]]' or char_length(p_body) > 2000 then
    raise exception 'the body must be 1 to 2000 characters';
  end if;
  insert into public.messages (work_item, author, kind, body) values (p_item, 'owner', 'note', p_body) returning id into v_id;
  return v_id;
end $$;

-- Runs one of a role's routines now, as the dispatcher schedules them (kind routine:<name>, PRIORITY.routine = 60 in
-- jobs.ts). While one is already queued it returns that job instead of adding a second. A role or routine the roster
-- doesn't have is never picked by the dispatcher (it skips roles it doesn't know).
create or replace function public.owner_run_routine(p_role text, p_name text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_role is null or p_name is null or p_role !~ '^[a-z][a-z-]{0,39}$' or p_name !~ '^[a-z][a-z-]{0,39}$' then
    raise exception 'role and routine must be lowercase words joined by dashes';
  end if;
  -- One call at a time, so two quick clicks can't both find no queued job.
  perform pg_advisory_xact_lock(hashtext('public.owner_run_routine'));
  select id into v_id from public.jobs
   where role = p_role and kind = 'routine:' || p_name and work_item is null and employee is null and state = 'queued'
   order by id limit 1;
  if v_id is null then
    insert into public.jobs (role, kind, priority, not_before) values (p_role, 'routine:' || p_name, 60, now()) returning id into v_id;
  end if;
  return v_id;
end $$;

-- Puts an item's queued jobs next in line: priority 29, just ahead of fixes (PRIORITY.fix = 30) and behind checks and
-- releases. A job already at 29 or better keeps its priority, so a release (10) never moves. not_before is left as it
-- is: a due job keeps the hours it has waited (the dispatcher ages jobs by them, so resetting it would push the job
-- back), and a wait the engine set on purpose (CI retries, the look-back 30 minutes after a release, a shift's backoff)
-- still holds.
create or replace function public.owner_do_next(p_item bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_item is null or not exists (select 1 from public.work_items where id = p_item) then
    raise exception 'there is no work item #%', p_item;
  end if;
  update public.jobs set priority = 29
   where work_item = p_item and state = 'queued' and priority > 29;
end $$;

-- The dashboard's usage view: weighted tokens by employee (today and the last 7 days), by work item (7 days) and by
-- day (14 days), in UTC days like the governor. PostgREST returns at most 1000 rows, so the sums are made here.
-- It runs as the caller (no security definer), so row-level security leaves a non-owner empty lists.
create or replace function public.usage_report() returns jsonb
language sql stable set search_path = '' as $$
  with d as (select (now() at time zone 'utc')::date as today),
  s as (
    select sh.employee, sh.total_tokens as tokens, (sh.started_at at time zone 'utc')::date as day, j.work_item
      from public.shifts sh
      left join public.jobs j on j.id = sh.job
     where sh.started_at >= ((select today from d) - 13)::timestamp at time zone 'utc'
  )
  select jsonb_build_object(
    'by_employee', coalesce((select jsonb_agg(x order by x.week desc, x.employee) from (
       select s.employee,
              coalesce(sum(s.tokens) filter (where s.day = d.today), 0) as today,
              coalesce(sum(s.tokens) filter (where s.day > d.today - 7), 0) as week,
              count(*) filter (where s.day > d.today - 7) as shifts
         from s cross join d
        group by s.employee) x), '[]'::jsonb),
    'by_task', coalesce((select jsonb_agg(x order by x.tokens desc, x.work_item) from (
       select s.work_item, w.title, sum(s.tokens) as tokens, count(*) as shifts
         from s cross join d
         left join public.work_items w on w.id = s.work_item
        where s.day > d.today - 7
        group by s.work_item, w.title
        order by tokens desc
        limit 15) x), '[]'::jsonb),
    'by_day', coalesce((select jsonb_agg(x order by x.day) from (
       select s.day, sum(s.tokens) as tokens, count(*) as shifts from s group by s.day) x), '[]'::jsonb));
$$;

-- The dashboard's money view, written like usage_report: the last 30 UTC days of cost (cost_usd) and weighted tokens
-- (total_tokens) by employee, by work item (the 50 that cost most) and by day; by day also the raw token counts summed
-- over every model in shifts.tokens (the SDK's modelUsage), so the cache's share can be shown. A running shift's
-- tokens hold only {"reserved": n}, which is not a model and is skipped. Runs as the caller, under row-level security.
create or replace function public.cost_report() returns jsonb
language sql stable set search_path = '' as $$
  with d as (select (now() at time zone 'utc')::date as today),
  s as (
    select sh.employee, sh.total_tokens as tokens, sh.cost_usd::numeric as cost, (sh.started_at at time zone 'utc')::date as day,
           j.work_item, u.input, u.output, u.cache_read, u.cache_write
      from public.shifts sh
      left join public.jobs j on j.id = sh.job
      cross join lateral (
        select coalesce(sum((m.v->>'inputTokens')::numeric), 0) as input,
               coalesce(sum((m.v->>'outputTokens')::numeric), 0) as output,
               coalesce(sum((m.v->>'cacheReadInputTokens')::numeric), 0) as cache_read,
               coalesce(sum((m.v->>'cacheCreationInputTokens')::numeric), 0) as cache_write
          from jsonb_each(case when jsonb_typeof(sh.tokens) = 'object' then sh.tokens else '{}'::jsonb end) m(k, v)
         where jsonb_typeof(m.v) = 'object') u
     where sh.started_at >= ((select today from d) - 29)::timestamp at time zone 'utc'
  )
  select jsonb_build_object(
    'by_employee', coalesce((select jsonb_agg(x order by x.cost_usd desc, x.employee) from (
       select s.employee, round(sum(s.cost), 4) as cost_usd, sum(s.tokens) as tokens, count(*) as shifts
         from s group by s.employee) x), '[]'::jsonb),
    'by_task', coalesce((select jsonb_agg(x order by x.cost_usd desc, x.work_item) from (
       select s.work_item, w.title, round(sum(s.cost), 4) as cost_usd, sum(s.tokens) as tokens, count(*) as shifts
         from s
         left join public.work_items w on w.id = s.work_item
        group by s.work_item, w.title
        order by cost_usd desc
        limit 50) x), '[]'::jsonb),
    'by_day', coalesce((select jsonb_agg(x order by x.day) from (
       select s.day, round(sum(s.cost), 4) as cost_usd, sum(s.tokens) as tokens, count(*) as shifts,
              sum(s.input) as input_tokens, sum(s.output) as output_tokens,
              sum(s.cache_read) as cache_read_tokens, sum(s.cache_write) as cache_write_tokens
         from s group by s.day) x), '[]'::jsonb));
$$;

-- Row-level security and realtime, for every table in public.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists owner_read on public.%I', t);
    execute format('create policy owner_read on public.%I for select to authenticated using ((select public.is_owner()))', t);
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Grants: authenticated may only read; anon gets nothing.
revoke all on all tables in schema public from anon, authenticated;
grant select on all tables in schema public to authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant execute on function public.is_owner() to authenticated;
grant execute on function public.set_paused(boolean) to authenticated;
grant execute on function public.set_boost(double precision) to authenticated;
grant execute on function public.clear_boost() to authenticated;
grant execute on function public.set_usage_cap(double precision) to authenticated;
grant execute on function public.set_max_concurrent(integer) to authenticated;
grant execute on function public.set_focus(text) to authenticated;
grant execute on function public.owner_file(text, text, text, text, boolean) to authenticated;
grant execute on function public.owner_post(bigint, text) to authenticated;
grant execute on function public.owner_run_routine(text, text) to authenticated;
grant execute on function public.owner_do_next(bigint) to authenticated;
-- usage_report and cost_report run as the caller: row-level security limits them to the owner.
grant execute on function public.usage_report() to authenticated;
grant execute on function public.cost_report() to authenticated;

alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
-- Postgres grants EXECUTE on every new function to PUBLIC by default, in any schema; without this, a function made
-- between two runs of this file would be callable by anon through PUBLIC.
alter default privileges for role postgres revoke execute on functions from public;
