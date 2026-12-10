-- ============================================================
-- Chat: let the workspace owner clear message history.
--
-- The original chat_messages_delete policy (migration 000016) allowed a message
-- author to delete only their OWN messages. That is right for "unsend", but it
-- gives nobody the ability to CLEAR a shared thread — the student cannot wipe
-- the team chat, only their own bubbles in it.
--
-- Widen delete to also cover the workspace owner, mirroring the comments model
-- (author OR module-editor). is_owner() is the existing SECURITY DEFINER helper
-- (role = 'owner' membership), so the cross-table lookup does NOT run under the
-- caller's row visibility — the 000008 trap. Nothing else changes: authors still
-- delete their own messages everywhere; the owner can additionally delete any
-- message in a conversation they can access (the team chat, and any DM they are
-- a participant of — chat_can_access already bars them from DMs between others).
-- ============================================================

drop policy if exists "chat_messages_delete" on public.chat_messages;
create policy "chat_messages_delete" on public.chat_messages for delete
  using (author_id = auth.uid() or is_owner(workspace_id));
