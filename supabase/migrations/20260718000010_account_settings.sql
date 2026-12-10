-- Account settings: self-serve profile, data export and account deletion.
--
-- Deletion rule (Emilio's): a student deleting their account takes their own
-- college app with them; a counselor deleting theirs walks away without
-- touching the student's work. That distinction is OWNERSHIP, not role_hint —
-- workspaces you own are your record, workspaces you merely joined are not.

-- ---------- keep a departing collaborator's feedback readable ----------
-- comments.author_id was NOT NULL / ON DELETE CASCADE, so deleting a counselor
-- would rip every comment they ever left back out of the student's essays —
-- including the parents of live reply threads. Anonymize instead of cascade.
alter table public.comments
  alter column author_id drop not null;

alter table public.comments
  drop constraint comments_author_id_fkey;

alter table public.comments
  add constraint comments_author_id_fkey
  foreign key (author_id) references public.profiles (id) on delete set null;

-- The existing policies already behave correctly against a null author:
--   select  → `visibility = 'shared' or author_id = auth.uid()` keeps shared
--             comments readable and leaves orphaned private ones invisible.
--   update/ → `author_id = auth.uid()` yields NULL, so the workspace's own
--   delete    can_edit() branch remains the way these rows are managed.

-- ---------- account deletion ----------
create or replace function public.delete_account()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  owned_count int;
  left_count int;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- Private comments are personal notes nobody else can read; remove them
  -- rather than leave rows that no longer have a viewer.
  delete from public.comments
   where author_id = uid and visibility = 'private';

  -- The student case: workspaces this account owns are its own record.
  -- Deleting them cascades every workspace-scoped table.
  select count(*) into owned_count
    from public.workspaces where owner_id = uid;

  delete from public.workspaces where owner_id = uid;

  -- The counselor case: for workspaces owned by someone else, drop only the
  -- membership. The student's essays, drafts and shared comment threads stay.
  -- (Owned workspaces already cascaded their member rows above, so this only
  -- ever counts other people's workspaces.)
  select count(*) into left_count
    from public.workspace_members where user_id = uid;

  delete from public.workspace_members where user_id = uid;

  -- Identity last — public.profiles cascades from auth.users.
  delete from auth.users where id = uid;

  return jsonb_build_object(
    'workspaces_deleted', owned_count,
    'workspaces_left', left_count
  );
end;
$$;

revoke all on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;
