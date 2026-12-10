-- Fix for a regression introduced by 000021's L-8 change: the notifications_insert
-- guest branch JOINed essay_shares inside the RLS policy to read the share's
-- access level — but a guest cannot SELECT essay_shares, so that raw cross-table
-- check ran under the guest's own (empty) visibility and always returned false
-- (THE 000008 TRAP — SECURITY.md §2). A legitimate comment-level guest could no
-- longer notify the student.
--
-- Move the "does auth.uid() hold a share at >= this level in this workspace"
-- check into a SECURITY DEFINER helper (caller-scoped via auth.uid(), so it is
-- not a third-party oracle — same shape as the existing has_essay_share).
create or replace function public.has_workspace_share(ws uuid, min_access text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from essay_share_members m
    join essay_shares s on s.id = m.share_id
    where m.user_id = auth.uid()
      and m.workspace_id = ws
      and not coalesce(s.revoked, false)
      and (s.expires_at is null or s.expires_at > now())
      and (
        min_access = 'view'
        or (min_access = 'comment' and s.access in ('comment', 'edit'))
        or (min_access = 'edit' and s.access = 'edit')
      )
  );
$$;
grant execute on function public.has_workspace_share(uuid, text) to authenticated;

drop policy if exists "notifications_insert" on public.notifications;
create policy "notifications_insert" on public.notifications for insert
  with check (
    actor_id = auth.uid()
    and workspace_id is not null
    and user_id <> auth.uid()
    and (
      is_member(workspace_id)
      or has_workspace_share(workspace_id, 'comment')
    )
    and private.user_is_member(workspace_id, user_id)
  );
