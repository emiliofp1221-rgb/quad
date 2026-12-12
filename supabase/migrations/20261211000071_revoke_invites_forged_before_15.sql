-- #23: revoke invites that were forged before #15's fix (20261211000070).
--
-- #15 stopped new forged `invites` rows but left existing ones alone. Before
-- it, an owner could write any column of an invite directly, so a row may
-- name someone else as the inviter, or be a join code that never expires.
-- This migration sets revoked = true on every unrevoked invite that the
-- legitimate paths could not have produced. It deletes nothing and changes no
-- other column, so running it again changes nothing more. A revoked invite is
-- refused by get_invite_info / get_invite_code_info ("revoked") and by
-- accept_invite / accept_invite_code ("invite_invalid") before anything else.
--
-- The legitimate paths:
--   * link invites: PeoplePage -> createInvite (src/lib/invites.ts) inserts
--     workspace_id, created_by = the owner, role, label, max_uses. RLS
--     (invites_all_owner) required the caller to be an owner. expires_at,
--     use_count, created_at, code and code_expires_at take their defaults
--     (expires_at = now() + 30 days, use_count = 0, created_at = now()).
--   * join codes: create_invite_code (20260723000026) always writes
--     created_by = the owner, code_expires_at = expires_at = now() + 15 min,
--     max_uses = 1.
--   * use_count only grows (accept_invite / accept_invite_code add 1).
--
-- Rules (an invite matching any of them is revoked):
--   r1 forged inviter: created_by is neither an owner member of the workspace
--      nor the workspace's owner_id. owner_id is accepted too because an owner
--      can legitimately lose the 'owner' membership role afterwards
--      (dev_set_role lets a developer demote themselves; members_update_owner
--      let an owner change roles).
--   r2 code shape: a code with no code_expires_at, or code_expires_at /
--      expires_at more than 15 minutes after created_at, or max_uses <> 1.
--   r3 link lifetime: a link (no code) whose expires_at is more than 30 days
--      after created_at.
--   r4 negative use_count.
--   r5 created_at in the future. created_at defaults to now() and the client
--      never sends it; a forged future created_at would otherwise hide a
--      years-long code or link from r2 and r3, which measure from created_at.
--
-- The NOTICE reports how many rows matched each rule (a row can match more
-- than one) and the total revoked, for the release notes. A non-zero r1 means
-- the #15 gap was used: raise it with counsel on #23.

do $$
declare
  r1 int; r2 int; r3 int; r4 int; r5 int; total int;
begin
  with flagged as (
    select
      i.id,
      (
        i.created_by is distinct from w.owner_id
        and not exists (
          select 1 from public.workspace_members m
          where m.workspace_id = i.workspace_id
            and m.user_id = i.created_by
            and m.role = 'owner'
        )
      ) as r1,
      (
        i.code is not null
        and (
          i.code_expires_at is null
          or i.code_expires_at > i.created_at + interval '15 minutes'
          or i.expires_at > i.created_at + interval '15 minutes'
          or i.max_uses <> 1
        )
      ) as r2,
      (
        i.code is null
        and i.expires_at > i.created_at + interval '30 days'
      ) as r3,
      (i.use_count < 0) as r4,
      (i.created_at > now()) as r5
    from public.invites i
    left join public.workspaces w on w.id = i.workspace_id
    where not i.revoked
  ),
  revoked as (
    update public.invites i
       set revoked = true
      from flagged f
     where i.id = f.id
       and (f.r1 or f.r2 or f.r3 or f.r4 or f.r5)
    returning f.r1, f.r2, f.r3, f.r4, f.r5
  )
  select
    count(*) filter (where revoked.r1),
    count(*) filter (where revoked.r2),
    count(*) filter (where revoked.r3),
    count(*) filter (where revoked.r4),
    count(*) filter (where revoked.r5),
    count(*)
  into r1, r2, r3, r4, r5, total
  from revoked;

  raise notice '#23 invites revoked: r1_forged_inviter=%, r2_code_shape=%, r3_link_lifetime=%, r4_negative_use_count=%, r5_future_created_at=%, total=%',
    r1, r2, r3, r4, r5, total;
end
$$;

-- Revocation is one-way (security review #128). In the #15 gap the forger is
-- an owner of the invite's workspace, and invites_all_owner lets an owner
-- update its invites, so without this the forger could set revoked = false
-- and undo the step above, or switch on a forged row they revoked themselves
-- beforehand (which the step above skips). The app never un-revokes
-- (PeoplePage.tsx:444 only sets true); an owner who wants an invite back makes
-- a new one. Applies to every caller, including the service role.
create or replace function public.invites_revoke_is_final()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.revoked and not new.revoked then
    raise exception 'invite_revoke_is_final'
      using errcode = '42501',
            hint = 'A revoked invite cannot be switched back on. Create a new invite.';
  end if;
  return new;
end
$$;
revoke all on function public.invites_revoke_is_final() from public, anon, authenticated;

drop trigger if exists invites_revoke_is_final on public.invites;
create trigger invites_revoke_is_final
  before update of revoked on public.invites
  for each row execute function public.invites_revoke_is_final();
