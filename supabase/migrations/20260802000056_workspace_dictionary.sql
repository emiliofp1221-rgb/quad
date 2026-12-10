-- The spell checker's own word list (v0.31.0).
--
-- Quad's checker builds most of its vocabulary for free out of what the
-- workspace already holds — the school list, activities, courses, workspace
-- people, UC campuses, the essay's own prompt (see `buildQuadWords()` in
-- src/lib/spellcheck-rules.ts). This table is the escape hatch for the rest: a
-- surname, a programme, an invented compound the student actually meant.
--
-- Workspace-scoped, not per-user, and that is the point. A word taught while
-- writing one supplement is known in all twenty, on every device, forever —
-- including in essays written months earlier.
--
-- ---------------------------------------------------------------------------
-- NO UPDATE POLICY, DELIBERATELY.
--
-- A word is added or removed; it is never edited. Leaving UPDATE entirely
-- unpoliced means the cross-tenant RELOCATION class from SECURITY.md — the one
-- that needs a `prevent_*_rehome()` BEFORE UPDATE trigger on `notes`,
-- `note_clusters`, `comments`, `essays` and friends — cannot arise here at all.
-- There is no self-ownership disjunct to exploit because there is no update
-- path. If a future change adds one, it owes this table a rehome trigger.
--
-- NO NEW FUNCTION, either, so the `EXECUTE TO PUBLIC` trap that migration 000049
-- exists to close (PostgreSQL grants EXECUTE to PUBLIC by default, and `anon`
-- inherits PUBLIC, so a bare `revoke ... from anon` is a no-op) does not apply.
-- Nothing below needs a grant audit; smoke-grants is unaffected.
-- ---------------------------------------------------------------------------

create table public.workspace_dictionary (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- Stored already normalized by the client (lowercased, curly apostrophe
  -- straightened) so lookup is a plain set membership test.
  word         text not null check (length(word) between 1 and 80),
  -- Nullable + `on delete set null`, matching comments.author_id and
  -- chat_messages.author_id: a collaborator who deletes their account leaves
  -- the words they taught behind, just unattributed.
  added_by     uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now()
);

create index workspace_dictionary_workspace_idx on public.workspace_dictionary (workspace_id);

-- One row per word per workspace. `lower(word)` rather than `word` so a client
-- that ever skips normalization still cannot create a near-duplicate.
create unique index workspace_dictionary_word_idx
  on public.workspace_dictionary (workspace_id, lower(word));

alter table public.workspace_dictionary enable row level security;

-- ---------- RLS ----------
-- Gated on the `essays` module: this is essay-writing vocabulary. A share-link
-- guest is never a workspace member and `can_view`/`can_edit` are membership-
-- derived, so the guest surface reaches nothing here — which is why the client
-- gates the "Add to my words" button on `isWorkspaceMember` too.

-- Read: anyone who can see the essays. A read-only Observer included — knowing
-- which words are deliberate costs nothing and stops phantom flags.
create policy "workspace_dictionary_select" on public.workspace_dictionary for select using (
  can_view(workspace_id, 'essays')
);

-- Insert: gated on can_comment, NOT can_edit, and the distinction matters.
-- `can_edit(_, 'essays')` is the OWNER alone (default_perm gives supporter,
-- advisor and teacher `comment` on essays), so an edit gate would mean a
-- counselor reading a student's draft watches a squiggle sit under a name they
-- know is spelled right and cannot do anything about it. Teaching the checker a
-- word is a contributor action, not authorship — the same reasoning that gates
-- `brag_templates_insert` on can_comment in migration 000023.
--
-- This lands exactly on the invariant: every role may teach a word except
-- `viewer`, which is the one role that cannot write anything anywhere. And
-- `added_by = auth.uid()` keeps attribution spoof-proof (note_clusters_insert,
-- migration 000034), which is what makes the delete policy below meaningful.
create policy "workspace_dictionary_insert" on public.workspace_dictionary for insert with check (
  can_comment(workspace_id, 'essays') and added_by = auth.uid()
);

-- Delete: the person who added it, or the workspace owner — the model from
-- migration 000033 (chat) and 000024 (notes). `is_owner` is the SECURITY DEFINER
-- helper, so no raw subquery runs under the caller's row visibility (the 000008
-- trap). A counselor cannot quietly unteach a student's own word.
create policy "workspace_dictionary_delete" on public.workspace_dictionary for delete using (
  added_by = auth.uid() or is_owner(workspace_id)
);

-- ---------- realtime ----------
-- Rides the schema-wide postgres_changes channel (the row carries workspace_id),
-- so a word taught in one tab stops being a flag in another without a reload.
alter publication supabase_realtime add table public.workspace_dictionary;
