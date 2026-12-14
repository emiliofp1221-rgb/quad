-- #13: a one-time 13+ confirmation for accounts that signed up without one.
--
-- Google sign-in never sends age_attested, so handle_new_user records every
-- Google account in signup_attestations as age_attested = false. The app now
-- asks those accounts once ("Are you 13 or older?") and records the answer
-- here.
--
-- Why a new table and not an update to signup_attestations: that table is
-- written only by handle_new_user and has no update policy, and a migration may
-- only narrow access on an existing table. A new insert-only table gives the
-- same guarantees the plan asks for:
--   * own row only: insert is checked against auth.uid();
--   * server clock: confirmed_at must equal now(), the transaction's own time,
--     so a client can't backdate or postdate it;
--   * false -> true only: there is no update or delete policy, so once a row
--     exists nobody can change or remove it from the client. It goes only when
--     the account goes (delete_account removes auth.users, which cascades).
--
-- An account counts as confirmed when signup_attestations.age_attested is true
-- (email sign-up) OR it has a row here (age_confirmed()).

create table public.age_confirmations (
  user_id uuid primary key references auth.users (id) on delete cascade,
  confirmed_at timestamptz not null default now()
);

alter table public.age_confirmations enable row level security;

create policy age_confirmations_select on public.age_confirmations
  for select to authenticated
  using (user_id = auth.uid());

create policy age_confirmations_insert on public.age_confirmations
  for insert to authenticated
  with check (user_id = auth.uid() and confirmed_at = now());

-- No update and no delete policy, on purpose: a confirmation can't be undone
-- or moved to another account.

-- Has the signed-in account confirmed it is 13 or older, at sign-up or since?
-- Security invoker: it reads both tables under their select-own policies.
create function public.age_confirmed()
returns boolean
language sql
stable
security invoker
as $$
  select coalesce(
    (select a.age_attested from public.signup_attestations a where a.user_id = auth.uid()),
    false
  )
  or exists (select 1 from public.age_confirmations c where c.user_id = auth.uid());
$$;

-- Record the signed-in account's confirmation with the server's clock.
-- Security invoker: the insert runs under age_confirmations_insert, so it can
-- only ever write the caller's own row. Calling it twice changes nothing.
create function public.confirm_age()
returns void
language sql
volatile
security invoker
as $$
  insert into public.age_confirmations (user_id) values (auth.uid())
  on conflict (user_id) do nothing;
$$;

revoke execute on function public.age_confirmed() from public, anon;
grant execute on function public.age_confirmed() to authenticated;
revoke execute on function public.confirm_age() from public, anon;
grant execute on function public.confirm_age() to authenticated;
