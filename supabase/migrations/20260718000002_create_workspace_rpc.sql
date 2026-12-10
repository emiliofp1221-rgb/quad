-- Workspace creation must be atomic: the owner membership row has to exist
-- before the workspace row can be selected back (RETURNING applies SELECT
-- policies), so both inserts happen inside one security-definer function.

create or replace function public.create_workspace(ws_name text, ws_grad_year int default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  wid uuid;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  insert into workspaces (name, owner_id, grad_year)
  values (ws_name, auth.uid(), ws_grad_year)
  returning id into wid;

  insert into workspace_members (workspace_id, user_id, role)
  values (wid, auth.uid(), 'owner');

  return wid;
end;
$$;

grant execute on function public.create_workspace(text, int) to authenticated;
