-- #15: a workspace owner could forge who an invite is "from".
--
-- `invites_all_owner` (init) was `for all` on `is_owner(workspace_id)` and
-- never looked at `created_by`, and the table kept its full insert/update
-- grants. So an owner could insert an invite naming ANY user id as
-- `created_by`, and `get_invite_info()` (callable by anon) would show the join
-- page as "<that person> invited you to join <workspace>". That is
-- impersonation of a trusted adult to a student, and an anon id -> name lookup.
--
-- The same open grant let an owner write `code`, `code_expires_at`,
-- `use_count` and `max_uses` directly, which bypasses the 15-minute,
-- single-use limits `create_invite_code()` sets on a join code.
--
-- The client writes exactly these columns:
--   insert: workspace_id, created_by, role, label, max_uses (src/lib/invites.ts)
--   update: revoked                                        (PeoplePage revoke)
-- Everything else (token, expiry, code, use count) is set by column defaults
-- or by the security definer RPCs, which run as the table owner and are not
-- affected by these grants or by RLS.

drop policy if exists "invites_all_owner" on public.invites;

drop policy if exists "invites_select_owner" on public.invites;
create policy "invites_select_owner" on public.invites for select
  using (is_owner(workspace_id));

drop policy if exists "invites_insert_owner" on public.invites;
create policy "invites_insert_owner" on public.invites for insert
  with check (is_owner(workspace_id) and created_by = (select auth.uid()));

drop policy if exists "invites_update_owner" on public.invites;
create policy "invites_update_owner" on public.invites for update
  using (is_owner(workspace_id)) with check (is_owner(workspace_id));

drop policy if exists "invites_delete_owner" on public.invites;
create policy "invites_delete_owner" on public.invites for delete
  using (is_owner(workspace_id));

revoke insert, update on public.invites from anon, authenticated;
grant insert (workspace_id, created_by, role, label, max_uses) on public.invites to authenticated;
grant update (revoked) on public.invites to authenticated;

-- Defence in depth, in case a later migration widens the update grant: the
-- identity of an invite never changes after it is made.
drop trigger if exists invites_no_rehome on public.invites;
create trigger invites_no_rehome
  before update on public.invites
  for each row execute function public.prevent_rehome('workspace_id', 'created_by', 'token', 'code');
