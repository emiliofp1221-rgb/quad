-- Tightening 000060, which was itself a fix to 000059. Recording the chain
-- because the shape of the mistake is the useful part.
--
-- 000059 pinned `comments.author_id` with the strict guard and broke
-- `delete_account()`, because that column is `ON DELETE SET NULL` and the
-- cascade arrives as an UPDATE. 000060 relaxed the guard to "may become NULL,
-- may never become somebody else" — which unbroke deletion, and left a smaller
-- hole open: an edit-share guest satisfies `comments_update` through the share
-- disjunct, so they could set a *member's* `author_id` to NULL and erase the
-- byline from the student's own comment. Not impersonation, but still an actor
-- rewriting authorship they do not own.
--
-- The real rule is narrower than either version. NULL is legitimate in exactly
-- one circumstance: **the author's account no longer exists.** PostgreSQL runs
-- a referential action after the parent row is gone, so at trigger time the
-- `profiles` row for a departing user is already deleted — which makes that
-- circumstance directly checkable rather than inferred.
--
-- The class: *"which values may this column take" is a weaker question than
-- "who is allowed to put them there, and why".* Both earlier attempts answered
-- the first. Reading the FK's referential action told us what the second
-- actually is.

create or replace function public.prevent_rehome_nullable()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  col text;
  old_v text;
  new_v text;
begin
  foreach col in array tg_argv loop
    old_v := to_jsonb(old) ->> col;
    new_v := to_jsonb(new) ->> col;
    if new_v is not distinct from old_v then
      continue;
    end if;
    -- Clearing is allowed only as the trace of a deleted account: the FK's
    -- `on delete set null` fires after the parent row is gone, so a missing
    -- profile is the signature of a real erasure. A caller blanking a byline
    -- by hand fails here, because that person still exists.
    if new_v is null
       and old_v is not null
       and not exists (select 1 from profiles p where p.id = old_v::uuid) then
      continue;
    end if;
    raise exception 'immutable_column % on %', col, tg_table_name
      using errcode = '42501';
  end loop;
  return new;
end;
$$;

revoke execute on function public.prevent_rehome_nullable() from public, anon, authenticated;
