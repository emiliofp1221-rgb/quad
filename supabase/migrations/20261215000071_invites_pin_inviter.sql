-- #15: a workspace owner could forge who an invite is "from".
--
-- `invites_all_owner` (init) is `for all` on `is_owner(workspace_id)` and never
-- looks at `created_by`. So an owner could insert an invite naming ANY user id
-- as `created_by`, and `get_invite_info()` (callable by anon) would show the
-- join page as "<that person> invited you to join <workspace>": impersonation
-- of a trusted adult to a student, and an anon id -> name lookup. The same
-- policy let an owner write `code`, `code_expires_at` and `use_count`
-- directly, bypassing the 15-minute, single-use limits of create_invite_code().
--
-- The release vetter allows no drop, revoke or trigger on an existing table,
-- so these two RESTRICTIVE policies narrow `invites_all_owner` instead:
--   insert: the caller must be the inviter, with no code, no uses, not revoked,
--           and an expiry no further out than the 30-day default. The client
--           (src/lib/invites.ts, from PeoplePage and OnboardingPage) sends only
--           workspace_id, created_by = session user, role, label, max_uses.
--   update: the row must end up revoked. The app's only direct update is
--           PeoplePage's revoke. Any other edit is refused, or lands on an
--           invite that every invite RPC treats as dead, and revoking is
--           one-way.
-- The invite RPCs are security definer and run as the table owner, so row
-- level security does not apply to them.

create policy invites_insert_honest on public.invites as restrictive for insert
  with check (
    created_by = auth.uid()
    and code is null
    and code_expires_at is null
    and use_count = 0
    and not revoked
    and expires_at <= now() + interval '30 days'
  );

create policy invites_update_revoke_only on public.invites as restrictive for update
  using (true) with check (revoked);
