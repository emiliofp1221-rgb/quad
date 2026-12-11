-- Three gaps in the database rules that the 2026-10-07 council's own chairs
-- filed and nobody had run (CRITIC.md, claim 10). Each is proven below from the
-- DDL — the final text of every policy named here was obtained by replaying
-- all migrations in order, not by reading one file. None has been run against
-- a database (it was paused); `scripts/smoke-hardening.mjs` sections 16–18
-- assert each in both directions and must be run before this is trusted.
--
--   1. A chat message could be stamped with another workspace's id.
--   2. A profile row could be moved from one student to another.
--   3. Three write policies still granted on "I created this row" alone.
--   4. (found on the way) A counselor who had saved a brag-sheet format could
--      not delete their account.
--
-- Additive only: constraints, triggers and narrower policies. No row is
-- deleted or rewritten.

--------------------------------------------------------------------------------
-- 1. Chat rows carry their conversation's workspace
--------------------------------------------------------------------------------
-- `chat_messages` names its parent twice — `conversation_id` and
-- `workspace_id` — and only the first is checked:
--
--   chat_messages_insert (000016, re-created 000021)
--       WITH CHECK (author_id = auth.uid() AND chat_can_access(conversation_id))
--   chat_messages_delete (000037)
--       USING (chat_can_access(conversation_id)
--              AND (author_id = auth.uid() OR is_owner(workspace_id)))
--
-- INSERT authorises on the conversation and leaves `workspace_id` free; the
-- only thing on that column is `references workspaces(id)`, which any existing
-- workspace uuid satisfies. DELETE's owner branch then reads the column INSERT
-- never checked. So a member posting through the API with some other
-- workspace's id writes a message that:
--   * renders in the thread (the client reads by conversation_id);
--   * the student cannot delete — `is_owner(<the other workspace>)` is false,
--     so "Delete" and "Clear conversation" skip it without a word;
--   * the realtime channel never announces (it filters on workspace_id) and
--     `chat_unread_total(ws)` never counts;
--   * is in nobody's data export, which filters on workspace_id.
-- `chat_messages_no_rehome` pins both columns on UPDATE, so once written the
-- mismatch is permanent for as long as the author stays a member — and after
-- the author leaves, nobody at all can remove it.
--
-- `chat_reads` has the same shape (`chat_reads_insert` checks user_id and the
-- conversation, never the workspace) and no pin on UPDATE at all:
-- `chat_reads_update` is `user_id = auth.uid()` on both sides, so a read marker
-- can be re-aimed at any conversation, including one the caller cannot see.
--
-- "When a table names its parent twice, constrain the pair" (CLAUDE.md). A
-- composite foreign key, the same fix 000037/000056 used for
-- `(draft_id, essay_id)`.

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'conversations_id_workspace_key'
       and conrelid = 'public.conversations'::regclass
  ) then
    -- `id` is the primary key, so this adds no real uniqueness; it exists so
    -- the pair can back a foreign key. A conversation's workspace never
    -- changes: there is no client UPDATE policy on `conversations` at all.
    alter table public.conversations
      add constraint conversations_id_workspace_key unique (id, workspace_id);
  end if;

  -- NOT VALID: binding on every insert and update from now on, without
  -- scanning existing rows. Whether old rows conform could not be checked
  -- (database paused); each is validated just below if they do.
  if not exists (
    select 1 from pg_constraint
     where conname = 'chat_messages_conversation_in_workspace'
       and conrelid = 'public.chat_messages'::regclass
  ) then
    alter table public.chat_messages
      add constraint chat_messages_conversation_in_workspace
      foreign key (conversation_id, workspace_id)
      references public.conversations (id, workspace_id)
      on delete cascade
      not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'chat_reads_conversation_in_workspace'
       and conrelid = 'public.chat_reads'::regclass
  ) then
    alter table public.chat_reads
      add constraint chat_reads_conversation_in_workspace
      foreign key (conversation_id, workspace_id)
      references public.conversations (id, workspace_id)
      on delete cascade
      not valid;
  end if;

  -- Written only by `open_direct_conversation()`, which takes both values from
  -- one conversation row, so this cannot be violated by a client today. Pinned
  -- anyway: it is the third table with the same two columns, and the next
  -- writer may not be an RPC.
  if not exists (
    select 1 from pg_constraint
     where conname = 'conversation_participants_conversation_in_workspace'
       and conrelid = 'public.conversation_participants'::regclass
  ) then
    alter table public.conversation_participants
      add constraint conversation_participants_conversation_in_workspace
      foreign key (conversation_id, workspace_id)
      references public.conversations (id, workspace_id)
      on delete cascade
      not valid;
  end if;
