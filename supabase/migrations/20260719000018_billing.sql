-- Billing / subscriptions (dormant until go-live).
--
-- Model:
--   * Students never pay to *apply*. "Quad Plus" is an entitlement on a
--     workspace (unlimited collaborators, etc. — gating is plumbing-only for
--     now, enforced later via src/lib/entitlements.ts).
--   * A student can self-pay Plus ($9.99/mo or $59/application-year).
--   * A COUNSELOR pays one subscription: $10/mo base + $3/mo per student they
--     add. Each student they add gets that workspace put on Plus, covered by
--     the counselor. Modelled as ONE Stripe subscription with two items
--     (base qty 1 + seat qty N); the seat quantity mirrors the seat ledger.
--
-- Architecture: the DATABASE is the source of truth. Every mutation runs
-- through a SECURITY DEFINER RPC that writes the truth and, when a Stripe side
-- effect is needed, enqueues a row in the `billing_actions` outbox. A separate
-- serverless reconcile endpoint drains that outbox against Stripe *only when
-- billing is live*. In beta the outbox is drained as no-ops, so the whole
-- product (counselor adds student -> workspace shows Plus) works end-to-end
-- with zero Stripe connectivity and nobody is ever charged.
--
-- This migration is purely ADDITIVE: it creates new tables/functions and one
-- trigger on a new table. It does not alter any existing table or RPC, so
-- applying it cannot affect the already-deployed app (which references none of
-- these objects yet).
--
-- NB: init.sql's `alter default privileges` grants ALL on new tables and
-- EXECUTE on new functions to anon+authenticated, so RLS is the ONLY thing
-- protecting these tables — every table enables RLS, and tables with no
-- permissive write policy are writable only through SECURITY DEFINER RPCs
-- (which run as the function owner and bypass RLS) or service_role.

