-- A real `teacher` role, and `viewer` goes back to being a viewer.
--
-- Migration 000013 gave `viewer` comment access on essays because the Teacher
-- persona was mapped onto it and a teacher who cannot leave feedback is inert.
-- That fixed the teacher by breaking the viewer: "viewer" should mean read-only,
-- full stop, and there was no way left to invite a genuine observer.
--
-- So the persona gets its own role instead of borrowing one. `teacher` is
-- `viewer` plus comment on essays; `viewer` is restored exactly as it was
-- before 000013.

-- ---------- widen the role enums ----------
alter table public.workspace_members
  drop constraint workspace_members_role_check;
alter table public.workspace_members
  add constraint workspace_members_role_check
  check (role in ('owner', 'supporter', 'advisor', 'teacher', 'viewer'));

alter table public.invites
  drop constraint invites_role_check;
alter table public.invites
  add constraint invites_role_check
  check (role in ('supporter', 'advisor', 'teacher', 'viewer'));

-- ---------- permissions ----------
-- Dual-implemented with defaultPerm() in src/lib/permissions.ts.
--
-- teacher = viewer + comment on essays. Reading an essay and reacting to it is
-- the whole job; everything else stays observation, and money and documents
-- stay out of reach entirely.
create or replace function public.default_perm(r text, module text)
returns text
language sql
immutable
as $$
  select case r
    when 'owner' then 'edit'
    when 'supporter' then case module
      when 'profile' then 'view'
      when 'docs' then 'view'
      else 'comment' end
    when 'advisor' then case module
      when 'finance' then 'none'
      when 'profile' then 'view'
      when 'decisions' then 'view'
      when 'docs' then 'view'
      else 'comment' end
    when 'teacher' then case module
      when 'finance' then 'none'
      when 'docs' then 'none'
      when 'essays' then 'comment'
      else 'view' end
    -- Restored to its pre-000013 shape: read-only everywhere it can see at all.
    when 'viewer' then case module
      when 'finance' then 'none'
      when 'docs' then 'none'
      else 'view' end
    else 'none' end;
$$;

-- ---------- persona switch ----------
-- dev_set_role() validates against a hard-coded list; without this the flask
-- toggle could not reach the new role.
-- Verbatim from migration 000011 except for the role list — the errcodes and
-- messages are asserted by smoke-devrole, and resetting `perms` alongside the
-- role is what keeps the persona under test a role rather than a hybrid.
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

  if new_role not in ('owner', 'supporter', 'advisor', 'teacher', 'viewer') then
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
