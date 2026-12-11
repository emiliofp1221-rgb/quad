-- Share links: three promises that were not true as shipped.
--
--   1. "This link is for THIS essay."        A share row could be aimed at an
--                                            essay in somebody else's workspace.
--   2. "Removing a guest removes them."      The guest could put themselves back.
--   3. "New links expire after 180 days."    A link made in the app never did.
--
-- Found by the 2026-10-07 council (CRITIC.md claim 5, sharing/chair.md
-- problems 5 and 6) and by reading the full policy history for
-- `essay_shares` / `essay_share_members` while verifying those. Section 1 is
-- new: nobody had filed it. Every hole below is PROVEN FROM THE DDL, not run —
-- the database was paused when this was written. `scripts/smoke-hardening.mjs`
-- sections 13–15 assert each one in both directions and must be run before
-- this is trusted.
--
-- Additive only. No row is deleted or rewritten; no column or policy is removed
-- without being replaced by a narrower one.

--------------------------------------------------------------------------------
-- 1. A share row must belong to its essay's workspace
--------------------------------------------------------------------------------
-- `essay_shares` names its parent twice — `essay_id` and `workspace_id` — and
-- nothing ties the two together:
--
--   * `essay_shares_manage` (000007) is
--       FOR ALL USING (can_edit(workspace_id,'essays'))
--               WITH CHECK (can_edit(workspace_id,'essays'))
--     It authorises on the row's `workspace_id`. It never looks at the essay.
--   * `essay_id` is `references essays(id)`: existence only, and a foreign-key
--     check does not consult RLS, so it passes for an essay the writer cannot
--     see.
--   * `has_essay_share(p_essay, …)` — the grant half of `essay_access()`, the
--     single choke point for the whole essay family — matches on
--     `s.essay_id = p_essay` and never asks whose workspace the share is in.
--   * `claim_essay_share()` copies `s.essay_id` / `s.workspace_id` into the
--     membership row for whoever presents the token.
--
-- So anyone who owns a workspace (every student does; `create_workspace()` is
-- open to any signed-in account) and knows one essay uuid could:
--
--     insert into essay_shares (essay_id, workspace_id, created_by, access)
--       values (<someone else's essay>, <my own workspace>, me, 'edit');
--     select claim_essay_share(<the token just minted>);
--
-- and from then on `essay_access(<their essay>, 'edit')` is true: read and
-- write on the essay, every version, the Yjs document, the comments. The row
-- lives in the ATTACKER's workspace, so the student's Share dialog — which
-- lists by `can_edit(workspace_id,'essays')` — never shows the link or the
-- "guest". It cannot be seen and it cannot be revoked.
--
-- An essay uuid is not a secret to anyone who once had access: it is in the
-- address bar (`/app/essays/<id>`), in every notification link, and
-- `get_essay_share_info()` hands it to a share-link holder. So this is exactly
-- the way back in for a counselor the student removed, a guest the student
-- kicked, and anyone whose link was revoked or expired — at EDIT level,
-- invisibly. It is the "when a table names its parent twice, constrain the
-- pair" class (CLAUDE.md), on the one table whose rows are grants.
--
-- Fixed twice over, because the two halves protect different things:
--   (a) a composite FOREIGN KEY, so a mismatched row cannot be WRITTEN;
--   (b) the same condition inside the functions that READ the table, so a
--       mismatched row that already exists grants nothing from the moment this
--       runs — (a) is added NOT VALID and cannot retroactively cover old rows.

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'essays_id_workspace_key' and conrelid = 'public.essays'::regclass
  ) then
    -- `id` is already the primary key, so this is free uniqueness; it exists
    -- only so the pair can back a foreign key. `prevent_essay_rehome` (000003)
    -- pins `essays.workspace_id`, so the pair never changes under a share.
    alter table public.essays
      add constraint essays_id_workspace_key unique (id, workspace_id);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'essay_shares_essay_in_workspace'
       and conrelid = 'public.essay_shares'::regclass
  ) then
    -- NOT VALID: enforced for every insert and update from now on, without
    -- scanning what is already there. Whether existing rows conform could not
    -- be checked (database paused); it is validated just below if they do.
    alter table public.essay_shares
      add constraint essay_shares_essay_in_workspace
      foreign key (essay_id, workspace_id)
      references public.essays (id, workspace_id)
      on delete cascade
      not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'essay_share_members_essay_in_workspace'
       and conrelid = 'public.essay_share_members'::regclass
  ) then
    alter table public.essay_share_members
      add constraint essay_share_members_essay_in_workspace
      foreign key (essay_id, workspace_id)
      references public.essays (id, workspace_id)
      on delete cascade
      not valid;
  end if;
end $$;