-- ---------- go-live switch (single row) ----------
-- Flipped to true at cutover. Governs whether new Plus grants are marked as
-- beta free-grants, and lets the client read whether real billing is on.
create table public.billing_config (
  id boolean primary key default true check (id),
  live boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.billing_config (id, live) values (true, false)
  on conflict (id) do nothing;

alter table public.billing_config enable row level security;
create policy "billing_config_read" on public.billing_config for select using (true);
-- No write policy: only service_role (dashboard/scripts) flips the switch.

create or replace function public.billing_is_live()
returns boolean
language sql
stable
security definer
set search_path = public
as $$ select coalesce((select live from billing_config where id), false) $$;
revoke execute on function public.billing_is_live() from anon, authenticated;

-- ---------- payer -> Stripe customer map ----------
create table public.stripe_customers (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  stripe_customer_id text unique not null,
  created_at timestamptz not null default now()
);

alter table public.stripe_customers enable row level security;
create policy "stripe_customers_select_self" on public.stripe_customers for select
  using (user_id = auth.uid());
-- Writes: RPC / service_role only.

-- ---------- subscriptions (student self-pay OR counselor) ----------
create table public.billing_subscriptions (
  id uuid primary key default gen_random_uuid(),
  stripe_subscription_id text unique,
  stripe_customer_id text,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  -- For student_plus this is the covered workspace; for counselor it is null
  -- (the counselor covers many workspaces via counselor_seats).
  workspace_id uuid references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('student_plus', 'counselor')),
  plan text,
  status text not null default 'incomplete'
    check (status in ('active','trialing','past_due','canceled','incomplete','incomplete_expired','unpaid','paused')),
  base_item_id text,
  seat_item_id text,
  seat_quantity int not null default 0,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index billing_subscriptions_owner_idx on public.billing_subscriptions (owner_id);
create index billing_subscriptions_workspace_idx on public.billing_subscriptions (workspace_id);

alter table public.billing_subscriptions enable row level security;
create policy "billing_subscriptions_select_self" on public.billing_subscriptions for select
  using (owner_id = auth.uid());
-- Writes: RPC / service_role only.

create trigger billing_subscriptions_touch
  before update on public.billing_subscriptions
  for each row execute function public.set_updated_at();

-- ---------- per-workspace Plus entitlement (client gating source) ----------
-- Convention: a ROW means Plus. No row = free.
create table public.workspace_entitlements (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  plan text not null default 'plus' check (plan in ('free','plus')),
  source text check (source in ('student_self','counselor')),
  payer_id uuid references public.profiles (id) on delete set null,
  subscription_id uuid references public.billing_subscriptions (id) on delete set null,
  granted_in_beta boolean not null default false,
  since timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.workspace_entitlements enable row level security;
-- Every member of the workspace (student AND their counselor) can read it.
create policy "workspace_entitlements_select_member" on public.workspace_entitlements for select
  using (is_member(workspace_id));
-- Writes: RPC / service_role only.

create trigger workspace_entitlements_touch
  before update on public.workspace_entitlements
  for each row execute function public.set_updated_at();

-- ---------- counselor <-> student seat ledger (source of truth for count) ----------
create table public.counselor_seats (
  id uuid primary key default gen_random_uuid(),
  counselor_id uuid not null references public.profiles (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  subscription_id uuid references public.billing_subscriptions (id) on delete set null,
  status text not null default 'active' check (status in ('active','removed')),
  added_at timestamptz not null default now(),
  removed_at timestamptz
);

create index counselor_seats_counselor_idx on public.counselor_seats (counselor_id);
create index counselor_seats_workspace_idx on public.counselor_seats (workspace_id);
-- One active seat per (counselor, workspace).
create unique index counselor_seats_active_uniq
  on public.counselor_seats (counselor_id, workspace_id) where status = 'active';

alter table public.counselor_seats enable row level security;
create policy "counselor_seats_select" on public.counselor_seats for select
  using (counselor_id = auth.uid() or is_owner(workspace_id));
-- Writes: RPC / service_role only.

-- ---------- counselor-originated invites ----------
-- Parallel to `invites`, but NOT workspace-scoped: a brand-new student has no
-- workspace yet, so the owner-only `invites` machinery cannot express this.
create table public.counselor_invites (
  id uuid primary key default gen_random_uuid(),
  token text not null unique default encode(gen_random_bytes(16), 'hex'),
  counselor_id uuid not null references public.profiles (id) on delete cascade,
  student_email text,
  label text,
  status text not null default 'pending' check (status in ('pending','accepted','revoked')),
  expires_at timestamptz not null default now() + interval '30 days',
  max_uses int not null default 1,
  use_count int not null default 0,
  accepted_workspace_id uuid references public.workspaces (id) on delete set null,
  created_at timestamptz not null default now()
);

create index counselor_invites_counselor_idx on public.counselor_invites (counselor_id);

alter table public.counselor_invites enable row level security;
create policy "counselor_invites_all_self" on public.counselor_invites for all
  using (counselor_id = auth.uid()) with check (counselor_id = auth.uid());

-- ---------- Stripe side-effect outbox (service_role only) ----------
create table public.billing_actions (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('sync_counselor_seats','cancel_and_refund_self_pay','cancel_subscription')),
  counselor_id uuid,
  workspace_id uuid,
  subscription_id uuid,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','done','skipped','error')),
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

create index billing_actions_pending_idx on public.billing_actions (status, created_at)
  where status = 'pending';

alter table public.billing_actions enable row level security;
-- No policy at all: only service_role (webhook/reconcile) touches this.

-- =====================================================================
-- Internal helpers (SECURITY DEFINER; not callable by clients)
-- =====================================================================

-- Grant / refresh Plus on a workspace.
create or replace function public._billing_grant_plus(
  ws uuid, src text, payer uuid, sub uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from workspaces where id = ws) then
    return;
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
$$;
revoke execute on function public._billing_grant_plus(uuid, text, uuid, uuid) from anon, authenticated;

-- Drop Plus (back to free).
create or replace function public._billing_revoke_plus(ws uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from workspace_entitlements where workspace_id = ws;
end;
$$;
revoke execute on function public._billing_revoke_plus(uuid) from anon, authenticated;

-- Recompute a workspace's plan from the ledger + self-pay subs. The single
-- reconciler used after any change. Counselor coverage wins over self-pay.
create or replace function public._billing_recompute_plan(ws uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  seat record;
  sub record;
begin
  if not exists (select 1 from workspaces where id = ws) then
    return; -- workspace is being deleted; nothing to keep in sync
  end if;

  select * into seat from counselor_seats
    where workspace_id = ws and status = 'active'
    order by added_at asc limit 1;
  if seat.id is not null then
    perform _billing_grant_plus(ws, 'counselor', seat.counselor_id, seat.subscription_id);
    return;
  end if;

  select * into sub from billing_subscriptions
    where workspace_id = ws and kind = 'student_plus'
      and status in ('active','trialing') limit 1;
  if sub.id is not null then
    perform _billing_grant_plus(ws, 'student_self', sub.owner_id, sub.id);
    return;
  end if;

  perform _billing_revoke_plus(ws);
end;
$$;
revoke execute on function public._billing_recompute_plan(uuid) from anon, authenticated;

-- Enqueue a Stripe side effect.
create or replace function public._billing_enqueue(
  p_kind text, p_counselor uuid, p_workspace uuid, p_subscription uuid, p_payload jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into billing_actions (kind, counselor_id, workspace_id, subscription_id, payload)
  values (p_kind, p_counselor, p_workspace, p_subscription, coalesce(p_payload, '{}'::jsonb));
$$;
revoke execute on function public._billing_enqueue(text, uuid, uuid, uuid, jsonb) from anon, authenticated;

-- Core: put a student's workspace on a counselor's plan (idempotent).
-- Ensures the advisor membership exists, handles reimbursement of a displaced
-- self-payer, grants Plus, adds the seat, enqueues the Stripe seat sync.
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

-- =====================================================================
-- Client-facing RPCs
-- =====================================================================

-- Counselor creates an invite link to bring a student (new or existing) onto
-- their plan. Returns the invite id + token.
create or replace function public.create_counselor_invite(student_email text default null, label text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  inv record;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  insert into counselor_invites (counselor_id, student_email, label)
  values (auth.uid(), nullif(trim(student_email), ''), nullif(trim(label), ''))
  returning * into inv;
  return jsonb_build_object('id', inv.id, 'token', inv.token, 'expires_at', inv.expires_at);
end;
$$;

create or replace function public.revoke_counselor_invite(inv_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update counselor_invites set status = 'revoked'
    where id = inv_id and counselor_id = auth.uid();
end;
$$;

-- Public preview shown on the counselor-invite join page before the student
-- has any relationship. Mirrors get_invite_info.
create or replace function public.get_counselor_invite_info(invite_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  inv record;
begin
  select ci.*, p.name as counselor_name
  into inv
  from counselor_invites ci
  join profiles p on p.id = ci.counselor_id
  where ci.token = invite_token;

  if inv is null then
    return jsonb_build_object('valid', false, 'reason', 'not_found');
  end if;
  if inv.status = 'revoked' then
    return jsonb_build_object('valid', false, 'reason', 'revoked');
  end if;
  if inv.expires_at < now() then
    return jsonb_build_object('valid', false, 'reason', 'expired');
  end if;
  if inv.use_count >= inv.max_uses then
    return jsonb_build_object('valid', false, 'reason', 'used');
  end if;

  return jsonb_build_object(
    'valid', true,
    'counselor_name', inv.counselor_name,
    'student_email', inv.student_email
  );
end;
$$;

-- Student accepts a counselor invite. Resolves (or creates) the student's own
-- workspace, links the counselor as advisor, and seats the student on the
-- counselor's plan. Returns the workspace id.
create or replace function public.accept_counselor_invite(invite_token text, ws_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  inv record;
  ws uuid;
  student_name text;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into inv from counselor_invites where token = invite_token for update;
  if inv is null then
    raise exception 'invite_not_found';
  end if;
  if inv.status = 'revoked' or inv.expires_at < now() or inv.use_count >= inv.max_uses then
    raise exception 'invite_invalid';
  end if;
  if inv.counselor_id = auth.uid() then
    raise exception 'cannot_accept_own_invite';
  end if;

  -- Resolve the workspace the student owns (or create one for a fresh signup).
  if ws_id is not null then
    select id into ws from workspaces where id = ws_id and owner_id = auth.uid();
    if ws is null then
      raise exception 'not_your_workspace';
    end if;
  else
    select id into ws from workspaces where owner_id = auth.uid()
      order by created_at desc limit 1;
    if ws is null then
      select coalesce(nullif(trim(name), ''), 'My') into student_name
        from profiles where id = auth.uid();
      select public.create_workspace(student_name || '''s College App', null) into ws;
    end if;
  end if;

  perform _billing_seat_student(inv.counselor_id, ws);

  update counselor_invites
    set use_count = use_count + 1,
        accepted_workspace_id = ws,
        status = case when use_count + 1 >= max_uses then 'accepted' else status end
    where id = inv.id;

  insert into notifications (user_id, workspace_id, actor_id, kind, title)
  select inv.counselor_id, ws, auth.uid(), 'joined',
         coalesce((select name from profiles where id = auth.uid()), 'A student')
           || ' joined your caseload';

  return ws;
end;
$$;

-- Counselor puts an EXISTING student (one they already advise) onto their plan,
-- without a fresh invite. Caller must already be an advisor on the workspace.
create or replace function public.add_student_to_plan(ws_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  if member_role(ws_id) <> 'advisor' then
    raise exception 'not_advisor';
  end if;
  perform _billing_seat_student(auth.uid(), ws_id);
end;
$$;

-- Counselor removes a student from their plan.
create or replace function public.remove_counselor_seat(ws_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  update counselor_seats
    set status = 'removed', removed_at = now()
    where counselor_id = auth.uid() and workspace_id = ws_id and status = 'active';
  perform _billing_recompute_plan(ws_id);
  perform _billing_enqueue('sync_counselor_seats', auth.uid(), null, null, '{}'::jsonb);
end;
$$;

-- =====================================================================
-- Webhook-facing RPC (service_role only)
-- =====================================================================
-- Upsert a subscription from a NORMALISED payload produced by the api/ layer
-- (which knows the Stripe price IDs; the DB stays price-ID agnostic).
-- Expected keys: stripe_subscription_id, stripe_customer_id, owner_id,
--   workspace_id, kind, plan, status, current_period_end (unix seconds),
--   cancel_at_period_end, base_item_id, seat_item_id, seat_quantity.
create or replace function public.apply_stripe_subscription(payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  sub_id uuid;
  v_kind text := payload->>'kind';
  v_owner uuid := nullif(payload->>'owner_id','')::uuid;
  v_ws uuid := nullif(payload->>'workspace_id','')::uuid;
  v_status text := coalesce(payload->>'status','incomplete');
  seat record;
begin
  insert into billing_subscriptions (
    stripe_subscription_id, stripe_customer_id, owner_id, workspace_id, kind, plan,
    status, base_item_id, seat_item_id, seat_quantity, current_period_end, cancel_at_period_end)
  values (
    payload->>'stripe_subscription_id',
    payload->>'stripe_customer_id',
    v_owner, v_ws, v_kind, payload->>'plan',
    v_status,
    payload->>'base_item_id',
    payload->>'seat_item_id',
    coalesce((payload->>'seat_quantity')::int, 0),
    case when payload ? 'current_period_end'
      then to_timestamp((payload->>'current_period_end')::bigint) else null end,
    coalesce((payload->>'cancel_at_period_end')::boolean, false))
  on conflict (stripe_subscription_id) do update
    set stripe_customer_id = excluded.stripe_customer_id,
        owner_id = excluded.owner_id,
        workspace_id = excluded.workspace_id,
        kind = excluded.kind,
        plan = excluded.plan,
        status = excluded.status,
        base_item_id = excluded.base_item_id,
        seat_item_id = excluded.seat_item_id,
        seat_quantity = excluded.seat_quantity,
        current_period_end = excluded.current_period_end,
        cancel_at_period_end = excluded.cancel_at_period_end,
        updated_at = now()
  returning id into sub_id;

  if v_kind = 'student_plus' and v_ws is not null then
    if v_status in ('active','trialing') then
      perform _billing_grant_plus(v_ws, 'student_self', v_owner, sub_id);
    else
      perform _billing_recompute_plan(v_ws);
    end if;
  elsif v_kind = 'counselor' then
    if v_status in ('canceled','unpaid','incomplete_expired') then
      -- Counselor coverage lapsed: drop every seat and recompute each workspace.
      for seat in
        select workspace_id from counselor_seats
        where counselor_id = v_owner and status = 'active'
      loop
        update counselor_seats set status = 'removed', removed_at = now()
          where counselor_id = v_owner and workspace_id = seat.workspace_id and status = 'active';
        perform _billing_recompute_plan(seat.workspace_id);
      end loop;
    end if;
  end if;
end;
$$;
revoke execute on function public.apply_stripe_subscription(jsonb) from anon, authenticated;

-- =====================================================================
-- Trigger: keep entitlements honest when a seat disappears (cascade).
-- Covers a counselor deleting their account (counselor_seats cascade from
-- profiles) and a student losing their counselor. Guarded against the
-- workspace itself being mid-delete inside _billing_recompute_plan.
-- =====================================================================
create or replace function public._billing_seat_deleted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform _billing_recompute_plan(old.workspace_id);
  return old;
end;
$$;

create trigger counselor_seats_after_delete
  after delete on public.counselor_seats
  for each row execute function public._billing_seat_deleted();
