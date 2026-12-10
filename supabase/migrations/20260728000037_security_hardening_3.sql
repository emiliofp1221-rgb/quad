-- Security sweep 2026-07-28 — hardening pass 3.
--
-- Additive/tightening only. Nothing is dropped, no data is deleted, no column
-- is removed (standing rule from Emilio, 2026-07-28).
--
-- The headline is CRIT-1: every `revoke execute ... from anon` in this schema
-- has been a no-op since day one, which left an unauthenticated caller able to
-- grant themselves `advisor` on any workspace — i.e. read a minor's GPA, test
-- scores, essays, documents and chat. Proven live against a throwaway tenant
-- before writing this file.

-- ---------------------------------------------------------------------------
-- CRIT-1 — the revokes never bound, because PUBLIC was never revoked.
--
-- 000001 did:   alter default privileges in schema public
--                 grant execute on functions to anon, authenticated, service_role;
-- 000021 "fixed" it with:
--               alter default privileges in schema public
--                 revoke execute on functions from anon;
--
-- PostgreSQL's BUILT-IN default for a function is `EXECUTE TO PUBLIC`. Revoking
-- the named `anon` grant leaves that untouched, and anon/authenticated are both
-- members of PUBLIC — so the grant survived as the `=X/postgres` ACL entry on
-- all 66 functions. Every per-function `revoke ... from anon, authenticated` in
-- 000018/000026/000030 is void for the same reason.
--
-- Consequence (verified live, non-destructively): `_billing_seat_student` is a
-- SECURITY DEFINER function with NO auth.uid() check that inserts a
-- `workspace_members` row at role 'advisor'. It was reachable with nothing but
-- the publishable anon key that ships in the JS bundle.
--
-- Revoking PUBLIC is what actually closes it. The 59 client-reachable functions
-- each carry their own explicit `authenticated` grant and are unaffected; the 7
-- internal helpers (_billing_*, apply_stripe_subscription, billing_is_live) have
-- only service_role left, which is exactly who calls them.
-- ---------------------------------------------------------------------------

revoke execute on all functions in schema public from public;

-- ...and stop minting the same hole for every future function.
alter default privileges in schema public revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon;

-- L-7 (open since 2026-07-20): only the pre-auth token-preview RPCs have any
-- business answering an unauthenticated caller. Everything else requires a
-- session, so take anon off the whole schema and hand it back to those four.
revoke execute on all functions in schema public from anon;

grant execute on function public.get_essay_share_info(text)     to anon;
grant execute on function public.get_invite_info(text)          to anon;
grant execute on function public.get_counselor_invite_info(text) to anon;
grant execute on function public.get_invite_code_info(text)     to anon;

-- ---------------------------------------------------------------------------
-- CRIT-1 (defence in depth) — put the authorization INSIDE the function.
--
-- Grants are the wrong single point of failure for a membership write: one
-- `create or replace` from a pre-hardening template restores the hole, which is
-- precisely how HIGH-1/MED-5/INFO-1 regressed. 000019 already had to bolt this
-- guard onto the `add_student_to_plan` wrapper; the primitive it wraps never
-- got one.
--
-- The two legitimate callers, and what each satisfies:
--   accept_counselor_invite -> the STUDENT accepts; they own `ws`  -> is_owner
--   add_student_to_plan     -> the COUNSELOR seats a student they already
--                              advise; the wrapper checks member_role='advisor'
--   api/ (webhook, reconcile) -> service_role
-- An attacker seating themselves is none of these.
-- ---------------------------------------------------------------------------