-- Validate if — and only if — every existing row already conforms. A row that
-- does not is either an old inconsistency or a forged share; it is left in
-- place (never delete, and it is evidence), it is inert after the function
-- changes below, and it is reported so a person can look at it.
do $$
declare
  n int;
begin
  select count(*) into n
    from public.essay_shares s
   where not exists (
     select 1 from public.essays e
      where e.id = s.essay_id and e.workspace_id = s.workspace_id);
  if n = 0 then
    alter table public.essay_shares validate constraint essay_shares_essay_in_workspace;
  else
    raise warning
      'essay_shares: % row(s) name an essay outside their own workspace. Left in place and now inert; inspect them: select id, essay_id, workspace_id, created_by, created_at from essay_shares s where not exists (select 1 from essays e where e.id = s.essay_id and e.workspace_id = s.workspace_id);', n;
  end if;

  select count(*) into n
    from public.essay_share_members m
   where not exists (
     select 1 from public.essays e
      where e.id = m.essay_id and e.workspace_id = m.workspace_id);
  if n = 0 then
    alter table public.essay_share_members
      validate constraint essay_share_members_essay_in_workspace;
  else
    raise warning
      'essay_share_members: % row(s) name an essay outside their own workspace. Left in place and now inert.', n;
  end if;
end $$;

-- The pointers of a share were never pinned either: `essay_shares_manage` is
-- column-agnostic, so a link could be re-aimed at a different essay after it
-- was sent. The foreign key above stops it leaving the workspace; this stops
-- it moving at all. `created_by` is `on delete cascade`, so no FK action ever
-- arrives as an UPDATE and the strict `prevent_rehome()` is the right one.
drop trigger if exists essay_shares_no_rehome on public.essay_shares;
create trigger essay_shares_no_rehome
  before update on public.essay_shares
  for each row execute function prevent_rehome(
    'essay_id', 'workspace_id', 'created_by', 'token');

