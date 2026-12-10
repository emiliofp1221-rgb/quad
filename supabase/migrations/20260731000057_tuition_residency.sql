-- =====================================================================
-- In-state or out-of-state: let the student say which rate applies.
--
-- Migration 000051 stopped THROWING AWAY the in-state cost of attendance, and
-- the UI started showing both figures side by side. That fixed the disclosure
-- and left the judgement: a public university quotes two prices and Quad had no
-- idea which one the student would actually be billed. Every read site led with
-- `cost` — the out-of-state figure — so a Michigan student looking at Michigan
-- read $86,405 when their number was $39,699, and the in-state figure sat
-- underneath in small grey type as though it were a footnote about somebody
-- else.
--
-- (Numbered 000057, not 000056: `20260731000056_list_school_hidden.sql` is an
-- in-flight branch that had already pushed its schema to the shared project, so
-- 000056 was taken on the remote before it reached `main`. A duplicate version
-- is not an error the CLI reports — `db push` reads it as already applied and
-- skips the file in silence, which is how a migration ships as "applied" having
-- never run. Check `supabase migration list` before choosing a number.)
--
-- Two additive columns, no drops, no defaults that assert anything:
--
--   workspaces.home_state    the student's state of residence, set once by the
--                            owner in Settings. NULL means "not said", which is
--                            NOT the same as "out of state" — where it is null
--                            Quad keeps showing both figures and names neither
--                            as the applicable one.
--
--   list_schools.residency   a per-school override. NULL means "derive it from
--                            home_state", which is right for almost every row.
--                            It exists because residency genuinely is per-school
--                            for real students: WUE and the Midwest Student
--                            Exchange, the New England Regional Student Program,
--                            a military family, a parent in another state, a
--                            school that charges one rate to everybody. Deriving
--                            it and refusing to let anyone correct it would be
--                            worse than not deriving it at all.
--
-- Only `cost_in_state`'s presence says a school HAS two rates. `addSchool()`
-- stores it only when it differs from the out-of-state figure, so a private
-- college and a public one with a single published rate (Northern Illinois,
-- Chicago State, Mississippi University for Women — verified against IPEDS via
-- College Scorecard on 2026-07-31, all three genuinely charge one rate) both
-- land null and are correctly offered no choice.
--
-- ---------------------------------------------------------------------
-- The one backfill, and why it is not a rewrite of anyone's data.
--
-- 000051 declined to backfill and said so: "Quad does not rewrite anyone's data
-- behind them." That still holds for anything a person typed. `cost` and
-- `cost_in_state` are not that — they are catalog reference data copied onto the
-- row at add time, with no UI anywhere that lets a student edit either one
-- (what they type is `net_price` and `app_fee`, and those live in
-- `list_school_finance`). A school added before 2026-07-30 carries
-- `cost_in_state = null` purely because the code discarded it, and for those
-- rows this whole feature is dead on arrival — there is no second figure to
-- choose between.
--
-- So: fill the gap, never overwrite. The update touches only rows where
-- `cost_in_state IS NULL`, only where the row is linked to a catalog entry that
-- has a genuinely different in-state figure, and it writes nothing else. A row
-- with a value keeps it; a hand-added school with no `catalog_id` is untouched.
-- =====================================================================

alter table public.workspaces
  add column if not exists home_state text
  constraint workspaces_home_state_check check (home_state is null or home_state ~ '^[A-Z]{2}$');

comment on column public.workspaces.home_state is
  'Two-letter state of residence for the student, set by the owner in Settings. Decides which of a public university''s two published rates applies. Null means not said — the UI then names neither rate as the applicable one rather than guessing.';

alter table public.list_schools
  add column if not exists residency text
  constraint list_schools_residency_check check (residency in ('in_state', 'out_of_state'));

comment on column public.list_schools.residency is
  'Per-school override of the rate derived from workspaces.home_state. Null means derive it. Set where residency does not follow the student''s home state — WUE/MSEP/NEBHE reciprocity, a military family, a parent in another state.';

-- Backfill the in-state figure the pre-000051 code discarded. Gap-fill only:
-- never overwrites a value, never invents one, never touches a school that was
-- typed by hand rather than picked from the catalog.
update public.list_schools ls
set cost_in_state = c.cost_in_state
from public.schools_catalog c
where ls.catalog_id = c.id
  and ls.cost_in_state is null
  and c.cost_in_state is not null
  and c.cost_out_of_state is not null
  and c.cost_in_state <> c.cost_out_of_state;
