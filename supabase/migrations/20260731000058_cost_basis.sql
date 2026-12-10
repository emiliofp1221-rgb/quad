-- =====================================================================
-- Say which unit a cost figure is in, instead of calling both "Sticker cost".
--
-- `schools_catalog.cost_in_state` / `cost_out_of_state` have held two
-- incompatible units since the initial import, and every read site labelled
-- them identically:
--
--   * the 398 `data_tier = 'deep'` rows hold a school-published FULL COST OF
--     ATTENDANCE (University of Michigan 39,699 / 86,405; Harvard 90,426)
--   * the 1,573 `data_tier = 'bulk'` rows hold IPEDS TUITION AND FEES ONLY
--     (Alabama A & M 10,024 / 18,634; Ferris State 14,778)
--
-- Median deep in-state is 50,640 against a bulk median of 17,440. Presented
-- side by side on the Aid page and the compare table that reads as a ~$71,000
-- difference between Michigan and Ferris State; it is very largely units. A
-- student comparing the two is being shown housing, food and books for one
-- school and not the other, with nothing on screen saying so.
--
-- The unit now travels with the number.
--
-- Two columns, because the number is COPIED, not joined: `addSchool()` writes
-- the catalog's figure into `list_schools.cost` at add time and the tier does
-- not go with it, so by the time any read site sees a student's school the
-- provenance is already gone.
--
-- `cost_basis` is deliberately NOT `data_tier`. The tier says how much Quad
-- knows about a school; the basis says what one column measures. They line up
-- today, which is what makes the backfill exact — but the deferred fix
-- (deriving a real COA for the bulk rows from IPEDS) would leave those rows
-- `bulk` with a basis of `coa`, and this column is what will keep a derived
-- figure distinguishable from a published one.
--
-- Additive only, per the standing rule: two nullable columns, no figure
-- changed, nothing dropped, `data_tier` untouched and still authoritative for
-- search ranking.
--
-- (Numbered 000058, not 000056: both `20260731000056_list_school_hidden.sql`
-- and `20260731000057_tuition_residency.sql` are in-flight branches that had
-- already pushed their schema to the shared project before reaching `main`, so
-- two numbers past the end of `main`'s migrations dir were already taken on the
-- remote. `db push` does NOT report a duplicate version as an error — it reads
-- it as already applied and skips the file in silence, so the UI would have
-- shipped reading a column that never got created. Run `supabase migration
-- list` before choosing a number; the local directory is not the authority.
-- 000057 is the neighbour to know about: it decides WHICH of a public
-- university's two rates applies (`workspaces.home_state`,
-- `list_schools.residency`). Orthogonal to this one, which says what either
-- rate MEASURES — the two compose, and neither reads the other's columns.)
--
-- On the backfill: migration 000051 pointedly did NOT rewrite live rows, and
-- that was right — it would have changed the NUMBER a student was looking at.
-- This one changes no number. It annotates an existing figure with what it has
-- always meant, recovered from the catalog row it was copied from. Skipping it
-- would leave every school already on a list unlabelled, and those students are
-- precisely the ones currently reading the wrong thing.
-- =====================================================================

alter table public.schools_catalog
  add column if not exists cost_basis text
    check (cost_basis in ('coa', 'tuition_fees'));

comment on column public.schools_catalog.cost_basis is
  'What cost_in_state/cost_out_of_state MEASURE: ''coa'' = full published cost of attendance, ''tuition_fees'' = tuition and fees only (IPEDS). Null = unknown. Seeded from data_tier but not equal to it — a normalised bulk row would be tier=bulk, basis=coa.';

update public.schools_catalog
   set cost_basis = case when data_tier = 'deep' then 'coa' else 'tuition_fees' end
 where cost_basis is null;

alter table public.list_schools
  add column if not exists cost_basis text
    check (cost_basis in ('coa', 'tuition_fees'));

comment on column public.list_schools.cost_basis is
  'What cost/cost_in_state MEASURE, copied from schools_catalog at add time (migration 000058). Null for a school the student typed in by hand, or for a catalog row that has since gone — rendered as the neutral "Yearly cost", never assumed to be a full cost of attendance.';

-- Recover the unit for schools already on a list. Only where the figure came
-- from a catalog row (`catalog_id`) and only where it is still null, so a
-- re-run is a no-op and a hand-typed school keeps its honest null.
update public.list_schools ls
   set cost_basis = case when c.data_tier = 'deep' then 'coa' else 'tuition_fees' end
  from public.schools_catalog c
 where ls.catalog_id = c.id
   and ls.cost_basis is null;
