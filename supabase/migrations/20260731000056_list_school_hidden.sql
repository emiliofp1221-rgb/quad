-- =====================================================================
-- Let a school be set aside temporarily, without leaving the list.
--
-- A list of twenty-five is the point of the Schools page and also its problem:
-- the four a student is actually working on this month are read past every
-- time. The answer people reach for is deleting the other twenty-one, which
-- throws away the round, the requirements, the aid figures and the essays
-- attached to them. So: a reversible hide.
--
-- `hidden_at` rather than a boolean, because "temporarily" is a claim the row
-- should be able to back up — the UI says when a school was set aside, and a
-- timestamp is what makes un-hiding feel like resuming rather than recreating.
--
-- SCOPE, deliberately narrow: hiding is a VIEW state of the Schools page. A
-- hidden school keeps its deadlines on the Planner, its requirements, its aid
-- and its essays, and still counts everywhere those are counted. Hiding is
-- decluttering, never withdrawing — a student who hides a school in October
-- must not thereby lose its ED deadline, and the page says so in as many
-- words.
--
-- Additive only: one nullable column, no backfill, nothing dropped. Existing
-- rows are null and therefore visible, which is exactly how they render today.
--
-- No RLS change: `list_schools_update` is already `can_edit(workspace_id,
-- 'schools')`, so hiding is gated as the edit it is and a `viewer` is refused.
-- No rehome trigger either — `list_schools` has no self-ownership disjunct in
-- its update policy, and unlike `essays` there is no share-link guest path to
-- this table (no `essay_access` equivalent for the schools module), so there
-- is no weaker actor to pin the column against. Same reasoning as 000055.
-- =====================================================================

alter table public.list_schools
  add column if not exists hidden_at timestamptz;

comment on column public.list_schools.hidden_at is
  'When the student set this school aside, or null while it is showing. A VIEW state of the Schools page only: a hidden school stays on the list and keeps its deadlines, requirements, aid and essays. Never treat it as removed, and never filter it out of the calendar, caseload or finance layers.';

-- Partial index: the common read is "the ones still showing", and the hidden
-- set is expected to be the small tail.
create index if not exists list_schools_visible_idx
  on public.list_schools (workspace_id, position)
  where hidden_at is null;
