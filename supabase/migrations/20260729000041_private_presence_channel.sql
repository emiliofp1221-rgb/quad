-- Make `presence:{wsId}` a private channel.
--
-- Found by the 2026-07-28 sweep. `src/lib/workspace-context.tsx` opens
-- `presence:{wsId}` with no `private: true`, so it bypasses `realtime.messages`
-- policies entirely — the channel name is the only thing standing between a
-- stranger and the data on it, and the channel name is a workspace uuid that
-- `get_essay_share_info` hands to any share-link holder BEFORE they sign in.
--
-- So anyone ever sent an `/essay/:token` link — including a guest whose share was
-- later revoked, and a removed member — could join with the publishable anon key
-- from the JS bundle and receive, continuously: every online member's user id,
-- real display name, and current in-app path (`/app/aid`, `/app/decisions`,
-- `/app/essays/<id>`). That is a live activity trace of a minor, plus the roster
-- of the adults around them, to someone deliberately confined to one essay. They
-- could also `track()` a forged entry, so an invented name renders as "online".
--
-- Membership is the boundary, matching every other workspace-wide surface.
-- Modelled on the essay/version channel policies (000004 / 000021 / 000029):
-- receive is gated on the SELECT policy, `track()` on the INSERT policy, and
-- both are evaluated at channel join.

-- Topic parser. Pure string work — no table lookup, so unlike
-- `topic_version_essay` it is not a cross-tenant oracle and does not need to be
-- SECURITY DEFINER. Returns NULL for a malformed topic; `is_member(null)` is
-- false, so a junk topic fails closed.
create or replace function public.topic_presence_ws(t text)
returns uuid
language plpgsql
immutable
set search_path = public
as $fn$
begin
  if t like 'presence:%' then
    begin
      return substring(t from 10)::uuid;
    exception when others then
      return null;
    end;
  end if;
  return null;
end;
$fn$;

-- Nothing is executable by default any more (000037), so grant explicitly:
-- the RLS policies below are evaluated as the calling role.
revoke execute on function public.topic_presence_ws(text) from public, anon;
grant execute on function public.topic_presence_ws(text) to authenticated;

-- Receive: you must be a member of the workspace the topic names.
drop policy if exists "ws_presence_recv" on realtime.messages;
create policy "ws_presence_recv" on realtime.messages
  for select to authenticated
  using (
    extension = any (array['broadcast', 'presence'])
    and public.is_member(public.topic_presence_ws(realtime.topic()))
  );

-- Announce yourself: presence only. Deliberately NOT broadcast — this channel
-- carries `track()` and nothing else, and an unused broadcast grant on a
-- workspace-wide channel is the shape that produced M-5 and then HIGH-1.
drop policy if exists "ws_presence_send" on realtime.messages;
create policy "ws_presence_send" on realtime.messages
  for insert to authenticated
  with check (
    extension = 'presence'
    and public.is_member(public.topic_presence_ws(realtime.topic()))
  );
