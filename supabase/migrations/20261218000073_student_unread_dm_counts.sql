-- ============================================================================
-- "WHO WROTE TO ME?" ON COUNSELOR TODAY (#129).
--
-- The Messages badge (chat_unread_total, 000059) covers one workspace and
-- counts the family group chat too, so a counselor can't tell from Today which
-- student has written to them. This function returns, in ONE call, for every
-- workspace the caller can read, the number of unread messages the STUDENT
-- (the workspace owner, as in 000065/000072) sent to the caller in their
-- direct thread.
--
-- What counts (the CEO's conditions on #129):
--   * only kind = 'direct' conversations the caller is a participant in;
--   * only messages whose author is the workspace's owner, never the caller;
--   * only messages newer than the caller's own chat_reads marker for that
--     thread (all of them when there is no marker).
-- Group-chat messages, parent DMs and anything from a parent never count.
--
-- WHY SECURITY INVOKER IS THE ACCESS RULE. It runs as the caller, under the
-- caller's row-level security: chat_messages_select, conversations_select and
-- cp_select are chat_can_access(), which for a direct thread requires being a
-- participant AND a current member; chat_reads_select is user_id = auth.uid().
-- So a count can only cover messages the caller could already select, and a
-- removed or former counselor gets no row. No security definer function, and
-- no existing policy or function is changed.
--
-- ADDITIVE ONLY: one new function; no table, column, row or policy changes.
-- ============================================================================

create function public.student_unread_dm_counts()
returns table (
  workspace_id uuid,
  unread integer
)
language sql
stable
security invoker
set search_path = public
as $$
  select m.workspace_id, count(*)::int
  from chat_messages m
  join conversations c on c.id = m.conversation_id and c.kind = 'direct'
  join conversation_participants p
    on p.conversation_id = c.id and p.user_id = auth.uid()
  join workspaces w on w.id = m.workspace_id
  left join chat_reads r
    on r.conversation_id = m.conversation_id and r.user_id = auth.uid()
  where m.author_id = w.owner_id
    and m.author_id is distinct from auth.uid()
    and m.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz)
  group by m.workspace_id;
$$;

revoke execute on function public.student_unread_dm_counts() from public, anon;
grant execute on function public.student_unread_dm_counts() to authenticated;
