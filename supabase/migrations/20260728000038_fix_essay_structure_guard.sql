-- Follow-up to 000037: the structural-pointer guard was too broad.
--
-- 000037 added `essay_structure_is_members_only` to prevent_guest_desk_writes().
-- It gates on `not is_member(workspace_id)`, copying the desk guard — but the
-- desk columns are only ever written by a signed-in person, whereas
-- `active_draft_id` is ALSO written by `create_initial_essay_draft()`, the AFTER
-- INSERT trigger that seeds every new essay's first version.
--
-- Under the service role `auth.uid()` is null, so `is_member()` is false and the
-- guard raised on the trigger's own UPDATE — breaking service-role essay
-- creation (seed-demo, the smoke scripts, anything in `scripts/`). Normal app
-- flow was unaffected (a member inserting an essay satisfies is_member), which
-- is exactly the kind of gap that reaches production unnoticed.
--
-- The invariant we actually want is "no AUTHENTICATED NON-MEMBER may re-parent
-- an essay" — i.e. a share-link guest. A null auth.uid() means no client actor
-- at all (service role / internal trigger), which was never the threat.
--
-- The desk half is deliberately left on the stricter `not is_member(...)`: it is
-- the 000035/000036 behaviour, `scripts/seed-demo.mjs` already works around it by
-- setting on_deck_at/due_date at INSERT time, and CLAUDE.md documents that.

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
          or new.active_draft_id is distinct from old.active_draft_id)
     and not public.is_member(new.workspace_id) then
    raise exception 'essay_structure_is_members_only'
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
