-- ============================================================================
-- "LAST SEEN" NOW COUNTS THE STUDENT'S OWN CHAT MESSAGES (#101).
--
-- caseload_summary().student_last_active_at (000065) is the student's own last
-- action: their activity rows, their essay edits, their requests for a read.
-- Posting in chat writes none of those, so a student who had just written to
-- their counselor read "never" on the counselor's Today, right under the
-- message.
--
-- WHY A NEW FUNCTION, NOT A NEW caseload_summary(). The release tool only lets
-- a change `create or replace` a function that the same change created, and
-- caseload_summary() is security definer and granted to `authenticated`, which
-- a new security definer function may not be. So this is a separate, plain
-- (security invoker) function. The client takes the later of the two times
-- (src/lib/caseload.ts, fetchCaseload).
--
-- WHY SECURITY INVOKER IS THE ACCESS RULE. It runs as the caller, under the
-- caller's row-level security. chat_messages_select is
-- chat_can_access(conversation_id): the team chat for current members, a
-- direct thread only for its two participants. So a message the calling adult
-- can't read is not in the max(), and a counselor's or parent's "last seen"
-- can't move because of a direct thread between the student and someone else.
--
-- "Student" = the workspace owner, as in 000065. workspaces is read under the
-- caller's RLS too, so only workspaces the caller belongs to come back.
--
-- ADDITIVE ONLY: one new function; no table, column, row or policy changes.
-- ============================================================================

create function public.student_last_chat_at()
returns table (
  workspace_id uuid,
  last_chat_at timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  select m.workspace_id, max(m.created_at)
  from chat_messages m
  join workspaces w on w.id = m.workspace_id
  where m.author_id = w.owner_id
  group by m.workspace_id;
$$;

revoke execute on function public.student_last_chat_at() from public, anon;
grant execute on function public.student_last_chat_at() to authenticated;
