-- =====================================================================
-- Keep the in-state cost of attendance, instead of throwing it away.
--
-- Found by the 2026-07-30 UX audit (Class E3). `addSchool()` did
-- `cost: cost_out_of_state ?? cost_in_state`, so for every public university a
-- figure Quad ALREADY HAD in its catalog was discarded at the moment a student
-- added the school — and the surviving number was labelled just "Sticker
-- cost". Michigan showed $86,405 against an in-state $39,699 sitting in
-- `schools_catalog` the whole time. For an in-state applicant that is the one
-- number on the page that matters, and it read almost 47,000 dollars too high.
--
-- Additive only: one nullable column, no backfill of anyone's data, nothing
-- dropped. `cost` keeps its meaning (out-of-state where both exist, which is
-- what it has always held for a public school) so every existing read site is
-- unchanged and correct; the UI now labels it and shows the in-state figure
-- beside it.
--
-- Existing rows keep `cost_in_state` null and render exactly as they do today.
-- Re-adding a school picks the figure up; there is no migration of live rows
-- because Quad does not rewrite anyone's data behind them.
-- =====================================================================

alter table public.list_schools
  add column if not exists cost_in_state numeric;

comment on column public.list_schools.cost_in_state is
  'In-state cost of attendance from schools_catalog at add time. Null for a private school (where it does not differ) or for a row added before 2026-07-30. `cost` remains the out-of-state figure where the two differ.';
