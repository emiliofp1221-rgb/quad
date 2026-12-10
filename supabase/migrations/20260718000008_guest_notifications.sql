-- Fix: guests' notifications to workspace members were rejected.
--
-- The notifications_insert policy verifies the recipient is a member of the
-- workspace with a raw subquery on workspace_members — which runs under the
-- CALLER's RLS. Guests can't see any workspace_members rows, so the check
-- always failed for them and a guest's comment never notified the student.
-- The recipient check now runs as SECURITY DEFINER.
--
-- Down-script: restore notifications_insert from 20260718000007 and drop
-- user_is_member(uuid, uuid).

create or replace function public.user_is_member(ws uuid, uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from workspace_members m where m.workspace_id = ws and m.user_id = uid
  );
$$;

drop policy "notifications_insert" on public.notifications;
create policy "notifications_insert" on public.notifications for insert
  with check (
    actor_id = auth.uid()
    and workspace_id is not null
    and (
      is_member(workspace_id)
      or exists (
        select 1 from public.essay_share_members m
        where m.user_id = auth.uid() and m.workspace_id = notifications.workspace_id
      )
    )
    and user_is_member(workspace_id, user_id)
  );
