-- ============================================================================
-- Security audit follow-up — deferred items, backend part (2026-07-24).
-- Tightening-only. Ships two of the deferred findings' server-side changes:
--   INFO-2  one billable seat per workspace (two counselors no longer double-bill)
--   LOW-1   activity feed hides finance/docs/decisions rows from module-denied
--           roles (backfill existing rows + gate reads). The client half — making
--           logActivity pass entityType for new rows — deploys with the frontend.
-- (The finance column split MED-1/MED-2 and the OAuth/reauth items ride separate
-- migrations / the frontend PR; see SECURITY.md §7/§8.)
-- ============================================================================


-- ---------- INFO-2: bill a workspace to only ONE counselor ----------
-- counselor_seats is unique per (counselor_id, workspace_id) but not per
-- workspace, so two counselors advising the same student each held an active
-- seat and — once billing is live — each got charged for that student. Guard the
-- seating helper: if a DIFFERENT counselor already holds an active seat here, the
-- second counselor still advises (membership is inserted first) but no second
-- billable seat / plan grant is created. A hard unique index would instead raise
-- an unhandled error in the accept-invite path, so this is the graceful form.
-- (Billing is dormant, so nothing is charged today — this closes the latent bug.)
create or replace function public._billing_seat_student(counselor uuid, ws uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  displaced_sub uuid;
begin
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
$$;
revoke execute on function public._billing_seat_student(uuid, uuid) from anon, authenticated;


-- ---------- LOW-1: activity feed must respect the finance/docs/decisions gate ----------
-- The workspace-wide activity feed leaked finance/docs identifiers (e.g. a
-- scholarship name, a recommender's name) to roles denied that module, because
-- activity_select gated only on is_member. Gate reads by the module implied by
-- entity_type — but only for the sensitive modules, so general/essay/school/
-- planning activity stays visible to every member. First backfill the entity_type
-- of existing sensitive rows (they were logged with a NULL entity_type and the
-- name in the free-text summary), so the gate covers them; new rows get a proper
-- entity_type from the updated client.
update public.activity set entity_type = 'scholarship'
  where entity_type is null and verb in ('scholarship_added', 'scholarship_won');
update public.activity set entity_type = 'document'
  where entity_type is null and verb = 'rec_submitted';

drop policy if exists "activity_select" on public.activity;
create policy "activity_select" on public.activity for select
  using (
    is_member(workspace_id)
    and (
      comment_module(entity_type) not in ('finance', 'docs', 'decisions')
      or can_view(workspace_id, comment_module(entity_type))
    )
  );