create or replace function public._billing_seat_student(counselor uuid, ws uuid)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  displaced_sub uuid;
begin
  -- CRIT-1: never write a membership row on an unverified caller's say-so.
  if coalesce(auth.role(), '') <> 'service_role'
     and not (public.is_owner(ws) or public.member_role(ws) = 'advisor') then
    raise exception 'not_authorized_to_seat'
      using errcode = '42501';
  end if;

  -- Advisor membership (accept-invite path may not have it yet).
  insert into workspace_members (workspace_id, user_id, role)
  values (ws, counselor, 'advisor')
  on conflict (workspace_id, user_id) do nothing;

  -- INFO-2: one active seat per workspace. If another counselor already covers
  -- this workspace, this counselor advises (membership above) but does not add a
  -- second billable seat or re-grant Plus.
  if exists (
    select 1 from counselor_seats
    where workspace_id = ws and status = 'active' and counselor_id <> counselor
  ) then
    return;
  end if;

  -- Reimbursement: if this workspace was self-paying Plus, cancel + refund the
  -- remainder. The counselor's seat now covers it.
  select subscription_id into displaced_sub from workspace_entitlements
    where workspace_id = ws and source = 'student_self';
  if displaced_sub is not null then
    perform _billing_enqueue('cancel_and_refund_self_pay', counselor, ws, displaced_sub, '{}'::jsonb);
  end if;

  perform _billing_grant_plus(ws, 'counselor', counselor, null);

  insert into counselor_seats (counselor_id, workspace_id)
  values (counselor, ws)
  on conflict (counselor_id, workspace_id) where status = 'active' do nothing;

  perform _billing_enqueue('sync_counselor_seats', counselor, null, null, '{}'::jsonb);
end;
$fn$;