-- The choke point. Identical to 000059's definition plus the `essays` join —
-- a share only counts when it is in the essay's own workspace.
create or replace function public.has_essay_share(p_essay uuid, needed text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from essay_share_members m
    join essay_shares s on s.id = m.share_id
    join essays e on e.id = s.essay_id and e.workspace_id = s.workspace_id
    where m.user_id = auth.uid()
      and m.revoked_at is null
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

revoke execute on function public.has_essay_share(uuid, text) from public, anon;
grant execute on function public.has_essay_share(uuid, text) to authenticated;

-- Redeeming a token. Identical to 000059's definition plus one refusal: a
-- share whose essay is not in the share's own workspace is not a share.
create or replace function public.claim_essay_share(share_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s record;
  existing record;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into s from essay_shares where token = share_token for update;

  if s is null or s.revoked or (s.expires_at is not null and s.expires_at < now()) then
    raise exception 'share_invalid';
  end if;

  if not exists (
    select 1 from essays e where e.id = s.essay_id and e.workspace_id = s.workspace_id
  ) then
    raise exception 'share_invalid';
  end if;

  select * into existing from essay_share_members
   where share_id = s.id and user_id = auth.uid();

  -- Someone with edit on the essay took this person off the share. Holding the
  -- token is not a way back in.
  if existing.user_id is not null and existing.revoked_at is not null then
    raise exception 'share_access_removed' using errcode = '42501';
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

revoke execute on function public.claim_essay_share(text) from public, anon;
grant execute on function public.claim_essay_share(text) to authenticated;

-- The pre-auth preview. It joins `essays` for the title, so a forged row made
-- before this migration would still hand its maker the TITLE of an essay they
-- cannot read, without even claiming. Identical to 000007's definition except
-- that the essay must be in the share's workspace; a row that is not reads as
-- `not_found`, exactly like a token that does not exist.
--
-- This is one of the three pre-auth token previews that deliberately answer
-- `anon` (000037, asserted by smoke-grants). `create or replace` keeps the ACL;
-- it is restated so the intent is on the page.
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
  join essays e on e.id = sh.essay_id and e.workspace_id = sh.workspace_id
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

revoke execute on function public.get_essay_share_info(text) from public;
grant execute on function public.get_essay_share_info(text) to anon, authenticated;

--------------------------------------------------------------------------------
-- 2. A removed guest stays removed
--------------------------------------------------------------------------------
-- 000059 turned "remove guest" from a DELETE into `revoked_at = now()`, taught
-- `has_essay_share` and `claim_essay_share` to honour the stamp, and recorded
-- the fix as done. Two policies still let the guest undo it:
--
--   share_members_delete   (000007:119, never dropped by any later migration)
--       USING (can_edit(workspace_id,'essays') OR user_id = auth.uid())
--     The removed guest DELETES their own stamped row. `claim_essay_share`
--     then finds no existing row, so the `revoked_at` refusal never fires, and
--     `insert … on conflict do nothing` re-creates the membership from the
--     token they still hold. Back in — the exact loop 000059 set out to close,
--     one statement longer.
--
--   share_members_update   (000059:415)
--       USING / WITH CHECK (can_edit(workspace_id,'essays') OR user_id = auth.uid())
--     The removed guest sets `revoked_at = null` on their own row.
--     `share_members_no_rehome` pins share_id, user_id, essay_id and
--     workspace_id; it does not pin the stamp. No column grant narrows the
--     table either.
--
-- Both are the self-ownership disjunct with nothing under it — "being named on
-- a row is not a grant" (CLAUDE.md) — on the row that IS the grant. There is no
-- floor to add here, because the guest's only standing is the row itself: the
-- disjunct simply goes. Removing a guest, and undoing that, are the student's.
--
-- A guest has no "leave" control anywhere in the product (`src/` only reads
-- and stamps this table, through `lib/shares.ts`), so nothing legitimate is
-- lost. Account deletion is unaffected: `user_id` is `on delete cascade` and a
-- cascade does not consult RLS.
drop policy if exists "share_members_delete" on public.essay_share_members;
create policy "share_members_delete" on public.essay_share_members
  for delete using (can_edit(workspace_id, 'essays'));

drop policy if exists share_members_update on public.essay_share_members;
create policy share_members_update on public.essay_share_members
  for update using (can_edit(workspace_id, 'essays'))
  with check (can_edit(workspace_id, 'essays'));

-- RLS gates rows; only a GRANT gates columns. The one column any client writes
-- is the stamp, and rows are created by `claim_essay_share()` alone (a definer
-- function, unaffected by this). So: no client INSERT, and UPDATE of
-- `revoked_at` only — `joined_at` stops being rewritable by anyone.
revoke insert, update on public.essay_share_members from anon, authenticated;
grant update (revoked_at) on public.essay_share_members to authenticated;

-- The removed guest also kept two things 000059 gated on "holds a share in
-- this workspace": the right to write into members' notification bells
-- (`notifications_insert`) and to read their own old notifications, which
-- quote the student's and reviewers' words (`notifications_select`). Both ask
-- `has_workspace_share()`, and that function (000022) never learned about the
-- stamp. Identical to 000022's definition plus `m.revoked_at is null`.
create or replace function public.has_workspace_share(ws uuid, min_access text)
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
      and m.revoked_at is null
      and m.workspace_id = ws
      and not coalesce(s.revoked, false)
      and (s.expires_at is null or s.expires_at > now())
      and (
        min_access = 'view'
        or (min_access = 'comment' and s.access in ('comment', 'edit'))
        or (min_access = 'edit' and s.access = 'edit')
      )
  );
$$;

revoke execute on function public.has_workspace_share(uuid, text) from public, anon;
grant execute on function public.has_workspace_share(uuid, text) to authenticated;

--------------------------------------------------------------------------------
-- 3. A link that says 180 days expires in 180 days
--------------------------------------------------------------------------------
-- 000059 set `expires_at default (now() + interval '180 days')`. The only code
-- that creates a link, `createEssayShare()` in src/lib/shares.ts, sent
-- `expires_at: opts.expiresAt ?? null` — an explicit NULL, which overrides a
-- column default. Every link made in the app was permanent. The client now
-- omits the key (see `shareInsertPayload`).
--
-- That fixes new page loads. It does not fix a tab that was already open when
-- the fix deployed, which keeps sending the old payload until it is reloaded —
-- and merging IS the deploy. So the database stops accepting "no date" from a
-- signed-in caller. There is no "never expires" in the product; a caller who
-- wants a different date still sets one.
--
-- Scoped to `auth.uid() is not null`: the service role (seed-demo's permanent
-- demo share link, the smoke fixtures) writes with no actor and keeps whatever
-- it sends, the same carve-out `prevent_guest_desk_writes` uses.
--
-- EXISTING LINKS ARE UNTOUCHED. Every link minted through the app before this
-- is permanent and stays permanent; whether to give those an end date is a
-- decision about real people's links and is Emilio's, not a migration's.
create or replace function public.essay_shares_default_expiry()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.expires_at is null and auth.uid() is not null then
    new.expires_at := now() + interval '180 days';
  end if;
  return new;
end;
$$;

revoke execute on function public.essay_shares_default_expiry() from public, anon, authenticated;

drop trigger if exists essay_shares_default_expiry on public.essay_shares;
create trigger essay_shares_default_expiry
  before insert on public.essay_shares
  for each row execute function public.essay_shares_default_expiry();
