-- The UC application: eight Personal Insight Questions, four answers, ONE set
-- for all nine campuses.
--
-- UC is not a Common App school. It is one application covering every campus,
-- with no per-campus supplements — the four PIQs a student writes are read by
-- Berkeley, UCLA, San Diego and every other UC on their list. Quad had no way to
-- say that: `essays.list_school_id` is a single nullable FK, so a six-UC student
-- either wrote the same four answers six times or parked them in the bucket the
-- Essays page labels "Not tied to a school".
--
-- ---------------------------------------------------------------------------
-- WHY A COLUMN AND NOT A NEW `kind`
--
-- `kind = 'supplement'` is deliberate. A new kind value would mean editing every
-- enumeration of the union (types.ts, caseload-signals.ts, review_queue()'s
-- `returns table` signature, EssayInfoDialog's <select>, essays_kind_check) AND
-- would be silently excluded from `isOpenSupplement()` (src/lib/brief.ts:140),
-- so PIQs would vanish from the desk, the pile count and the shuffle on the day
-- they shipped. Behaviourally a PIQ IS the school-specific writing. Add only the
-- fact the schema does not already carry: WHICH of the eight this answers.
--
-- WHY list_school_id STAYS NULL
--
-- The four answers serve every UC campus. Pointing one at a campus makes it that
-- campus's essay and hides it from the other eight. `essays_uc_piq_shape_check`
-- makes that unrepresentable rather than merely discouraged — the client gate
-- (`canEditInfo`) is convenience, not a boundary.
--
-- Additive only. One nullable column, two checks, one partial index, and a
-- `create or replace` of the essays guard.
-- ---------------------------------------------------------------------------

alter table public.essays
  add column if not exists uc_piq_number int;

comment on column public.essays.uc_piq_number is
  'Which UC Personal Insight Question (1-8) this essay answers; NULL for everything else. A PIQ belongs to NO single campus — list_school_id stays null and the same four answers project onto every UC school page.';

alter table public.essays drop constraint if exists essays_uc_piq_number_check;
alter table public.essays add constraint essays_uc_piq_number_check
  check (uc_piq_number is null or uc_piq_number between 1 and 8);

-- A PIQ is shared, is application writing, and is not an activity draft.
alter table public.essays drop constraint if exists essays_uc_piq_shape_check;
alter table public.essays add constraint essays_uc_piq_shape_check
  check (
    uc_piq_number is null
    or (list_school_id is null
        and activity_entry_id is null
        and kind = 'supplement')
  );

-- At most one essay per question per workspace. Mirrors essays_activity_section_idx
-- (20260719000017:106-107): NULLs are distinct in a Postgres unique index, so the
-- ~100% of rows with a null number are unaffected. It is also the read index for
-- "project the PIQ set onto this UC school page", which runs on every UC page.
create unique index if not exists essays_uc_piq_idx
  on public.essays (workspace_id, uc_piq_number)
  where uc_piq_number is not null;

-- ---------------------------------------------------------------------------
-- The guard. Body copied verbatim from 000053; the ONE edit is `uc_piq_number`
-- joining the structural branch.
--
-- It belongs in the STRUCTURAL branch, not a new one, because that branch is
-- already scoped `auth.uid() is not null`. A fresh branch gated on a bare
-- `not is_member(...)` is what 000037 did, and it broke essay creation for every
-- script in scripts/ because create_initial_essay_draft() updates the row it just
-- seeded with no actor; 000038 fixed it. Not worth re-learning.
--
-- Why a guest must not write it: claiming a number also DENIES it to the
-- student's own answer (the partial unique index is workspace-wide), so this is
-- slot-squatting, not just vandalism.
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
          or new.active_draft_id is distinct from old.active_draft_id
          or new.uc_piq_number   is distinct from old.uc_piq_number)
     and not public.is_member(new.workspace_id) then
    raise exception 'essay_structure_is_members_only'
      using errcode = '42501';
  end if;

  -- The essay's DESCRIPTION is members-only: an edit share says "help me write
  -- this", not "decide what this is". content and status are deliberately absent
  -- from this list — see 000053's header.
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

-- `create or replace` PRESERVES the existing ACL — only `drop function` +
-- `create function` resets it to PostgreSQL's built-in EXECUTE TO PUBLIC, which
-- is the 000049 trap. Restated so this file alone describes the intended end
-- state; a revoke statement is not evidence, so scripts/smoke-grants.mjs is what
-- confirms the ACL. No `grant … to authenticated`: EXECUTE on a trigger function
-- is checked once at CREATE TRIGGER, not at fire time, and PostgREST does not
-- expose `returns trigger` functions at all (000053 sets the precedent).
revoke execute on function public.prevent_guest_desk_writes() from public, anon;
