-- The rest of the UC track: the a-g subject on a course, and UC's own category
-- on an activity entry.
--
-- Both are ADDITIVE, NULLABLE columns on existing tables. Nothing is dropped,
-- no existing row changes, and every surface that reads them treats null as
-- "not classified yet" rather than as a zero.
--
-- ---------------------------------------------------------------------------
-- WHY courses.subject
--
-- UC computes its OWN GPA — a-g courses in grades 10-11 only, A=4/B=3/C=2/D=1
-- with pluses and minuses ignored, plus one honors point per semester capped at
-- 4 from 10th grade and 8 overall. It is a number no other school uses and that
-- a student cannot read off their transcript. Quad already holds everything the
-- calculation needs in `courses` (name, grade_level, term, grade, level) EXCEPT
-- which a-g area a course belongs to, which no algorithm can infer reliably —
-- "Statistics" is (c) mathematics, "History of Jazz" could be (a) or (f).
--
-- So: one nullable column the student sets, with a best-guess default offered in
-- the UI that they can correct. Null means "not classified", and a course that
-- is not classified is simply not counted toward the UC GPA — never counted as
-- a zero, which would silently understate a real student's number.
--
-- WHY activities_entries.uc_category
--
-- UC's Activities & Awards section sorts every entry into one of six named
-- categories. The Common App has no equivalent, so the mapping is work the
-- student must do anyway; storing it lets Quad show the UC view of the same
-- entries instead of asking them to keep a second list.
-- ---------------------------------------------------------------------------

alter table public.courses
  add column if not exists subject text;

comment on column public.courses.subject is
  'UC a-g subject area (a-g), or NULL when not classified. NULL is excluded from the UC GPA rather than counted as zero.';

alter table public.courses drop constraint if exists courses_subject_check;
alter table public.courses add constraint courses_subject_check
  check (subject is null or subject in ('a', 'b', 'c', 'd', 'e', 'f', 'g'));

alter table public.activities_entries
  add column if not exists uc_category text;

comment on column public.activities_entries.uc_category is
  'UC Activities & Awards category, or NULL when not classified. The six values are UC''s own category names.';

alter table public.activities_entries drop constraint if exists activities_uc_category_check;
alter table public.activities_entries add constraint activities_uc_category_check
  check (uc_category is null or uc_category in (
    'award', 'educational_prep', 'extracurricular',
    'other_coursework', 'volunteering', 'work'
  ));

-- No RLS change. Both tables are already module-scoped on `profile`
-- (`can_view`/`can_edit`), and a column-agnostic UPDATE policy is correct here:
-- unlike `essays`, neither table is reachable by a share-link guest — there is
-- no `profile` equivalent of `essay_access`, so the weakest actor these policies
-- admit is a workspace member with profile=edit. Nothing to pin.
