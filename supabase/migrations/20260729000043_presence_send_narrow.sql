-- Re-narrow the presence write policy: 000042 was based on a bad test.
--
-- 000041 gated INSERT on `extension = 'presence'`. A verification script then
-- reported that members could join but saw nobody, so 000042 widened the policy
-- to accept `broadcast` as well, on the theory that Realtime performs its write
-- check with a broadcast message.
--
-- That was wrong. The script never bound a `presence: sync` listener, so
-- supabase-js was not maintaining `presenceState()` at all — it would have shown
-- an empty roster on a plain public channel too, which a control run confirmed.
-- The channel was never broken and 000041's narrow policy was never the problem.
--
-- Put it back to presence-only: this channel carries `track()` and nothing else,
-- so an unused broadcast write grant on a workspace-wide channel is exactly the
-- shape that produced M-5 and then HIGH-1. Least privilege, verified rather than
-- assumed this time.

drop policy if exists "ws_presence_send" on realtime.messages;
create policy "ws_presence_send" on realtime.messages
  for insert to authenticated
  with check (
    extension = 'presence'
    and public.is_member(public.topic_presence_ws(realtime.topic()))
  );