end $$;

-- Validate each constraint only if every existing row already conforms. A row
-- that does not is left exactly where it is (never delete) and reported.
do $$
declare
  n int;
begin
  select count(*) into n from public.chat_messages m
   where not exists (select 1 from public.conversations c
                      where c.id = m.conversation_id and c.workspace_id = m.workspace_id);
  if n = 0 then
    alter table public.chat_messages
      validate constraint chat_messages_conversation_in_workspace;
  else
    raise warning 'chat_messages: % row(s) carry a workspace_id that is not their conversation''s. Left in place; the constraint binds new rows only until these are reviewed.', n;
  end if;

  select count(*) into n from public.chat_reads r
   where not exists (select 1 from public.conversations c
                      where c.id = r.conversation_id and c.workspace_id = r.workspace_id);
  if n = 0 then
    alter table public.chat_reads
      validate constraint chat_reads_conversation_in_workspace;
  else
    raise warning 'chat_reads: % row(s) carry a workspace_id that is not their conversation''s. Left in place.', n;
  end if;

  select count(*) into n from public.conversation_participants p
   where not exists (select 1 from public.conversations c
                      where c.id = p.conversation_id and c.workspace_id = p.workspace_id);
  if n = 0 then
    alter table public.conversation_participants
      validate constraint conversation_participants_conversation_in_workspace;
  else
    raise warning 'conversation_participants: % row(s) carry a workspace_id that is not their conversation''s. Left in place.', n;
  end if;
end $$;

