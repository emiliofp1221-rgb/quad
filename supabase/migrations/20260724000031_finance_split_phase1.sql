-- ============================================================================
-- MED-1 / MED-2 — financial-aid column split, PHASE 1 (additive, safe).
--
-- The finance figures on `decisions` (coa/aid_grants/aid_work_study/aid_loans)
-- and `list_schools` (net_price/app_fee/fee_waived) sit on rows gated only by the
-- decisions/schools module, so a finance-DENIED advisor/teacher/viewer can read a
-- family's aid package via a direct PostgREST select (RLS is row-level — a visible
-- row exposes every column). Fix: move those columns into finance-gated child
-- tables and read/write them from the client.
--
-- This is a TWO-PHASE deploy. Phase 1 (this file) is purely additive — it creates
-- the child tables, copies the data, gates them on the finance module, and keeps
-- the base columns in sync via a trigger so the currently-deployed (old) client
-- keeps working. The leak is NOT yet closed (the base columns still exist).
-- Phase 2 (20260724000032_finance_split_phase2.sql) re-points caseload_summary and
-- DROPS the base columns — apply it ONLY AFTER the new client is live in prod.
-- ============================================================================


-- ---------- decision_aid (finance-gated aid figures for a decision) ----------
create table public.decision_aid (
  list_school_id uuid primary key references public.decisions (list_school_id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  coa numeric,
  aid_grants numeric,
  aid_work_study numeric,
  aid_loans numeric
);
create index decision_aid_workspace_idx on public.decision_aid (workspace_id);

insert into public.decision_aid (list_school_id, workspace_id, coa, aid_grants, aid_work_study, aid_loans)
select list_school_id, workspace_id, coa, aid_grants, aid_work_study, aid_loans
from public.decisions
where coa is not null or aid_grants is not null or aid_work_study is not null or aid_loans is not null;

alter table public.decision_aid enable row level security;
create policy "decision_aid_select" on public.decision_aid for select
  using (can_view(workspace_id, 'finance'));
create policy "decision_aid_insert" on public.decision_aid for insert
  with check (can_edit(workspace_id, 'finance'));
create policy "decision_aid_update" on public.decision_aid for update
  using (can_edit(workspace_id, 'finance'))
  with check (can_edit(workspace_id, 'finance'));
create policy "decision_aid_delete" on public.decision_aid for delete
  using (can_edit(workspace_id, 'finance'));

-- Relocation guard (standing rule for any tenant-scoped table).
drop trigger if exists decision_aid_no_rehome on public.decision_aid;
create trigger decision_aid_no_rehome before update on public.decision_aid
  for each row execute function public.prevent_rehome('workspace_id', 'list_school_id');

alter publication supabase_realtime add table public.decision_aid;


-- ---------- list_school_finance (finance-gated cost columns for a school) ----------
create table public.list_school_finance (
  list_school_id uuid primary key references public.list_schools (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  net_price numeric,
  app_fee numeric,
  fee_waived boolean not null default false
);
create index list_school_finance_workspace_idx on public.list_school_finance (workspace_id);

insert into public.list_school_finance (list_school_id, workspace_id, net_price, app_fee, fee_waived)
select id, workspace_id, net_price, app_fee, fee_waived
from public.list_schools
where net_price is not null or app_fee is not null or fee_waived;

alter table public.list_school_finance enable row level security;
create policy "list_school_finance_select" on public.list_school_finance for select
  using (can_view(workspace_id, 'finance'));
create policy "list_school_finance_insert" on public.list_school_finance for insert
  with check (can_edit(workspace_id, 'finance'));
create policy "list_school_finance_update" on public.list_school_finance for update
  using (can_edit(workspace_id, 'finance'))
  with check (can_edit(workspace_id, 'finance'));
create policy "list_school_finance_delete" on public.list_school_finance for delete
  using (can_edit(workspace_id, 'finance'));

drop trigger if exists list_school_finance_no_rehome on public.list_school_finance;
create trigger list_school_finance_no_rehome before update on public.list_school_finance
  for each row execute function public.prevent_rehome('workspace_id', 'list_school_id');

alter publication supabase_realtime add table public.list_school_finance;


-- ---------- transition sync: base columns -> child tables ----------
-- During the rollout the OLD client still writes the base columns; mirror those
-- writes into the child tables so no aid edit is lost before the base columns are
-- dropped. The condition is the safety valve: we mirror ONLY when a finance value
-- actually changed (or a non-null insert), so the NEW client's write to
-- `decisions`/`list_schools` — which never touches the finance columns — can never
-- clobber the authoritative child row. SECURITY DEFINER so the mirror runs
-- regardless of who made the (already-authorized) base write.
create or replace function public._sync_decision_aid()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and new.coa is not distinct from old.coa
     and new.aid_grants is not distinct from old.aid_grants
     and new.aid_work_study is not distinct from old.aid_work_study
     and new.aid_loans is not distinct from old.aid_loans then
    return new;
  end if;
  if tg_op = 'INSERT'
     and new.coa is null and new.aid_grants is null
     and new.aid_work_study is null and new.aid_loans is null then
    return new;
  end if;
  insert into public.decision_aid (list_school_id, workspace_id, coa, aid_grants, aid_work_study, aid_loans)
  values (new.list_school_id, new.workspace_id, new.coa, new.aid_grants, new.aid_work_study, new.aid_loans)
  on conflict (list_school_id) do update set
    workspace_id = excluded.workspace_id,
    coa = excluded.coa,
    aid_grants = excluded.aid_grants,
    aid_work_study = excluded.aid_work_study,
    aid_loans = excluded.aid_loans;
  return new;
end $$;
drop trigger if exists decisions_sync_aid on public.decisions;
create trigger decisions_sync_aid after insert or update on public.decisions
  for each row execute function public._sync_decision_aid();

create or replace function public._sync_list_school_finance()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and new.net_price is not distinct from old.net_price
     and new.app_fee is not distinct from old.app_fee
     and new.fee_waived is not distinct from old.fee_waived then
    return new;
  end if;
  if tg_op = 'INSERT'
     and new.net_price is null and new.app_fee is null and new.fee_waived = false then
    return new;
  end if;
  insert into public.list_school_finance (list_school_id, workspace_id, net_price, app_fee, fee_waived)
  values (new.id, new.workspace_id, new.net_price, new.app_fee, new.fee_waived)
  on conflict (list_school_id) do update set
    workspace_id = excluded.workspace_id,
    net_price = excluded.net_price,
    app_fee = excluded.app_fee,
    fee_waived = excluded.fee_waived;
  return new;
end $$;
drop trigger if exists list_schools_sync_finance on public.list_schools;
create trigger list_schools_sync_finance after insert or update on public.list_schools
  for each row execute function public._sync_list_school_finance();