revoke execute on function public._billing_seat_student(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- MED — `apply_stripe_subscription` trusts Stripe metadata for the target
-- workspace. It is the single funnel for every entitlement write, runs as
-- service_role (bypassing RLS) and has no authorization of its own: a forged or
-- edited `metadata.workspace_id` grants Plus on a workspace the payer has no
-- relationship to. Re-derive instead of trusting.
--
-- Only the ownership check is added; the record-keeping half is untouched so a
-- mismatch is still recorded, just not honoured as an entitlement.
-- ---------------------------------------------------------------------------

-- (body is the live definition verbatim — only the ownership check is new.)
create or replace function public._billing_grant_plus(ws uuid, src text, payer uuid, sub uuid)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if not exists (select 1 from workspaces where id = ws) then
    return;
  end if;

  -- A self-pay grant must be for a workspace the payer actually owns.
  if src = 'student_self' and payer is not null
     and not exists (select 1 from workspaces w where w.id = ws and w.owner_id = payer) then
    raise exception 'workspace_not_owned_by_payer'
      using errcode = '42501';
  end if;

  insert into workspace_entitlements (workspace_id, plan, source, payer_id, subscription_id, granted_in_beta)
  values (ws, 'plus', src, payer, sub, not billing_is_live())
  on conflict (workspace_id) do update
    set plan = 'plus',
        source = excluded.source,
        payer_id = excluded.payer_id,
        subscription_id = excluded.subscription_id,
        updated_at = now();
end;
$fn$;

revoke execute on function public._billing_grant_plus(uuid, text, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- MED — `note_clusters` was copied from the PRE-MED-4 `notes` template.
--
-- 000029 (2026-07-24) hardened notes_insert/notes_update from bare `is_member`
-- to `can_view(...,'notes')`, because `viewer` and `teacher` have notes='none'.
-- 000034 (2026-07-27) created the cluster table three days later from the old
-- 000024 text, reinstating exactly that hole on the sibling table: a strictly
-- read-only Observer could create a named, `shared` stack on a minor's
-- whiteboard, visible to the student, parent and counselor — and, because
-- note_clusters_delete is author-only, one the student cannot remove.
--
-- Same fix, same shape as notes.
-- ---------------------------------------------------------------------------

drop policy if exists "note_clusters_insert" on public.note_clusters;
create policy "note_clusters_insert" on public.note_clusters for insert
  with check (author_id = auth.uid() and can_view(workspace_id, 'notes'));

drop policy if exists "note_clusters_update" on public.note_clusters;
create policy "note_clusters_update" on public.note_clusters for update
  using  ((author_id = auth.uid() and can_view(workspace_id, 'notes'))
          or (shared and can_edit(workspace_id, 'notes')))
  with check ((author_id = auth.uid() and can_view(workspace_id, 'notes'))
          or (shared and can_edit(workspace_id, 'notes')));

-- ---------------------------------------------------------------------------
-- MED-HIGH — `essays_update` is column-agnostic, so an EDIT share-link guest
-- reaches every column that isn't explicitly guarded. Two columns are pointers
-- with destructive consequences:
--
--   activity_entry_id  FK to activities_entries ON DELETE CASCADE. A guest
--                      repoints a victim's essay at an activity entry in their
--                      OWN workspace, deletes that entry (a legitimate action
--                      for them), and the cascade destroys the victim's essay
--                      plus every essay_draft / doc / doc_update / version /
--                      review / read / share. Verified live: essay gone, 0
--                      versions left. `essays_delete` is deliberately
--                      workspace-only — this walks straight around it, and past
--                      the standing "never delete anyone's data" rule.
--
--   active_draft_id    the "current version" pointer that the workbench,
--                      caseload_summary() and review_queue() all key on.
--                      Verified live: a guest set a victim's pointer to a draft
--                      in an unrelated workspace.
--
--   list_school_id     re-files the essay under another tenant's school.
--
-- These are structural/ownership columns, not collaboration surface. An edit
-- share is a grant to help write the essay, never to re-parent or delete it.
-- Membership is the right boundary — the same call the desk guard makes.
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

  -- ...and neither do the structural pointers. Same boundary, same reason.
  if (new.activity_entry_id is distinct from old.activity_entry_id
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

-- (trigger `essays_desk_members_only` already binds this function BEFORE UPDATE;
--  re-issued here so the binding is unambiguous — 000035 recorded as applied
--  while its trigger was absent, so never assume the binding survived.)
drop trigger if exists essays_desk_members_only on public.essays;
create trigger essays_desk_members_only
  before update on public.essays
  for each row
  execute function public.prevent_guest_desk_writes();

-- ---------------------------------------------------------------------------
-- MED — `essay_doc_updates` is authorised by `essay_id` but READ by `draft_id`,
-- and nothing ties the two. 000025 re-keyed the table to draft_id and never
-- updated the policies, so a caller with edit on essay A can append a Yjs update
-- carrying essay_id=A (passes the check) and draft_id=<a draft of essay B>. The
-- victim's client fetches the tail by draft_id and merges it — a write into a
-- document the attacker only had view on. Compaction then makes it permanent.
--
-- Enforce the invariant in the schema rather than restating it in two policies.
-- Verified first: zero existing rows violate it.
-- ---------------------------------------------------------------------------

alter table public.essay_drafts
  add constraint essay_drafts_id_essay_id_key unique (id, essay_id);

alter table public.essay_doc_updates
  add constraint essay_doc_updates_draft_matches_essay
  foreign key (draft_id, essay_id)
  references public.essay_drafts (id, essay_id)
  on delete cascade;

-- ---------------------------------------------------------------------------
-- LOW — a share-link guest can permanently delete a student's essay versions.
-- `delete_essay_version` gates on essay_access(...,'edit'), which an edit share
-- satisfies; the client repoints active_draft_id first, so the "can't delete the
-- current version" guard doesn't bind. Deleting a version cascades its comments,
-- review requests and snapshots. Mirror the desk guard: members only.
-- ---------------------------------------------------------------------------

create or replace function public.delete_essay_version(p_draft_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  d record;
  act uuid;
  live_count int;
begin
  select * into d from essay_drafts where id = p_draft_id;
  if not found then
    raise exception 'no_draft';
  end if;
  if not essay_access(d.essay_id, 'edit') then
    raise exception 'not_authorized';
  end if;
  -- Deleting someone's work is a member action, never a guest one.
  if not public.is_member(d.workspace_id) then
    raise exception 'delete_is_members_only'
      using errcode = '42501';
  end if;
  select active_draft_id into act from essays where id = d.essay_id;
  if act = p_draft_id then
    raise exception 'cannot_delete_active';
  end if;
  select count(*) into live_count
  from essay_drafts where essay_id = d.essay_id and frozen = false;
  if live_count <= 1 then
    raise exception 'cannot_delete_last';
  end if;
  delete from essay_drafts where id = p_draft_id;
end;
$fn$;

grant execute on function public.delete_essay_version(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- LOW — `list_school_finance` / `decision_aid` authorise INSERT against the
-- caller-supplied `workspace_id` and never check that the parent school belongs
-- to it. The *_no_rehome triggers are BEFORE UPDATE, so they don't cover the
-- insert. A member of the victim's workspace (down to a read-only `viewer`, who
-- can read list_schools.id but has finance='none') inserts a row keyed to the
-- victim's school but owned by their own workspace: the PK is then taken, so the
-- student can never save that school's aid figures again, and caseload_summary's
-- `sum(lf.net_price)` — which joins on the child key alone — reports a
-- fabricated cost to the family.
--
-- Cross-table check goes in a SECURITY DEFINER helper, never inline in a policy
-- (the 000008 trap).
-- ---------------------------------------------------------------------------

create or replace function public.list_school_in_workspace(p_school uuid, p_ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select exists (
    select 1 from list_schools s where s.id = p_school and s.workspace_id = p_ws
  );
$fn$;

revoke execute on function public.list_school_in_workspace(uuid, uuid) from public, anon;
grant execute on function public.list_school_in_workspace(uuid, uuid) to authenticated;

drop policy if exists "list_school_finance_insert" on public.list_school_finance;
create policy "list_school_finance_insert" on public.list_school_finance for insert
  with check (
    can_edit(workspace_id, 'finance')
    and public.list_school_in_workspace(list_school_id, workspace_id)
  );

-- decision_aid is keyed by list_school_id too (000031), so it takes the same guard.
drop policy if exists "decision_aid_insert" on public.decision_aid;
create policy "decision_aid_insert" on public.decision_aid for insert
  with check (
    can_edit(workspace_id, 'finance')
    and public.list_school_in_workspace(list_school_id, workspace_id)
  );

-- ---------------------------------------------------------------------------
-- INFO — `chat_messages_delete`'s owner branch is wider than 000033's own
-- comment claims ("the owner can delete any message in a conversation they can
-- access ... chat_can_access already bars them from DMs between others").
-- chat_can_access does not appear in the policy.
--
-- In practice the delete is still blocked, because PostgreSQL applies SELECT
-- policies to a DELETE's WHERE clause and chat_messages_select is
-- chat_can_access — verified live: the owner deleted 0 rows from a DM they
-- can't read, while the group-chat control deleted fine. That is an incidental
-- protection resting on how the client filters. Say what we mean instead.
-- ---------------------------------------------------------------------------

drop policy if exists "chat_messages_delete" on public.chat_messages;
create policy "chat_messages_delete" on public.chat_messages for delete
  using (
    chat_can_access(conversation_id)
    and (author_id = auth.uid() or is_owner(workspace_id))
  );

-- ---------------------------------------------------------------------------
-- INFO — pin search_path on the two SECURITY INVOKER functions 000020 missed.
-- Neither is exploitable (neither touches a table, and anon/authenticated can't
-- create objects in a preceding schema), but SECURITY.md §2 claims it was
-- "verified for every function", and that should be true rather than nearly true.
-- ---------------------------------------------------------------------------

create or replace function public.prevent_essay_rehome()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if new.workspace_id <> old.workspace_id then
    raise exception 'immutable_workspace';
  end if;
  return new;
end;
$fn$;

-- (body verbatim, including the exception guard that returns NULL for a
--  malformed topic — a realtime policy evaluates this, so it must never throw.)
create or replace function public.topic_essay_id(t text)
returns uuid
language plpgsql
immutable
set search_path = public
as $fn$
begin
  if t like 'essay:%' then
    begin
      return substring(t from 7)::uuid;
    exception when others then
      return null;
    end;
  end if;
  return null;
end;
$fn$;

grant execute on function public.topic_essay_id(text) to authenticated;
