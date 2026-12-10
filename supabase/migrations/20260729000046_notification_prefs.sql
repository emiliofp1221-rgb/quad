-- Notification preferences — a recipient can mute a whole category of
-- notification, and the mute is enforced in the DATABASE.
--
-- Why a trigger and not a client check: a notification is written by the ACTOR's
-- client, not the recipient's (`notifications_insert` is
-- `actor_id = auth.uid() ... private.user_is_member(workspace_id, user_id)`).
-- The actor therefore cannot read the recipient's preference row at all — and
-- must not be able to, or one member's settings become another member's oracle.
-- So the choke point is a BEFORE INSERT trigger on `notifications` that drops a
-- row the recipient has muted. Every producer obeys it without being touched:
-- the 12 `notifyUsers()` call sites, the guest share surface's own auth client,
-- and the three SQL-side `insert into notifications` in `accept_invite`,
-- `accept_invite_code` and `accept_counselor_invite`.
--
-- Mutes are per USER, not per workspace: "don't ping me about chat" is a
-- statement about the person, and a per-workspace matrix is a settings page
-- nobody finishes filling in. Additive only — nothing is dropped.

create table if not exists public.notification_prefs (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  -- Kind keys as emitted by producers: comment, suggestion, review,
  -- review_request, assigned, decision, chat, joined. Deliberately NOT a check
  -- constraint — the catalog lives in src/lib/notification-prefs.ts, and a new
  -- kind should not need a migration to become mutable. An unknown key in here
  -- simply never matches.
  muted_kinds text[] not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.notification_prefs enable row level security;

-- Own row only, in every direction. `with check (user_id = auth.uid())` on both
-- INSERT and UPDATE is also what makes a relocation guard unnecessary here:
-- there is no workspace_id and no parent pointer, and the row's only key is the
-- one the policy pins.
create policy "notification_prefs_select" on public.notification_prefs for select
  using (user_id = auth.uid());

create policy "notification_prefs_insert" on public.notification_prefs for insert
  with check (user_id = auth.uid());

create policy "notification_prefs_update" on public.notification_prefs for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "notification_prefs_delete" on public.notification_prefs for delete
  using (user_id = auth.uid());

drop trigger if exists notification_prefs_updated_at on public.notification_prefs;

create trigger notification_prefs_updated_at
  before update on public.notification_prefs
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- The enforcement point.
--
-- SECURITY DEFINER because the preference row belongs to the RECIPIENT while
-- the INSERT runs as the actor, who has no read access to it (see above). The
-- function reads nothing else, takes no arguments, and cannot be called
-- directly — trigger functions need no EXECUTE grant at fire time (permission
-- is checked once, at CREATE TRIGGER), which is why the existing guards
-- `prevent_guest_desk_writes` / `prevent_essay_rehome` still fire after 000037
-- revoked EXECUTE on every function in the schema from PUBLIC.
--
-- Returning NULL skips just this row. A batch insert (notifyUsers() sends one
-- row per target) keeps the rows nobody muted, and the action that triggered
-- the notification still succeeds — no producer counts the rows back.
-- ---------------------------------------------------------------------------
create or replace function public.drop_muted_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if exists (
    select 1 from public.notification_prefs p
    where p.user_id = new.user_id
      and new.kind = any (p.muted_kinds)
  ) then
    return null;
  end if;
  return new;
end;
$fn$;

drop trigger if exists notifications_respect_mutes on public.notifications;

create trigger notifications_respect_mutes
  before insert on public.notifications
  for each row
  execute function public.drop_muted_notification();

-- Nothing is executable by default any more (000037). Nobody calls this by
-- name, so hand it to nobody — and say so explicitly rather than relying on
-- the default, because a `revoke` statement is not evidence, the ACL is.
revoke execute on function public.drop_muted_notification() from public, anon, authenticated;
