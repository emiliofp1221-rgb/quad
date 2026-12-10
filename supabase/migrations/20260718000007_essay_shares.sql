-- Share-just-this-essay (Phase 5 of the collab rebuild) — the guest model.
--
-- A share is a multi-use token link scoped to ONE essay with an access level
-- (view / comment / edit). Redeeming it records an essay_share_members row
-- for auth.uid(); guests are NEVER workspace members, so every is_member /
-- perm_level path stays false for them. All essay-family access flows through
-- essay_access(), which now ORs in the share grant — the doc tables,
-- essay_reads, and the Phase-2 realtime policies inherit share support
-- automatically. Revoking a share (revoked=true) kills every table read
-- instantly; the realtime channel dies on its next join.
--
-- Guests can never see: workspaces, workspace_members, list_schools, tasks,
-- requirements, events, activity, documents, invites, or essay_shares itself
-- (token secrecy — guests interact only via the two RPCs below).
--
-- Down-script (rollback; instant kill switch is: update essay_shares set revoked = true):
--   drop function if exists public.claim_essay_share(text);
--   drop function if exists public.get_essay_share_info(text);
--   restore "profiles_select" / "notifications_insert" / comments_* /
--     essay_reviews_* / essay_versions_* / essays_select / essays_update
--     from 20260718000001_init.sql;
--   restore essay_access from 20260718000003_essay_docs.sql;
--   drop function if exists public.essay_share_profile_link(uuid);
--   drop function if exists public.has_essay_share(uuid, text);
--   alter publication supabase_realtime drop table public.essay_share_members, public.essay_shares;
--   drop table if exists public.essay_share_members;
--   drop table if exists public.essay_shares;

