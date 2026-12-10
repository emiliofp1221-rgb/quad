-- ---------- workspace join codes ----------
-- A short, human-typeable alternative to the invite LINK. Same role, same
-- accept path (a new membership at the invite's role), but deliberately
-- short-lived: a code expires 15 minutes after it is minted. Codes ride the
-- existing `invites` row (a code-bearing invite) so revoke / max_uses /
-- use_count keep working unchanged. The row's `expires_at` is pinned to the
-- same 15-minute window so the auto-generated `token` never outlives the code.

alter table public.invites
  add column if not exists code text,
  add column if not exists code_expires_at timestamptz;

-- At most one invite may hold a given code string (guards a live collision;
-- expired rows keep their code but the generator simply picks another).
create unique index if not exists invites_code_key
  on public.invites (code) where code is not null;

-- Random 6-char code from an unambiguous alphabet (no I/O/0/1). Retries on the
-- vanishingly rare collision against any existing code.
create or replace function public.gen_invite_code()
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- 32 chars
  candidate text;
  attempts int := 0;
begin
  loop
    candidate := '';
    for i in 1..6 loop
      candidate := candidate || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from invites where code = candidate);
    attempts := attempts + 1;
    if attempts > 20 then
      raise exception 'code_generation_failed';
    end if;
  end loop;
  return candidate;
end;
$$;

-- Owner-only: mint a 15-minute join code for a workspace. Returns the code and
-- its expiry. Mirrors the `invites_all_owner` RLS check server-side because the
-- SECURITY DEFINER body bypasses RLS.
create or replace function public.create_invite_code(p_workspace uuid, p_role text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  new_code text;
  new_expires timestamptz := now() + interval '15 minutes';
begin
  if uid is null then
    raise exception 'not_authenticated';
  end if;
  if not exists (
    select 1 from workspace_members
    where workspace_id = p_workspace and user_id = uid and role = 'owner'
  ) then
    raise exception 'not_owner';
  end if;
  if p_role not in ('supporter', 'advisor', 'teacher', 'viewer') then
    raise exception 'invalid_role';
  end if;

  new_code := gen_invite_code();

  insert into invites (workspace_id, created_by, role, code, code_expires_at, expires_at, max_uses)
  values (p_workspace, uid, p_role, new_code, new_expires, new_expires, 1);

  return jsonb_build_object('code', new_code, 'expires_at', new_expires);
end;
$$;

-- Public preview shown in the join dialog before redeeming a code.
create or replace function public.get_invite_code_info(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  inv record;
begin
  select i.*, w.name as workspace_name, p.name as inviter_name
  into inv
  from invites i
  join workspaces w on w.id = i.workspace_id
  join profiles p on p.id = i.created_by
  where i.code = upper(trim(p_code)) and i.code is not null;

  if inv is null then
    return jsonb_build_object('valid', false, 'reason', 'not_found');
  end if;
  if inv.revoked then
    return jsonb_build_object('valid', false, 'reason', 'revoked');
  end if;
  if inv.code_expires_at is null or inv.code_expires_at < now() then
    return jsonb_build_object('valid', false, 'reason', 'expired');
  end if;
  if inv.use_count >= inv.max_uses then
    return jsonb_build_object('valid', false, 'reason', 'used');
  end if;

  return jsonb_build_object(
    'valid', true,
    'workspace_name', inv.workspace_name,
    'inviter_name', inv.inviter_name,
    'role', inv.role
  );
end;
$$;

-- Redeem a code: adds the caller as a member at the invite's role. Mirrors
-- accept_invite but keys on the code + its 15-minute window.
create or replace function public.accept_invite_code(p_code text)
returns uuid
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

  select * into inv from invites
  where code = upper(trim(p_code)) and code is not null
  for update;

  if inv is null then
    raise exception 'invite_not_found';
  end if;
  if inv.revoked
     or inv.code_expires_at is null
     or inv.code_expires_at < now()
     or inv.use_count >= inv.max_uses then
    raise exception 'invite_invalid';
  end if;

  if exists (
    select 1 from workspace_members
    where workspace_id = inv.workspace_id and user_id = auth.uid()
  ) then
    return inv.workspace_id;
  end if;

  insert into workspace_members (workspace_id, user_id, role)
  values (inv.workspace_id, auth.uid(), inv.role);

  update invites set use_count = use_count + 1 where id = inv.id;

  insert into notifications (user_id, workspace_id, actor_id, kind, title)
  select w.owner_id, inv.workspace_id, auth.uid(), 'joined',
         (select name from profiles where id = auth.uid()) || ' joined your workspace'
  from workspaces w where w.id = inv.workspace_id and w.owner_id <> auth.uid();

  return inv.workspace_id;
end;
$$;

-- Post-hardening default privileges revoke execute from anon; grant the
-- authenticated surface explicitly (the join dialog is in-app, never pre-auth).
grant execute on function public.gen_invite_code() to authenticated;
grant execute on function public.create_invite_code(uuid, text) to authenticated;
grant execute on function public.get_invite_code_info(text) to authenticated;
grant execute on function public.accept_invite_code(text) to authenticated;
