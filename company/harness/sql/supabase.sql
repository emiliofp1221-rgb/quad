-- Run once on the quad-company Supabase project, after schema.sql:
--   psql "$NOTEBOOK_URL" -v owner_email="..." -f sql/schema.sql -f sql/supabase.sql
-- The engine connects as the database owner and is not limited by these rules.
-- They make the dashboard's public key useless to anyone but the owner.

create schema if not exists private;
create table if not exists private.owner (email text primary key);
insert into private.owner (email) values (:'owner_email') on conflict do nothing;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.owner o where o.email = (auth.jwt() ->> 'email'));
$$;

do $$
declare t text;
begin
  foreach t in array array['settings','employees','work_items','messages','reviews','decisions','jobs','shifts',
                           'events','usage','notebooks','roadmap','daily_summaries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists owner_read on public.%I', t);
    execute format('create policy owner_read on public.%I for select to authenticated using (public.is_owner())', t);
  end loop;
end $$;

create or replace function public.set_paused(p boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  update public.settings set paused = p where id = 1;
end $$;
revoke all on function public.set_paused(boolean) from public, anon;
grant execute on function public.set_paused(boolean) to authenticated;

alter publication supabase_realtime add table
  public.employees, public.events, public.work_items, public.reviews, public.usage, public.settings, public.messages, public.jobs;
