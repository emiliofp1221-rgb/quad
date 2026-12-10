-- ============================================================
-- Chat: team group chat + 1-on-1 direct messages, per workspace.
--
-- Chat is a COMMUNICATION layer, not a data module. It is gated by workspace
-- membership, NOT by the perm_level() module system — a read-only Observer can
-- still talk to the counselor. That is deliberate: none of the module
-- permissions (schools/essays/finance/…) apply here.
--
-- Two shapes of conversation live in one table, distinguished by `kind`:
--   * 'group'  — exactly one per workspace. Its members are DERIVED (everyone
--                in workspace_members), so a new invitee is in the team chat the
--                moment they join, with nothing to backfill.
--   * 'direct' — one per unordered pair of members. Its members are EXPLICIT
--                (two conversation_participants rows), so it survives even after
--                one participant leaves the workspace.
--
-- SECURITY. chat_can_access() is the single access choke point (mirrors the
-- essay_access() pattern). It is SECURITY DEFINER so the cross-table membership
-- lookups inside RLS policies do not run under the caller's row visibility —
-- the 000008 trap. Conversations and participants are created ONLY through the
-- open_*_conversation RPCs (also SECURITY DEFINER); clients get no INSERT policy
-- on them, which both closes the direct-DM chicken-and-egg (the participant rows
-- must exist before the row is self-selectable) and keeps pair/uniqueness logic
-- server-side.
-- ============================================================

-- ---------- conversations ----------
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('group', 'direct')),
  -- 'uidA:uidB' with the two ids sorted, for direct only; null for group.
  dm_key text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint conversations_shape check (
    (kind = 'group' and dm_key is null) or
    (kind = 'direct' and dm_key is not null)
  )
);

-- One team chat per workspace; one direct thread per pair.
create unique index conversations_group_uq
  on public.conversations (workspace_id) where kind = 'group';
create unique index conversations_dm_uq
  on public.conversations (workspace_id, dm_key) where kind = 'direct';
create index conversations_ws_idx on public.conversations (workspace_id);

-- ---------- direct-conversation participants ----------
-- Populated for 'direct' only (the two people). Group membership is derived
-- from workspace_members and never stored here.
create table public.conversation_participants (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create index conversation_participants_user_idx
  on public.conversation_participants (user_id);

-- ---------- messages ----------
-- author_id is nullable / on delete set null, same contract as comments: a
-- collaborator who deletes their account leaves their messages behind
-- unattributed rather than tearing a hole in the thread.
create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  author_id uuid references public.profiles (id) on delete set null,
  body text not null,
  created_at timestamptz not null default now()
);

create index chat_messages_conv_idx on public.chat_messages (conversation_id, created_at);
create index chat_messages_ws_idx on public.chat_messages (workspace_id, created_at desc);

