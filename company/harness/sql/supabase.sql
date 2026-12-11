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
--       3. anon POST /rest/v1/rpc/set_paused (and set_boost, set_usage_cap)  is denied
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
-- usage_report runs as the caller: row-level security limits it to the owner.
grant execute on function public.usage_report() to authenticated;

alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
-- Postgres grants EXECUTE on every new function to PUBLIC by default, in any schema; without this, a function made
-- between two runs of this file would be callable by anon through PUBLIC.
alter default privileges for role postgres revoke execute on functions from public;
