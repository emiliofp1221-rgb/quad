-- The desk: tonight's picks, and student-set essay targets.
--
-- Additive only. Nothing is dropped, nothing is rewritten, no data is deleted.
-- (Standing rule from Emilio, 2026-07-28: superseded things are retained and
-- recorded in RETIRED.md, never removed.)
--
-- WHY THESE TWO COLUMNS
-- A college application has very few real deadlines — one per school
-- (list_schools.round_date), roughly ten of them, clustered on Nov 1 / Jan 1.
-- Essays had no date field at all, so a date-driven dashboard would have meant
-- inventing ~40 supplement dates that all collapse onto one day. Instead:
--
--   on_deck_at  the student put this essay on tonight's desk. Stamped when
--               picked; anything stamped before today is stale and quietly
--               rejoins the pile. A pick is NEVER a debt — no code may report
--               unfinished picks from a previous day.
--   due_date    an OPTIONAL, student-set target. Blank by default and blank
--               must never nag. Never bulk-filled, never defaulted from a
--               school's round_date — that would rebuild the wall this design
--               exists to remove.

alter table public.essays
  add column if not exists on_deck_at timestamptz,
  add column if not exists due_date   date;

comment on column public.essays.on_deck_at is
  'Student picked this for tonight. Stale once older than today; unfinished picks rejoin the pile with no memory. Never surface as a missed commitment.';
comment on column public.essays.due_date is
  'Optional student-set target. NULL is the norm and must never nag. Never bulk-fill or derive from a school round_date.';

-- Tonight's desk is read on every Essays page load: partial index keeps that
-- cheap without carrying the ~99% of rows that are never on deck.
create index if not exists essays_on_deck_idx
  on public.essays (workspace_id, on_deck_at)
  where on_deck_at is not null;

-- ---------------------------------------------------------------------------
-- Guard: the desk belongs to the workspace, not to a share-link guest.
--
-- essays_update gates on `can_edit(workspace_id,'essays') OR
-- has_essay_share(id,'edit')` and is column-agnostic, so without this a guest
-- holding an edit share link could put things on the student's desk or set
-- their targets. Membership is the right boundary for both columns.
-- ---------------------------------------------------------------------------
create or replace function public.prevent_guest_desk_writes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (new.on_deck_at is distinct from old.on_deck_at
      or new.due_date is distinct from old.due_date)
     and not public.is_member(new.workspace_id) then
    raise exception 'desk_is_members_only';
  end if;
  return new;
end;
$$;

drop trigger if exists essays_desk_members_only on public.essays;
create trigger essays_desk_members_only
  before update on public.essays
  for each row execute function public.prevent_guest_desk_writes();

-- New functions are not anon-executable by default (2026-07-20 audit rule);
-- this one is a trigger function and is never called directly, so no grant.