-- A read marker is (this person, this conversation), and neither half changes
-- on a legitimate write: `markConversationRead()` upserts on
-- (conversation_id, user_id) and moves `last_read_at`.
--
-- `workspace_id` is deliberately NOT pinned here. That upsert also re-sends the
-- workspace, and the client has been known to send the wrong one (the active
-- workspace rather than the conversation's — the "bell opens the right page in
-- the wrong student" defect). A row written that way before this migration
-- must still be correctable: pinning the column would make every later
-- mark-as-read on that conversation fail and leave its unread badge stuck. The
-- foreign key above already refuses any value that is not the conversation's
-- own workspace, which is the only thing a pin would have added.
drop trigger if exists chat_reads_no_rehome on public.chat_reads;
create trigger chat_reads_no_rehome
  before update on public.chat_reads
  for each row execute function prevent_rehome('conversation_id', 'user_id');

--------------------------------------------------------------------------------
-- 2. A row cannot be moved from one student to another
--------------------------------------------------------------------------------
-- Every UPDATE policy below has the same shape:
--
--     USING (can_edit(workspace_id, '<module>'))
--     WITH CHECK (can_edit(workspace_id, '<module>'))
--
-- `USING` is evaluated against the OLD row and `WITH CHECK` against the NEW
-- one. So a caller with edit on that module in TWO workspaces passes both —
-- the old row is in one, the new row is in the other — and
-- `update … set workspace_id = <the other student>` moves the row across the
-- tenant boundary with its id intact. Nothing pins the column: replaying every
-- migration finds no BEFORE UPDATE guard on any of these tables.
--
-- Who has edit in two workspaces: a student is `owner` of their own (edit
-- everywhere) and can be given edit on a module in a friend's or a sibling's
-- through the People page; a counselor can be given Profile edit by two
-- students. It needs a manual override, so no default role reaches it — which
-- is why it is "latent" and not "exploited", and why it is cheap to close.
--
-- The damage is what follows the row. `essays.activity_entry_id` is
-- `on delete cascade`: move an activity into another workspace and its two
-- drafting essays stay behind, pointing across the boundary, where anyone with
-- Profile edit in the destination can destroy them by deleting an entry they
-- can now see. A moved `list_schools` row drags the meaning of every
-- requirement, cost row and essay that names it. And a class, a test score or
-- a GPA silently appearing in another student's profile is its own harm.
--
-- CLAUDE.md states the rule for exactly this case under Notes: the rehome
-- triggers there are "still load-bearing even though the update policies no
-- longer have a self-ownership disjunct". These tables never got one.
--
-- `workspace_id` never changes on a legitimate edit, so this has no
-- behavioural cost. `academic_profiles` is keyed by workspace_id itself.

drop trigger if exists academic_profiles_no_rehome on public.academic_profiles;
create trigger academic_profiles_no_rehome
  before update on public.academic_profiles
  for each row execute function prevent_rehome('workspace_id');

drop trigger if exists test_scores_no_rehome on public.test_scores;
create trigger test_scores_no_rehome
  before update on public.test_scores
  for each row execute function prevent_rehome('workspace_id');

drop trigger if exists courses_no_rehome on public.courses;
create trigger courses_no_rehome
  before update on public.courses
  for each row execute function prevent_rehome('workspace_id');

drop trigger if exists activities_entries_no_rehome on public.activities_entries;
create trigger activities_entries_no_rehome
  before update on public.activities_entries
  for each row execute function prevent_rehome('workspace_id');

-- The same shape, the same proof, on the other student-data tables that never
-- got a pin. Not listed by the council, found by the same replay.
drop trigger if exists list_schools_no_rehome on public.list_schools;
create trigger list_schools_no_rehome
  before update on public.list_schools
  for each row execute function prevent_rehome('workspace_id');

drop trigger if exists events_no_rehome on public.events;
create trigger events_no_rehome
  before update on public.events
  for each row execute function prevent_rehome('workspace_id');

drop trigger if exists decisions_no_rehome on public.decisions;
create trigger decisions_no_rehome
  before update on public.decisions
  for each row execute function prevent_rehome('workspace_id');

drop trigger if exists recommenders_no_rehome on public.recommenders;
create trigger recommenders_no_rehome
  before update on public.recommenders
  for each row execute function prevent_rehome('workspace_id');

drop trigger if exists brag_sheets_no_rehome on public.brag_sheets;
create trigger brag_sheets_no_rehome
  before update on public.brag_sheets
  for each row execute function prevent_rehome('workspace_id');

--------------------------------------------------------------------------------
-- 3. "I created this row" is not a permission
--------------------------------------------------------------------------------
-- CLAUDE.md, on the role model: every self-ownership disjunct "must be
-- `AND can_comment(workspace_id, '<module>')` — the same gate the table's
-- INSERT policy already requires. Being assigned a to-do is not a grant."
-- 000050 and 000059 applied that to tasks, requirements and review requests.
-- Three policies were missed, and are unchanged since the day they were
-- written:
--
--   suggestions_update / suggestions_delete      (init)
--       can_edit(workspace_id,'schools') OR suggested_by = auth.uid()
--   brag_templates_update / brag_templates_delete (000023)
--       created_by = auth.uid() OR can_edit(workspace_id,'planning')
--   scholarships_delete                           (init)
--       can_edit(workspace_id,'finance') OR created_by = auth.uid()
--
-- Each table's INSERT requires `can_comment` on the module. The write policies
-- after it ask only "did you make this?". So a collaborator whose access the
-- student has since NARROWED — Schools turned down to View, Planner to View,
-- Aid to View or Hidden — keeps write on every row they made while they had
-- more. The student turned a dial to "look, don't touch" and it did not apply
-- to the things that person had already touched.
--
-- (A REMOVED member is refused today, but only incidentally: PostgREST's
-- filtered UPDATE/DELETE also needs the SELECT policy, which is
-- `can_view`. That is the same accidental protection 000037 found under
-- chat — "say what we mean instead".)
--
-- The floor is the INSERT gate, so nobody who could create one of these loses
-- the ability to withdraw or correct it.

drop policy if exists "suggestions_update" on public.school_suggestions;
create policy "suggestions_update" on public.school_suggestions for update
  using (
    can_edit(workspace_id, 'schools')
    or (suggested_by = auth.uid() and can_comment(workspace_id, 'schools'))
  )
  with check (
    can_edit(workspace_id, 'schools')
    or (suggested_by = auth.uid() and can_comment(workspace_id, 'schools'))
  );

drop policy if exists "suggestions_delete" on public.school_suggestions;
create policy "suggestions_delete" on public.school_suggestions for delete
  using (
    can_edit(workspace_id, 'schools')
    or (suggested_by = auth.uid() and can_comment(workspace_id, 'schools'))
  );

-- `suggested_by` is `on delete cascade`, so no FK action arrives as an UPDATE
-- and the strict pin is safe. Without it a suggester could hand their row to
-- someone else's name.
drop trigger if exists school_suggestions_no_rehome on public.school_suggestions;
create trigger school_suggestions_no_rehome
  before update on public.school_suggestions
  for each row execute function prevent_rehome('workspace_id', 'suggested_by');

drop policy if exists "brag_templates_update" on public.brag_sheet_templates;
create policy "brag_templates_update" on public.brag_sheet_templates for update
  using (
    can_edit(workspace_id, 'planning')
    or (created_by = auth.uid() and can_comment(workspace_id, 'planning'))
  )
  with check (
    can_edit(workspace_id, 'planning')
    or (created_by = auth.uid() and can_comment(workspace_id, 'planning'))
  );

drop policy if exists "brag_templates_delete" on public.brag_sheet_templates;
create policy "brag_templates_delete" on public.brag_sheet_templates for delete
  using (
    can_edit(workspace_id, 'planning')
    or (created_by = auth.uid() and can_comment(workspace_id, 'planning'))
  );

drop policy if exists "scholarships_delete" on public.scholarships;
create policy "scholarships_delete" on public.scholarships for delete
  using (
    can_edit(workspace_id, 'finance')
    or (created_by = auth.uid() and can_comment(workspace_id, 'finance'))
  );

--------------------------------------------------------------------------------
-- 4. A counselor who wrote a brag-sheet format could not delete their account
--------------------------------------------------------------------------------
-- Found while reading the brag-template policies for section 3. It is the
-- 000059 → 000060 bug again, on the one table that fix never visited:
--
--   brag_sheet_templates.created_by  uuid references auth.users (id)
--                                    ON DELETE SET NULL            (000023:25)
--   brag_templates_no_rehome         BEFORE UPDATE … prevent_brag_template_rehome()
--       if new.created_by is distinct from old.created_by
--         then raise exception 'immutable_author'                  (000023:59)
--
-- "A column pinned by a trigger is also written by every FK action that names
-- it" (CLAUDE.md). `delete_account()` ends with `delete from auth.users`; for a
-- collaborator, the templates they authored in a STUDENT's workspace are still
-- there (only workspaces the caller owns are deleted first), so the foreign
-- key's SET NULL arrives as an UPDATE, the trigger raises, and the whole
-- function rolls back. A counselor who ever saved one custom format cannot
-- leave Quad — "Delete account" fails with an error naming a column they have
-- never heard of. smoke-account does not exercise templates, which is why it
-- survived.
--
-- Same answer as 000061's `prevent_rehome_nullable()`: the column may be
-- cleared ONLY when the account it named no longer exists — the signature of
-- the FK action and nothing else, so a caller still cannot blank or reassign an
-- author by hand. Checked against `auth.users` rather than `profiles` because
-- that is the table this FK references, and the parent row is always gone by
-- the time its SET NULL fires. SECURITY DEFINER so the lookup does not depend
-- on what the deleting session may read.
create or replace function public.prevent_brag_template_rehome()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.workspace_id <> old.workspace_id then
    raise exception 'immutable_workspace';
  end if;
  if new.created_by is distinct from old.created_by then
    if new.created_by is null
       and old.created_by is not null
       and not exists (select 1 from auth.users u where u.id = old.created_by) then
      return new;
    end if;
    raise exception 'immutable_author';
  end if;
  return new;
end;
$$;

revoke execute on function public.prevent_brag_template_rehome() from public, anon, authenticated;
