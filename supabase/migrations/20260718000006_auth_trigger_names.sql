-- Harden profile bootstrap for auth providers that don't send `name` in
-- user metadata (OAuth providers use `full_name`; email-OTP guests send
-- `name` via options.data). Falls back to the email local-part as before.
--
-- Down-script: restore the previous coalesce without `full_name` (init.sql:26).

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, name, email)
  values (
    new.id,
    coalesce(
      nullif(new.raw_user_meta_data ->> 'name', ''),
      nullif(new.raw_user_meta_data ->> 'full_name', ''),
      split_part(new.email, '@', 1)
    ),
    new.email
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
