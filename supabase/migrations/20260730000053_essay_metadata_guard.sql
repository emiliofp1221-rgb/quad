-- An edit-share guest may write the essay. It may not redefine what the essay IS.
--
-- `essays_update` is `can_edit(workspace_id,'essays') OR has_essay_share(id,'edit')`
-- (via `essay_access`) and is **column-agnostic**, so an edit-grant share-link
-- guest — who is never a workspace member — reaches every column the policy does
-- not otherwise pin. 000035/000036 pinned the desk (`on_deck_at`, `due_date`) and
-- 000037/000038 pinned the structural pointers (`activity_entry_id`,
-- `list_school_id`, `active_draft_id`), but the essay's own DESCRIPTIVE metadata
-- was never pinned. So a guest could rename someone's essay, rewrite its prompt,
-- flip its `kind`, or move its `word_limit` with a single PostgREST PATCH:
--
--   PATCH /rest/v1/essays?id=eq.<victim> {"title":"…","word_limit":1}
--
-- Impact is integrity, not disclosure — the guest could already read and write
-- the prose. But `kind` decides whether an essay counts as a personal statement,
-- `word_limit` drives the over-limit warning the student writes against, and
-- `prompt` is the question they are answering. Silently rewriting any of them
-- corrupts the student's own record of the work.
--
-- Pre-existing, and reachable only by hand: no shipped UI offers these fields to
-- a guest (the workbench gates its Edit-info surface on
-- `editable && ctx.isWorkspaceMember`). That is exactly why it survived: the
-- client was the only thing holding the line, and the client is not a boundary.
--
-- ---------------------------------------------------------------------------
-- DELIBERATE CARVE-OUTS: `content` and `status` stay unpinned.
--
-- Both are written by the autosave of whoever is editing, and an edit-share
-- guest editing the prose is the flow the share exists for. Pinning either would
-- break guest editing outright — and `scripts/smoke-desk.mjs` asserts the guest
-- CAN still write `content`, precisely so a future guard cannot quietly take it
-- away and leave the other assertions vacuous.
--
-- SCOPED TO `auth.uid() is not null`, exactly like the structural branch it
-- copies. A null actor is the service role or an internal trigger, never a
-- share-link guest. 000037 gated the structural half on bare `not is_member(...)`
-- and broke essay creation for every script in `scripts/`, because
-- `create_initial_essay_draft()` updates the row it just seeded with no actor;
-- 000038 fixed it. Not worth re-learning.
--
-- Additive only: the desk, structural-pointer and active-draft-belongs branches
-- below are byte-identical to 000038. Nothing is dropped or relaxed.
-- ---------------------------------------------------------------------------

create or replace function public.prevent_guest_desk_writes()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  -- The desk belongs to the workspace, not to a share-link guest (000035/000036).
  if (new.on_deck_at is distinct from old.on_deck_at
      or new.due_date is distinct from old.due_date)
     and not public.is_member(new.workspace_id) then
    raise exception 'desk_is_members_only'
      using errcode = '42501';
  end if;

  -- Structural pointers are members-only too: an edit share is a grant to help
  -- write the essay, never to re-parent or delete it. Repointing
  -- activity_entry_id at an entry in the guest's OWN workspace and then deleting
  -- that entry destroys the victim's essay and every version through the FK
  -- cascade (verified live during the 2026-07-28 sweep).
  --
  -- Scoped to an actual signed-in caller: auth.uid() is null for the service
  -- role and for create_initial_essay_draft()'s internal UPDATE.
  if auth.uid() is not null
     and (new.activity_entry_id is distinct from old.activity_entry_id
          or new.list_school_id  is distinct from old.list_school_id
          or new.active_draft_id is distinct from old.active_draft_id)
     and not public.is_member(new.workspace_id) then
    raise exception 'essay_structure_is_members_only'
      using errcode = '42501';
  end if;

  -- The essay's DESCRIPTION is members-only: an edit share says "help me write
  -- this", not "decide what this is". content and status are deliberately absent
  -- from this list — see the header.
  if auth.uid() is not null
     and (new.title      is distinct from old.title
          or new.prompt  is distinct from old.prompt
          or new.kind    is distinct from old.kind
          or new.word_limit is distinct from old.word_limit)
     and not public.is_member(new.workspace_id) then
    raise exception 'essay_metadata_is_members_only'
      using errcode = '42501';
  end if;

  -- The current-version pointer must name a version OF THIS ESSAY, whoever is
  -- writing it. A cross-essay pointer is never legitimate and silently corrupts
  -- the workbench and the caseload counts.
  if new.active_draft_id is not null
     and new.active_draft_id is distinct from old.active_draft_id
     and not exists (
       select 1 from essay_drafts d
       where d.id = new.active_draft_id and d.essay_id = new.id
     ) then
    raise exception 'active_draft_must_belong_to_essay'
      using errcode = '23514';
  end if;

  return new;
end;
$fn$;

-- `create or replace` preserves the existing ACL, and 000037's
-- `revoke execute on all functions in schema public from public` already closed
-- this one. Restated so this file alone describes the intended end state — a
-- revoke statement is not evidence, so `scripts/smoke-grants.mjs` is what
-- confirms the ACL. Safe for a trigger function: EXECUTE is checked once at
-- CREATE TRIGGER, not at fire time (000046 documents the same reasoning), and
-- PostgREST does not expose `returns trigger` functions at all.
revoke execute on function public.prevent_guest_desk_writes() from public, anon;
