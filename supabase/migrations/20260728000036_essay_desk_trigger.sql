-- Follow-up to 000035: install the desk guard trigger.
--
-- 000035 created `prevent_guest_desk_writes()` and both columns, and the
-- migration was recorded as applied — but `pg_trigger` showed no
-- `essays_desk_members_only` afterwards, and `scripts/smoke-desk.mjs` proved
-- the hole was live: a share-link guest with edit access could write
-- `on_deck_at` and `due_date` on somebody else's essay.
--
-- Re-issued here on its own so the DDL is unambiguous and the smoke test has
-- something to re-verify against. Additive only; nothing is dropped.

create or replace function public.prevent_guest_desk_writes()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if (new.on_deck_at is distinct from old.on_deck_at
      or new.due_date is distinct from old.due_date)
     and not public.is_member(new.workspace_id) then
    raise exception 'desk_is_members_only'
      using errcode = '42501';
  end if;
  return new;
end;
$fn$;

drop trigger if exists essays_desk_members_only on public.essays;

create trigger essays_desk_members_only
  before update on public.essays
  for each row
  execute function public.prevent_guest_desk_writes();
