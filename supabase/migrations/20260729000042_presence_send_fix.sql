-- Follow-up to 000041: presence `track()` needs the broadcast write check too.
--
-- 000041 gated the INSERT policy on `extension = 'presence'` only, reasoning
-- that this channel carries nothing but `track()`. Members could then JOIN (the
-- SELECT policy passed) but their `track()` was rejected, so `presenceState()`
-- came back empty on every client — presence was silently dead: no "who's online"
-- anywhere in the app, and no error surfaced to the user.
--
-- Realtime evaluates write permission at join time using a `broadcast` message,
-- so a channel whose members must publish presence needs `broadcast` accepted on
-- INSERT. That is why the essay/version channels each carry BOTH a `_broadcast_send`
-- and a `_presence_send` policy rather than presence alone.
--
-- Widening this is safe here in a way it was NOT for the essay channels. M-5 and
-- HIGH-1 were about a LOWER-privileged actor (comment-level, or a share guest)
-- gaining edit-level power over a document — the gate had to sit above the
-- capability. This channel's gate is `is_member`, and everything it carries is
-- membership-level, so there is no privilege boundary to cross: a member who can
-- publish here can already chat in the workspace. Non-members and share-link
-- guests remain refused by `is_member`, which is the whole point of 000041.

drop policy if exists "ws_presence_send" on realtime.messages;
create policy "ws_presence_send" on realtime.messages
  for insert to authenticated
  with check (
    extension = any (array['broadcast', 'presence'])
    and public.is_member(public.topic_presence_ws(realtime.topic()))
  );
