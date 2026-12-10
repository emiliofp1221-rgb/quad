-- Follow-up to 000059, caught by `scripts/smoke-account.mjs` before merge.
--
-- 000059 pinned the ownership columns that a lower-trust actor could rewrite to
-- claim or disown a row: `comments.author_id`, `scholarships.created_by`,
-- `essay_review_requests.requested_by`. It pinned them with the generic
-- `prevent_rehome()`, which refuses ANY change — and all three columns are
-- `references profiles(id) ON DELETE SET NULL`.
--
-- So `delete_account()` broke. Deleting the auth user fires the FK's SET NULL,
-- the SET NULL is an UPDATE, the trigger raises `immutable_column author_id`,
-- and the whole erasure aborts. A collaborator could no longer delete their
-- account at all. That is the opposite of what this sweep is for, and it is
-- exactly the documented model: CLAUDE.md says a null `author_id` IS a
-- collaborator who deleted their account, and their shared feedback survives
-- unattributed.
--
-- The distinction the guard actually wants is not "never changes" but **never
-- changes to someone else**. Becoming NULL is a person leaving; becoming a
-- different uuid is a person being impersonated. Only the second is an attack.
--
-- The class, worth keeping: *a column pinned by a trigger is also written by
-- every FK action that names it.* Before pinning a column, read its foreign
-- key — `ON DELETE SET NULL` and `ON UPDATE CASCADE` both arrive as an UPDATE
-- that no policy authored and no user asked for.

create or replace function public.prevent_rehome_nullable()
returns trigger language plpgsql set search_path = public as $$
declare
  col text;
  old_v text;
  new_v text;
begin
  foreach col in array tg_argv loop
    old_v := to_jsonb(old) ->> col;
    new_v := to_jsonb(new) ->> col;
    -- Clearing the column is how the database records a departed account
    -- (`on delete set null`). Re-pointing it at somebody else is impersonation.
    if new_v is null then
      continue;
    end if;
    if new_v is distinct from old_v then
      raise exception 'immutable_column % on %', col, tg_table_name
        using errcode = '42501';
    end if;
  end loop;
  return new;
end;
$$;

revoke execute on function public.prevent_rehome_nullable() from public, anon, authenticated;

-- comments: the pointers stay strictly immutable; authorship may only be cleared.
drop trigger if exists comments_no_rehome on public.comments;
create trigger comments_no_rehome
  before update on public.comments
  for each row execute function prevent_rehome(
    'workspace_id', 'entity_type', 'entity_id', 'draft_id', 'visibility');

drop trigger if exists comments_no_reattribute on public.comments;
create trigger comments_no_reattribute
  before update on public.comments
  for each row execute function prevent_rehome_nullable('author_id');

-- scholarships: same shape (`created_by` is ON DELETE SET NULL).
drop trigger if exists scholarships_no_rehome on public.scholarships;
create trigger scholarships_no_rehome
  before update on public.scholarships
  for each row execute function prevent_rehome('workspace_id');

drop trigger if exists scholarships_no_reattribute on public.scholarships;
create trigger scholarships_no_reattribute
  before update on public.scholarships
  for each row execute function prevent_rehome_nullable('created_by');

-- essay_review_requests: `requested_by` is SET NULL, `requested_of` is CASCADE
-- (the row goes with the person), so only the former needs the nullable form.
drop trigger if exists essay_review_requests_no_rehome on public.essay_review_requests;
create trigger essay_review_requests_no_rehome
  before update on public.essay_review_requests
  for each row execute function prevent_rehome(
    'workspace_id', 'essay_id', 'draft_id', 'requested_of');

drop trigger if exists essay_review_requests_no_reattribute on public.essay_review_requests;
create trigger essay_review_requests_no_reattribute
  before update on public.essay_review_requests
  for each row execute function prevent_rehome_nullable('requested_by');