-- ---------- per-user read markers (unread badges) ----------
create table public.chat_reads (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

-- ---------- access choke point ----------
create or replace function public.chat_can_access(conv uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from conversations c
    where c.id = conv
      and (
        (c.kind = 'group' and exists (
          select 1 from workspace_members m
          where m.workspace_id = c.workspace_id and m.user_id = auth.uid()
        ))
        or
        (c.kind = 'direct' and exists (
          select 1 from conversation_participants p
          where p.conversation_id = c.id and p.user_id = auth.uid()
        ))
      )
  );
$$;

-- ---------- RLS ----------
alter table public.conversations enable row level security;
-- Creation is RPC-only (SECURITY DEFINER bypasses RLS); no INSERT policy on
-- purpose, so clients cannot forge conversations or skip the pair/uniqueness
-- checks. Same reasoning as workspace creation going through create_workspace().
create policy "conversations_select" on public.conversations for select
  using (chat_can_access(id));

alter table public.conversation_participants enable row level security;
create policy "cp_select" on public.conversation_participants for select
  using (chat_can_access(conversation_id));

alter table public.chat_messages enable row level security;
create policy "chat_messages_select" on public.chat_messages for select
  using (chat_can_access(conversation_id));
create policy "chat_messages_insert" on public.chat_messages for insert
  with check (author_id = auth.uid() and chat_can_access(conversation_id));
create policy "chat_messages_update" on public.chat_messages for update
  using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "chat_messages_delete" on public.chat_messages for delete
  using (author_id = auth.uid());

alter table public.chat_reads enable row level security;
create policy "chat_reads_select" on public.chat_reads for select
  using (user_id = auth.uid());
create policy "chat_reads_insert" on public.chat_reads for insert
  with check (user_id = auth.uid() and chat_can_access(conversation_id));
create policy "chat_reads_update" on public.chat_reads for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------- creation RPCs ----------
-- Get-or-create the workspace's single team chat.
create or replace function public.open_group_conversation(ws uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  conv uuid;
begin
  if me is null then raise exception 'not_authenticated'; end if;
  if not exists (
    select 1 from workspace_members where workspace_id = ws and user_id = me
  ) then
    raise exception 'not_a_member';
  end if;

  select id into conv from conversations where workspace_id = ws and kind = 'group';
  if conv is null then
    insert into conversations (workspace_id, kind, created_by)
    values (ws, 'group', me)
    on conflict do nothing
    returning id into conv;
    -- Lost the race to a concurrent creator — read theirs.
    if conv is null then
      select id into conv from conversations where workspace_id = ws and kind = 'group';
    end if;
  end if;
  return conv;
end;
$$;

-- Get-or-create the direct thread between the caller and `other`.
create or replace function public.open_direct_conversation(ws uuid, other uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  key text;
  conv uuid;
begin
  if me is null then raise exception 'not_authenticated'; end if;
  if other = me then raise exception 'cannot_dm_self'; end if;
  if not exists (
    select 1 from workspace_members where workspace_id = ws and user_id = me
  ) then
    raise exception 'not_a_member';
  end if;
  if not exists (
    select 1 from workspace_members where workspace_id = ws and user_id = other
  ) then
    raise exception 'other_not_a_member';
  end if;

  key := case when me < other
    then me::text || ':' || other::text
    else other::text || ':' || me::text end;

  select id into conv from conversations
    where workspace_id = ws and kind = 'direct' and dm_key = key;
  if conv is null then
    insert into conversations (workspace_id, kind, dm_key, created_by)
    values (ws, 'direct', key, me)
    on conflict (workspace_id, dm_key) where kind = 'direct' do nothing
    returning id into conv;
    if conv is null then
      select id into conv from conversations
        where workspace_id = ws and kind = 'direct' and dm_key = key;
    else
      insert into conversation_participants (conversation_id, workspace_id, user_id)
      values (conv, ws, me), (conv, ws, other)
      on conflict do nothing;
    end if;
  end if;
  return conv;
end;
$$;

-- Total unread messages across every conversation the caller can reach in a
-- workspace — for the nav badge. SECURITY DEFINER, so the membership + read
-- markers are joined explicitly rather than trusted to RLS.
create or replace function public.chat_unread_total(ws uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  with accessible as (
    select c.id from conversations c
    where c.workspace_id = ws
      and (
        (c.kind = 'group' and exists (
          select 1 from workspace_members m
          where m.workspace_id = ws and m.user_id = auth.uid()
        ))
        or
        (c.kind = 'direct' and exists (
          select 1 from conversation_participants p
          where p.conversation_id = c.id and p.user_id = auth.uid()
        ))
      )
  )
  select coalesce(count(*), 0)::int
  from chat_messages msg
  join accessible a on a.id = msg.conversation_id
  left join chat_reads r
    on r.conversation_id = msg.conversation_id and r.user_id = auth.uid()
  where msg.author_id is distinct from auth.uid()
    and msg.created_at > coalesce(r.last_read_at, 'epoch'::timestamptz);
$$;

grant execute on function public.chat_can_access(uuid) to authenticated;
grant execute on function public.open_group_conversation(uuid) to authenticated;
grant execute on function public.open_direct_conversation(uuid, uuid) to authenticated;
grant execute on function public.chat_unread_total(uuid) to authenticated;

-- ---------- realtime ----------
-- The schema-wide channel in workspace-context keys on workspace_id, which all
-- three carry, so a new message / new DM refetches the active workspace's chat
-- automatically. chat_reads is intentionally left off — read markers are
-- per-device and self-authored; publishing them would only echo back noise.
alter publication supabase_realtime add table
  public.conversations,
  public.conversation_participants,
  public.chat_messages;
