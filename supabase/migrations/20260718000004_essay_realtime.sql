-- Per-essay private Realtime channels (Phase 2 of the collab rebuild).
-- Topic: essay:{essay_id}. Yjs updates + awareness (live carets) + refetch
-- pings travel as broadcast; presence lists who has the essay open.
--
-- Authorization = RLS on realtime.messages, checked at channel join:
--   receive (broadcast+presence): essay view access
--   send presence:                essay view access (view-only watchers appear by name)
--   send broadcast:               essay comment access (awareness carets, refetch pings)
-- Doc persistence stays edit-gated at the table layer (essay_doc_updates), so
-- a comment-level sender can never make a doc change durable.
--
-- The app's existing channels (db:{wsId}, presence:{wsId}) are NOT private
-- channels and bypass realtime.messages policies entirely — unaffected.
--
-- Down-script (rollback):
--   drop policy if exists "essay_channel_recv" on realtime.messages;
--   drop policy if exists "essay_channel_presence_send" on realtime.messages;
--   drop policy if exists "essay_channel_broadcast_send" on realtime.messages;
--   drop function if exists public.topic_essay_id(text);

-- Safe topic parser: 'essay:<uuid>' -> uuid, anything else -> null (deny).
create or replace function public.topic_essay_id(t text)
returns uuid
language plpgsql
immutable
as $$
begin
  if t like 'essay:%' then
    begin
      return substring(t from 7)::uuid;
    exception when others then
      return null;
    end;
  end if;
  return null;
end;
$$;

create policy "essay_channel_recv" on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and public.essay_access(public.topic_essay_id(realtime.topic()), 'view')
  );

create policy "essay_channel_presence_send" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension = 'presence'
    and public.essay_access(public.topic_essay_id(realtime.topic()), 'view')
  );

create policy "essay_channel_broadcast_send" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension = 'broadcast'
    and public.essay_access(public.topic_essay_id(realtime.topic()), 'comment')
  );
