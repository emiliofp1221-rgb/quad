-- =====================================================================
-- Only a counselor may mint a counselor invite.
--
-- Found by the 2026-07-30 UX audit (Class B1). `/app/students` was hidden from
-- a read-only Observer by the NAV and by nothing else — no route guard, no
-- component check, and an RPC that gated on `auth.uid() is null` alone. A
-- `viewer` — the one role whose entire definition is that it cannot write
-- anything anywhere — typed the URL, minted a real `counselor_invites` row,
-- reloaded to confirm it persisted, and revoked it. Two successful writes.
--
-- The route and the component are guarded client-side in the same change; this
-- is the layer that actually holds, because a client guard is a suggestion.
--
-- WHO COUNTS AS A COUNSELOR. Either of:
--   · they already hold `advisor` somewhere — they demonstrably advise someone;
--   · their profile says `role_hint = 'counselor'` — the studentless counselor
--     who has just signed up and has no memberships at all. CLAUDE.md is
--     explicit that the counselor onboarding step is the real front door for
--     minting the first invite link, so refusing them would close the product's
--     only way in.
--
-- `role_hint` is self-declared and stays that way: Quad does not verify that
-- anyone is a counselor, and this migration does not pretend to. What it stops
-- is a person sitting in someone else's workspace at a role that grants no
-- writes reaching a billing-bearing write path they were never shown.
--
-- Nothing is dropped, no column changes, no data touched — this is a
-- `create or replace` on one function body plus its grants.
-- =====================================================================

create or replace function public.create_counselor_invite(student_email text default null, label text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  inv record;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  -- SECURITY DEFINER, so these subqueries run as the definer and are not
  -- filtered by the caller's row visibility. That is the point: a viewer
  -- cannot see the advisor rows that would otherwise decide this for them.
  if not exists (
    select 1 from workspace_members wm
     where wm.user_id = auth.uid() and wm.role = 'advisor'
  ) and not exists (
    select 1 from profiles p
     where p.id = auth.uid() and p.role_hint = 'counselor'
  ) then
    raise exception 'not_a_counselor';
  end if;

  insert into counselor_invites (counselor_id, student_email, label)
  values (auth.uid(), nullif(trim(student_email), ''), nullif(trim(label), ''))
  returning * into inv;
  return jsonb_build_object('id', inv.id, 'token', inv.token, 'expires_at', inv.expires_at);
end;
$$;

-- PostgreSQL's built-in default for a function is EXECUTE TO PUBLIC, which
-- `anon` inherits, and `create or replace` re-applies it. Revoking the named
-- `anon` grant alone leaves PUBLIC in place — the ten-day no-op documented in
-- CLAUDE.md and migration 000049. Revoke PUBLIC explicitly, then grant.
revoke execute on function public.create_counselor_invite(text, text) from public, anon;
grant execute on function public.create_counselor_invite(text, text) to authenticated;
