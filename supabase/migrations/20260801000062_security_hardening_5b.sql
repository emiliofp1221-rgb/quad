-- Second round of the pass-5 sweep. These are the findings that were confirmed
-- alongside 000059's but were not in the first migration — recorded honestly
-- rather than left in the report, because "logged but not fixed" is how a
-- finding becomes a permanent feature.

--------------------------------------------------------------------------------
-- 1. workspace_members: the owner could rewrite `user_id`
--------------------------------------------------------------------------------
-- `members_update_owner` is `is_owner(workspace_id)` both ways and names no
-- columns, and there was no rehome trigger. So an owner could take any member
-- row and point it at ANY user uuid — planting a stranger into their own
-- workspace without that person's knowledge or consent. That yields the
-- victim's name and email through `profiles_select` (members can see each
-- other), plus in-app chat reach to them.
--
-- Uuids are cheap: `essay_share_people()` hands a guest every member's id, and
-- `get_essay_share_info()` answers `anon` with the owner's. Same shape as the
-- `workspaces.owner_id` finding in 000059 — an unpinned identity column read
-- somewhere else as an identity.
--
-- The client writes exactly two columns here: `title` (Settings → Workspace)
-- and `perms` (the People page grid). Grant those two.
revoke update on public.workspace_members from anon, authenticated;
grant update (title, perms) on public.workspace_members to authenticated;

drop trigger if exists members_no_rehome on public.workspace_members;
create trigger members_no_rehome
  before update on public.workspace_members
  for each row execute function prevent_rehome('workspace_id', 'user_id', 'role');

--------------------------------------------------------------------------------
-- 2. requirements.list_school_id — an assignee's delete primitive
--------------------------------------------------------------------------------
-- `requirements_update` admits the assignee, `list_school_id` is NOT NULL with
-- `ON DELETE CASCADE`, and the column was unpinned. So whoever a requirement is
-- assigned to could repoint it at a school they control and delete that school,
-- taking the row with it through the cascade — a delete they are not granted
-- (`requirements_delete` is `can_edit`). This is HIGH-1's shape from pass 3,
-- where a guest repointed `activity_entry_id` and let the FK do the destroying.
--
-- 000059 put a permission floor under the assignee disjunct, which narrows who
-- can reach this; pinning the pointer closes it.
drop trigger if exists requirements_no_rehome on public.requirements;
create trigger requirements_no_rehome
  before update on public.requirements
  for each row execute function prevent_rehome(
    'workspace_id', 'list_school_id', 'essay_id');

--------------------------------------------------------------------------------
-- 3. essay_reviews — the fourth duplicated-pointer table
--------------------------------------------------------------------------------
-- Pass 4's rule: when a table names its parent twice, constrain the pair.
-- `essay_docs`, `essay_versions`, `essay_review_requests` and
-- `essay_doc_updates` all got a composite FK or a trigger. `essay_reviews`
-- carries both `essay_id` and `workspace_id` and got neither — the only one
-- left. No exploit was found through it (its PK is `(essay_id, user_id)` and
-- nothing reads the stamp cross-workspace today), but `review_queue()` keys on
-- these rows and the invariant should not depend on nobody having tried.
drop trigger if exists essay_reviews_ws_matches_essay on public.essay_reviews;
create trigger essay_reviews_ws_matches_essay
  before insert or update on public.essay_reviews
  for each row execute function enforce_essay_workspace('essay_id');

--------------------------------------------------------------------------------
-- 4. essay_doc_updates — the tail had no bound in either direction
--------------------------------------------------------------------------------
-- The Yjs tail is append-only and `persistence.ts` reads all of it with no
-- `.limit()`, so an edit-share **guest** could inflate one version's tail until
-- the essay would not load — a targeted denial of service on one student's
-- essay, by someone who is not a member of the workspace.
--
-- Two bounds, both far above legitimate use so normal editing never sees them:
--   * per row: the largest update in production is 4.7 KB; 256 KB is ~50x that.
--   * per version: the client compacts at 300 tail rows (`persistence.ts`), so
--     2,000 is nearly 7x the threshold a healthy session ever reaches.
--
-- The row bound is checked with `offset 2000 limit 1` rather than `count(*)` —
-- bounded index work on a hot path (an insert lands roughly once a second while
-- someone is typing), not a full count of the tail.
alter table public.essay_doc_updates
  add constraint essay_doc_updates_size
  check (octet_length(update) <= 262144)
  not valid;

create or replace function public.limit_doc_update_tail()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.draft_id is not null and exists (
    select 1 from essay_doc_updates
     where draft_id = new.draft_id
     offset 2000 limit 1
  ) then
    -- The client compacts long before this. Reaching it means either a broken
    -- client or someone declining to compact on purpose.
    raise exception 'doc_tail_too_long' using errcode = '54000';
  end if;
  return new;
end;
$$;

revoke execute on function public.limit_doc_update_tail() from public, anon, authenticated;

drop trigger if exists essay_doc_updates_bounded on public.essay_doc_updates;
create trigger essay_doc_updates_bounded
  before insert on public.essay_doc_updates
  for each row execute function limit_doc_update_tail();

--------------------------------------------------------------------------------
-- 5. review_queue() / caseload_summary() — two ungated fields
--------------------------------------------------------------------------------
-- Not recreated here. Both are `returns table` functions, so changing them means
-- `drop` + `create`, which comes back with PostgreSQL's built-in
-- `EXECUTE TO PUBLIC` (SECURITY.md §7, 2026-07-29 — the ACL is the evidence, not
-- the revoke statement). `review_queue()` returning a school name and round date
-- without a per-module `schools` gate, and `caseload_summary().last_activity_at`
-- without one, are both real instances of the L-14 class — but they leak a
-- school name to an adult who is already reading that student's essay queue,
-- which is a much smaller thing than the risk of botching an ACL on the two
-- functions the entire counselor product runs through.
--
-- Left open deliberately, recorded in SECURITY.md §8, and to be done as its own
-- change with `smoke-grants` and `smoke-caseload` run either side.
