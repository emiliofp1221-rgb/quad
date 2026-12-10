-- Developer account: switch your own membership role to test every persona.
--
-- Quad has four workspace roles and each one sees a materially different app.
-- Testing that used to mean keeping four real accounts and four invites alive.
-- This lets an allowlisted developer flip their OWN membership row between
-- roles, so the app under test is the real app: RLS, perm_level(), is_owner()
-- and the UI all answer from workspace_members.role, exactly as they would for
-- a real parent or counselor. Nothing here fakes a permission client-side.
--
-- Why an RPC and not a plain update: members_update_owner requires is_owner(),
-- which is itself membership-role-based. A developer who switched down to
-- 'viewer' would immediately lose the permission to switch back and would be
-- stranded. This function is security definer so the trip is round-trip.

-- ---------- allowlist ----------
-- Mirrored in src/lib/dev.ts (DEVELOPER_EMAILS) — keep the two in sync, same
-- rule as default_perm()/permissions.ts. This function is the authority; the
-- client copy only decides whether to render the toggle.
create or replace function public.developer_emails()
returns text[]
language sql
immutable
as $$
  select array['301352869+emiliofp1221-rgb@users.noreply.github.com', 'dev@quadtest.dev'];
$$;

create or replace function public.is_developer()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from auth.users u
    where u.id = auth.uid()
      and lower(u.email) = any (public.developer_emails())
  );
$$;

-- ---------- the switch ----------
create or replace function public.dev_set_role(ws uuid, new_role text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  is_ws_owner boolean;
  updated int;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  if not public.is_developer() then
    raise exception 'developer access required' using errcode = '42501';
  end if;

  if new_role not in ('owner', 'supporter', 'advisor', 'viewer') then
    raise exception 'invalid role: %', new_role using errcode = '22023';
  end if;

  -- Demoting yourself is always safe. Taking 'owner' is not: in a student's
  -- workspace that would be a privilege escalation dressed up as a dev tool.
  -- Bind it to actual ownership of the workspace record.
  select exists (
    select 1 from workspaces w where w.id = ws and w.owner_id = uid
  ) into is_ws_owner;

  if new_role = 'owner' and not is_ws_owner then
    raise exception 'cannot take owner in a workspace you do not own'
      using errcode = '42501';
  end if;

  -- perms is reset alongside the role: a leftover per-module override would
  -- mask default_perm() and the persona under test would be a hybrid, not the
  -- role. Developer memberships are disposable, so clearing is the right call.
  update workspace_members
     set role = new_role, perms = '{}'::jsonb
   where workspace_id = ws and user_id = uid;

  get diagnostics updated = row_count;
  if updated = 0 then
    raise exception 'not a member of workspace %', ws using errcode = '42501';
  end if;

  return jsonb_build_object('workspace_id', ws, 'role', new_role);
end;
$$;

revoke execute on function public.dev_set_role(uuid, text) from public, anon;
grant execute on function public.dev_set_role(uuid, text) to authenticated;
revoke execute on function public.is_developer() from public, anon;
grant execute on function public.is_developer() to authenticated;
