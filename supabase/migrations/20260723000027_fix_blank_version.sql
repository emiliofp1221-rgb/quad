-- Fix: creating a BLANK essay version (create_essay_version with a null
-- p_from_draft_id) raised `record "src" is not assigned yet` (SQLSTATE 55000).
-- `src` was only populated inside the fork branch but referenced unconditionally
-- in the INSERT, so the blank path — "New version → Start blank" — always failed.
-- Replace the record with scalar seed vars that default to empty.
create or replace function public.create_essay_version(
  p_essay_id uuid, p_name text, p_from_draft_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  ws uuid;
  nextnum int;
  seed_content text := '';
  seed_rich jsonb := null;
  nid uuid;
begin
  if not essay_access(p_essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  select workspace_id into ws from essays where id = p_essay_id;
  if ws is null then
    raise exception 'no_essay';
  end if;
  select coalesce(max(draft_number), 0) + 1 into nextnum
  from essay_drafts where essay_id = p_essay_id;
  if p_from_draft_id is not null then
    select coalesce(content, ''), content_rich into seed_content, seed_rich
    from essay_drafts where id = p_from_draft_id and essay_id = p_essay_id;
  end if;
  insert into essay_drafts (essay_id, workspace_id, draft_number, name, content, content_rich, frozen)
  values (p_essay_id, ws, nextnum, nullif(btrim(coalesce(p_name, '')), ''),
          coalesce(seed_content, ''), seed_rich, false)
  returning id into nid;
  return nid;
end;
$$;

grant execute on function public.create_essay_version(uuid, text, uuid) to authenticated;