-- ---------- tables ----------
create table public.essay_shares (
  id uuid primary key default gen_random_uuid(),
  essay_id uuid not null references public.essays (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  token text not null unique default encode(gen_random_bytes(16), 'hex'),
  access text not null default 'comment' check (access in ('view', 'comment', 'edit')),
  label text,
  created_by uuid not null references public.profiles (id) on delete cascade,
  revoked boolean not null default false,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index essay_shares_essay_idx on public.essay_shares (essay_id);

create table public.essay_share_members (
  share_id uuid not null references public.essay_shares (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  essay_id uuid not null references public.essays (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (share_id, user_id)
);

create index essay_share_members_user_idx on public.essay_share_members (user_id);
create index essay_share_members_essay_idx on public.essay_share_members (essay_id);

-- ---------- grant helpers ----------
create or replace function public.has_essay_share(p_essay uuid, needed text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from essay_share_members m
    join essay_shares s on s.id = m.share_id
    where m.user_id = auth.uid()
      and s.essay_id = p_essay
      and not s.revoked
      and (s.expires_at is null or s.expires_at > now())
      and case needed
        when 'view' then true
        when 'comment' then s.access in ('comment', 'edit')
        when 'edit' then s.access = 'edit'
        else false
      end
  );
$$;

-- essay_access v2: workspace permission OR share grant. Everything already
-- written against essay_access (docs, updates, reads, realtime policies)
-- picks up shares with no further change.
create or replace function public.essay_access(p_essay uuid, needed text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  ws uuid;
  lvl text;
begin
  select workspace_id into ws from essays where id = p_essay;
  if ws is null then
    return false;
  end if;
  lvl := perm_level(ws, 'essays');
  if (needed = 'view' and lvl in ('view', 'comment', 'edit'))
    or (needed = 'comment' and lvl in ('comment', 'edit'))
    or (needed = 'edit' and lvl = 'edit') then
    return true;
  end if;
  return has_essay_share(p_essay, needed);
end;
$$;

-- ---------- share management policies ----------
alter table public.essay_shares enable row level security;
create policy "essay_shares_manage" on public.essay_shares for all
  using (can_edit(workspace_id, 'essays'))
  with check (can_edit(workspace_id, 'essays'));

alter table public.essay_share_members enable row level security;
create policy "share_members_select" on public.essay_share_members for select
  using (can_edit(workspace_id, 'essays') or user_id = auth.uid());
create policy "share_members_delete" on public.essay_share_members for delete
  using (can_edit(workspace_id, 'essays') or user_id = auth.uid());
-- Inserts only via claim_essay_share().

-- ---------- essay-family policies gain the share path ----------
drop policy "essays_select" on public.essays;
create policy "essays_select" on public.essays for select
  using (can_view(workspace_id, 'essays') or has_essay_share(id, 'view'));
drop policy "essays_update" on public.essays;
create policy "essays_update" on public.essays for update
  using (can_edit(workspace_id, 'essays') or has_essay_share(id, 'edit'))
  with check (can_edit(workspace_id, 'essays') or has_essay_share(id, 'edit'));
-- essays_insert / essays_delete stay workspace-only.

drop policy "essay_versions_select" on public.essay_versions;
create policy "essay_versions_select" on public.essay_versions for select
  using (essay_access(essay_id, 'view'));
drop policy "essay_versions_insert" on public.essay_versions;
create policy "essay_versions_insert" on public.essay_versions for insert
  with check (essay_access(essay_id, 'edit'));
-- essay_versions_delete stays workspace-only.

drop policy "essay_reviews_select" on public.essay_reviews;
create policy "essay_reviews_select" on public.essay_reviews for select
  using (essay_access(essay_id, 'view'));
drop policy "essay_reviews_insert" on public.essay_reviews;
create policy "essay_reviews_insert" on public.essay_reviews for insert
  with check (essay_access(essay_id, 'comment') and user_id = auth.uid());
-- essay_reviews_delete (own row) unchanged.

drop policy "comments_select" on public.comments;
create policy "comments_select" on public.comments for select
  using (
    (
      can_view(workspace_id, comment_module(entity_type))
      or (entity_type = 'essay' and has_essay_share(entity_id, 'view'))
    )
    and (visibility = 'shared' or author_id = auth.uid())
  );
drop policy "comments_insert" on public.comments;
create policy "comments_insert" on public.comments for insert
  with check (
    author_id = auth.uid()
    and (
      can_comment(workspace_id, comment_module(entity_type))
      or (entity_type = 'essay' and has_essay_share(entity_id, 'comment'))
    )
  );
drop policy "comments_update" on public.comments;
create policy "comments_update" on public.comments for update
  using (
    author_id = auth.uid()
    or can_edit(workspace_id, comment_module(entity_type))
    or (entity_type = 'essay' and has_essay_share(entity_id, 'edit'))
  )
  with check (
    author_id = auth.uid()
    or can_edit(workspace_id, comment_module(entity_type))
    or (entity_type = 'essay' and has_essay_share(entity_id, 'edit'))
  );
drop policy "comments_delete" on public.comments;
create policy "comments_delete" on public.comments for delete
  using (
    author_id = auth.uid()
    or can_edit(workspace_id, comment_module(entity_type))
    or (entity_type = 'essay' and has_essay_share(entity_id, 'edit'))
  );

-- ---------- profiles visibility bridge ----------
-- Guests see the shared workspace's members and their co-guests; members see
-- guests on their workspace's essays. Nothing else widens.
create or replace function public.essay_share_profile_link(p_target uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from essay_share_members me
    where me.user_id = auth.uid()
      and (
        exists (
          select 1 from workspace_members wm
          where wm.workspace_id = me.workspace_id and wm.user_id = p_target
        )
        or exists (
          select 1 from essay_share_members co
          where co.essay_id = me.essay_id and co.user_id = p_target
        )
      )
  )
  or exists (
    select 1 from workspace_members wm
    join essay_share_members g on g.workspace_id = wm.workspace_id
    where wm.user_id = auth.uid() and g.user_id = p_target
  );
$$;

drop policy "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles for select using (
  id = auth.uid()
  or exists (
    select 1 from public.workspace_members a
    join public.workspace_members b on a.workspace_id = b.workspace_id
    where a.user_id = auth.uid() and b.user_id = profiles.id
  )
  or essay_share_profile_link(id)
);

-- ---------- notifications: guests may notify members of that workspace ----------
drop policy "notifications_insert" on public.notifications;
create policy "notifications_insert" on public.notifications for insert
  with check (
    actor_id = auth.uid()
    and workspace_id is not null
    and (
      is_member(workspace_id)
      or exists (
        select 1 from public.essay_share_members m
        where m.user_id = auth.uid() and m.workspace_id = notifications.workspace_id
      )
    )
    and exists (
      select 1 from public.workspace_members m
      where m.workspace_id = notifications.workspace_id and m.user_id = notifications.user_id
    )
  );

-- ---------- RPCs ----------
-- Safe pre-auth preview for the guest landing page.
create or replace function public.get_essay_share_info(share_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  s record;
begin
  select sh.*, e.title as essay_title, w.owner_id as owner_id,
         split_part(p.name, ' ', 1) as student_first
  into s
  from essay_shares sh
  join essays e on e.id = sh.essay_id
  join workspaces w on w.id = sh.workspace_id
  join profiles p on p.id = w.owner_id
  where sh.token = share_token;

  if s is null then
    return jsonb_build_object('valid', false, 'reason', 'not_found');
  end if;
  if s.revoked then
    return jsonb_build_object('valid', false, 'reason', 'revoked');
  end if;
  if s.expires_at is not null and s.expires_at < now() then
    return jsonb_build_object('valid', false, 'reason', 'expired');
  end if;

  return jsonb_build_object(
    'valid', true,
    'essay_id', s.essay_id,
    'workspace_id', s.workspace_id,
    'owner_id', s.owner_id,
    'essay_title', s.essay_title,
    'student_first', s.student_first,
    'access', s.access,
    'already_joined', auth.uid() is not null and exists (
      select 1 from essay_share_members m where m.share_id = s.id and m.user_id = auth.uid()
    )
  );
end;
$$;

-- Redeem: multi-use by design; each guest gets their own membership row.
create or replace function public.claim_essay_share(share_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s record;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into s from essay_shares where token = share_token for update;

  if s is null or s.revoked or (s.expires_at is not null and s.expires_at < now()) then
    raise exception 'share_invalid';
  end if;

  insert into essay_share_members (share_id, user_id, essay_id, workspace_id)
  values (s.id, auth.uid(), s.essay_id, s.workspace_id)
  on conflict do nothing;

  return jsonb_build_object(
    'essay_id', s.essay_id,
    'workspace_id', s.workspace_id,
    'access', s.access
  );
end;
$$;

alter publication supabase_realtime add table public.essay_shares, public.essay_share_members;
