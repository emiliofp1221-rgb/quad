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
--       3. anon POST /rest/v1/rpc/set_paused  is denied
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
  update public.settings set paused = p where id = 1;
end $$;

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

alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
-- Postgres grants EXECUTE on every new function to PUBLIC by default, in any schema; without this, a function made
-- between two runs of this file would be callable by anon through PUBLIC.
alter default privileges for role postgres revoke execute on functions from public;
