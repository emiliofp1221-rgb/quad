-- Security hardening pass 5 (2026-08-01).
--
-- Sweep run before handing Quad to other people. Thirteen finders across every
-- dimension, each finding then run as a real exploit against throwaway tenants
-- on this database rather than argued from the DDL. What follows is only what
-- survived that step.
--
-- The through-line of this pass is one sentence: **a write policy names rows,
-- so every column of an admitted row is in scope, and every helper that reads a
-- column the policy did not name is a second authorization system nobody
-- audited.** Four of the six worst findings below are that shape.
--
--  1. CRIT — `workspaces.owner_id` was client-writable and `caseload_summary()`
--     joins `profiles` on it. Any signed-in account rewrote its own workspace's
--     owner_id to a stranger's uuid, kept control (`is_owner()` reads
--     `workspace_members`, not that column), and read back that stranger's
--     **name and email**. Uuids are free: `get_essay_share_info()` hands
--     `owner_id` to `anon` pre-auth. Verified end to end.
--  2. HIGH — `save_doc_snapshot()` is keyed by ESSAY while `essay_docs` is keyed
--     by DRAFT, so one call from an edit-share **guest** overwrote every
--     version's Yjs state and deleted every version's update tail. Verified: 2/2
--     versions destroyed, 0 tail rows left.
--  3. HIGH — `essay_drafts_update` carried `NOT frozen` in `using` only, so the
--     same guest could `PATCH {"frozen":true}`. Nothing in the schema or in
--     `src/` ever sets `frozen = false`, so the owner was locked out of their
--     own version permanently. Verified.
--  4. HIGH — `counselor_invites_all_self` is `FOR ALL`, so the 25-invite cap and
--     the counselor gate added *yesterday* (000050/000057) were bypassable by
--     posting straight to the table. Verified: a read-only Observer minted 41
--     invites with `max_uses = 9999` after the RPC refused them.
--  5. MED — a read-only `viewer` could write. `tasks_update`,
--     `requirements_update` and `err_update` admit a self-ownership disjunct
--     with no permission floor, and the assignee pickers offer viewers. Verified
--     on all three.
--  6. MED — "Remove guest" deleted the membership row while `claim_essay_share`
--     re-created it from the token the guest still holds. Verified: kicked, then
--     back on the next page load.
--
-- Everything here is additive or tightening. No column is dropped, no row is
-- deleted; the retired RPCs keep their signatures and raise instead.

--------------------------------------------------------------------------------
-- 1. workspaces.owner_id — the uuid -> name+email oracle
--------------------------------------------------------------------------------
-- RLS gates rows, not columns (000056's lesson, applied to a second table).
-- `workspaces_update` is `is_owner(id)` both ways and column-agnostic, and
-- anon/authenticated hold table-wide UPDATE by Supabase default. The client
-- writes exactly three columns (SettingsPage), so grant exactly three.
revoke update on public.workspaces from anon, authenticated;
grant update (name, grad_year, home_state) on public.workspaces to authenticated;

-- Belt and braces, so a future widened grant cannot silently re-open it.
drop trigger if exists workspaces_no_rehome on public.workspaces;
create trigger workspaces_no_rehome
  before update on public.workspaces
  for each row execute function prevent_rehome('id', 'owner_id');

--------------------------------------------------------------------------------
-- 2. The essay-keyed doc RPCs — retired, not left loaded
--------------------------------------------------------------------------------
-- Dead since v0.19.0 moved Yjs docs from one-per-essay to one-per-version, and
-- kept "for transition". They have zero callers in `src/` and they are the only
-- writers in the schema that address `essay_docs`/`essay_doc_updates` by
-- `essay_id`, which is precisely why they cross every version at once. Kept as
-- signatures per the never-delete rule; they now refuse.
create or replace function public.save_doc_snapshot(p_essay_id uuid, p_state text, p_upto bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  -- Retired 000059. Was: update essay_docs ... where essay_id = p_essay_id,
  -- which matched EVERY version of the essay, and deleted every version's tail.
  -- Use save_version_snapshot(p_draft_id, ...) instead.
  raise exception 'retired_use_save_version_snapshot' using errcode = '42501';
end;
$$;

create or replace function public.init_essay_doc(p_essay_id uuid, p_state text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  raise exception 'retired_use_init_version_doc' using errcode = '42501';
end;
$$;

-- start_next_draft is the pre-v0.19 "freeze this draft and open the next one"
-- RPC. Zero callers. It is gated at `essay_access(...,'edit')` with no
-- `is_member`, unlike its hardened sibling `delete_essay_version` — so it was a
-- share-link guest's one-call route to an irreversible freeze.
create or replace function public.start_next_draft(p_essay_id uuid, p_content text, p_content_rich jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  raise exception 'retired_use_create_essay_version' using errcode = '42501';
end;
$$;

revoke execute on function public.save_doc_snapshot(uuid, text, bigint) from public, anon;
revoke execute on function public.init_essay_doc(uuid, text) from public, anon;
revoke execute on function public.start_next_draft(uuid, text, jsonb) from public, anon;
grant execute on function public.save_doc_snapshot(uuid, text, bigint) to authenticated;
grant execute on function public.init_essay_doc(uuid, text) to authenticated;
grant execute on function public.start_next_draft(uuid, text, jsonb) to authenticated;

--------------------------------------------------------------------------------
-- 3. essay_drafts — the guest freeze, and the rest of the row
--------------------------------------------------------------------------------
-- `using` sees the OLD row and `with check` the NEW one. `NOT frozen` was only
-- in `using`, so an update could set it. Nothing legitimately freezes a version
-- any more (start_next_draft was the only writer and is now retired), so the
-- honest gate is "an update may never leave the row frozen".
drop policy if exists essay_drafts_update on public.essay_drafts;
create policy essay_drafts_update on public.essay_drafts
  for update using (essay_access(essay_id, 'edit') and not frozen)
  with check (essay_access(essay_id, 'edit') and not frozen);

-- `essays` needed four guard migrations (000035/36, 000037/38, 000053, 000054)
-- to work out which of its columns a share-link guest may write. `essay_drafts`
-- is reachable by the same guest through the same gate and never got one. This
-- enumerates the row instead of the incident: content / content_rich / status
-- are the deliberate carve-outs, because those are what the guest's autosave
-- writes and what the share exists for.
create or replace function public.prevent_guest_draft_writes()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- auth.uid() is null for the service role and for create_initial_essay_draft();
  -- gating those on is_member() is exactly what 000037 broke and 000038 fixed.
  if auth.uid() is not null
     and (new.frozen       is distinct from old.frozen
          or new.frozen_at is distinct from old.frozen_at
          or new.draft_number is distinct from old.draft_number
          or new.name      is distinct from old.name)
     and not public.is_member(new.workspace_id) then
    raise exception 'draft_structure_is_members_only' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists essay_drafts_members_only on public.essay_drafts;
create trigger essay_drafts_members_only
  before update on public.essay_drafts
  for each row execute function prevent_guest_draft_writes();

revoke execute on function public.prevent_guest_draft_writes() from public, anon, authenticated;

-- A frozen version is read-only, and that has to include its Yjs tail — the
-- `not frozen` guard lived only on essay_drafts, so the archived version's
-- document was still writable by anyone with edit on the essay.
--
-- Via a definer helper, not an inline sub-query: a raw `select ... from` inside
-- a policy runs under the CALLER's row visibility (the 000008 trap), and here it
-- would fail OPEN — a caller who cannot see the draft row reads `not exists` as
-- true and the write is admitted.
create or replace function public.draft_is_frozen(p_draft_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select frozen from essay_drafts where id = p_draft_id), false);
$$;

revoke execute on function public.draft_is_frozen(uuid) from public, anon;
grant execute on function public.draft_is_frozen(uuid) to authenticated;

drop policy if exists essay_doc_updates_insert on public.essay_doc_updates;
create policy essay_doc_updates_insert on public.essay_doc_updates
  for insert with check (
    essay_access(essay_id, 'edit')
    and author_id = auth.uid()
    and not draft_is_frozen(draft_id)
  );

--------------------------------------------------------------------------------
-- 4. counselor_invites — the cap that did not bind
--------------------------------------------------------------------------------
-- One `FOR ALL` policy keyed on `counselor_id = auth.uid()` meant the RPC was
-- advisory. Every write in `src/` already goes through create_counselor_invite /
-- revoke_counselor_invite (both SECURITY DEFINER); only the list is a direct
-- read. So the policy becomes SELECT-only and the RPCs become the only door —
-- which is what 000050's role gate and 000057's cap were always assuming.
drop policy if exists counselor_invites_all_self on public.counselor_invites;
create policy counselor_invites_select_self on public.counselor_invites
  for select using (counselor_id = auth.uid());

revoke insert, update, delete on public.counselor_invites from anon, authenticated;

--------------------------------------------------------------------------------
-- 5. remove_counselor_seat — a definer that forwarded raw caller input
--------------------------------------------------------------------------------
-- The UPDATE was correctly scoped to auth.uid(). The two calls after it were
-- not: `ws_id` went straight into `_billing_recompute_plan` (which rewrites and
-- can delete another tenant's `workspace_entitlements`) and `_billing_enqueue`
-- (which writes `billing_actions`, a table with RLS on and zero policies that
-- smoke-billing asserts no client can reach). Verified: a stranger to the
-- workspace queued a row. Now nothing happens unless a seat was actually theirs.
create or replace function public.remove_counselor_seat(ws_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  removed int;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  update counselor_seats
    set status = 'removed', removed_at = now()
    where counselor_id = auth.uid() and workspace_id = ws_id and status = 'active';
  get diagnostics removed = row_count;
  -- No seat of the caller's was removed => the caller has no business naming
  -- this workspace at all, and the two definer calls below must not run on it.
  if removed = 0 then
    return;
  end if;
  perform _billing_recompute_plan(ws_id);
  perform _billing_enqueue('sync_counselor_seats', auth.uid(), null, null, '{}'::jsonb);
end;
$$;

revoke execute on function public.remove_counselor_seat(uuid) from public, anon;
grant execute on function public.remove_counselor_seat(uuid) to authenticated;

--------------------------------------------------------------------------------
-- 6. The read-only Observer could write
--------------------------------------------------------------------------------
-- `viewer` is defined in CLAUDE.md as "the only role that cannot write anything
-- anywhere, and that is its whole definition". Three policies broke it, all the
-- same way: a self-ownership disjunct (`assigned_to = auth.uid()`,
-- `requested_of = auth.uid()`) with no permission floor under it. Assigning a
-- to-do to someone does not grant them write on the planning module.
--
-- The floor is `can_comment`, which is what the matching INSERT policy already
-- requires — so this makes update consistent with insert rather than inventing
-- a new rule. viewer is `view` on every module, so it is the only role this
-- removes. `teacher` is `view` on planning too and loses task/requirement
-- writes it should never have had; it keeps `comment` on essays.
drop policy if exists tasks_update on public.tasks;
create policy tasks_update on public.tasks
  for update using (
    can_edit(workspace_id, 'planning')
    or ((assigned_to = auth.uid() or created_by = auth.uid())
        and can_comment(workspace_id, 'planning'))
  ) with check (
    can_edit(workspace_id, 'planning')
    or ((assigned_to = auth.uid() or created_by = auth.uid())
        and can_comment(workspace_id, 'planning'))
  );

drop policy if exists tasks_delete on public.tasks;
create policy tasks_delete on public.tasks
  for delete using (
    can_edit(workspace_id, 'planning')
    or (created_by = auth.uid() and can_comment(workspace_id, 'planning'))
  );

drop policy if exists requirements_update on public.requirements;
create policy requirements_update on public.requirements
  for update using (
    can_edit(workspace_id, 'planning')
    or (assigned_to = auth.uid() and can_comment(workspace_id, 'planning'))
  ) with check (
    can_edit(workspace_id, 'planning')
    or (assigned_to = auth.uid() and can_comment(workspace_id, 'planning'))
  );

-- essay_review_requests: the `requested_of` disjunct additionally survived
-- `members_delete`, so a removed reviewer kept write on the request. Every
-- `requested_of` is a member (err_insert enforces private.user_is_member), so
-- the floor collapses to the module gate.
drop policy if exists err_select on public.essay_review_requests;
create policy err_select on public.essay_review_requests
  for select using (
    can_view(workspace_id, 'essays')
    or (requested_of = auth.uid() and is_member(workspace_id))
  );

drop policy if exists err_update on public.essay_review_requests;
create policy err_update on public.essay_review_requests
  for update using (can_comment(workspace_id, 'essays'))
  with check (can_comment(workspace_id, 'essays'));

drop policy if exists err_delete on public.essay_review_requests;
create policy err_delete on public.essay_review_requests
  for delete using (
    can_edit(workspace_id, 'essays')
    or (requested_by = auth.uid() and is_member(workspace_id))
  );

-- The pointer columns of a review request were never pinned.
drop trigger if exists essay_review_requests_no_rehome on public.essay_review_requests;
create trigger essay_review_requests_no_rehome
  before update on public.essay_review_requests
  for each row execute function prevent_rehome(
    'workspace_id', 'essay_id', 'draft_id', 'requested_of', 'requested_by');

--------------------------------------------------------------------------------
-- 7. scholarships — the last self-ownership table with no rehome trigger
--------------------------------------------------------------------------------
-- `created_by` was unpinned, so a Parent (finance = comment) claimed authorship
-- of a scholarship and then deleted it through the author disjunct. Verified.
drop trigger if exists scholarships_no_rehome on public.scholarships;
create trigger scholarships_no_rehome
  before update on public.scholarships
  for each row execute function prevent_rehome('workspace_id', 'created_by');

--------------------------------------------------------------------------------
-- 8. documents — the only workspace table with no rehome guard
--------------------------------------------------------------------------------
-- Verified live: a row could be relocated into another workspace, could name a
-- `storage_path` under a workspace it does not belong to, and could blame the
-- upload on another user. Storage RLS independently refuses the cross-tenant
-- *content* read (it re-checks under the reader's own JWT), so this is integrity
-- and attribution, not disclosure — but the planted-path row is a live trap for
-- any future cleanup job that sweeps by `storage_path` instead of by prefix.
--
-- `src/` inserts, selects and deletes documents; it never updates one.
revoke update on public.documents from anon, authenticated;

alter table public.documents
  add constraint documents_path_in_workspace
  check (storage_path is null
         or split_part(storage_path, '/', 1) = workspace_id::text)
  not valid;

create or replace function public.stamp_document_uploader()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.uploaded_by := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists documents_stamp_uploader on public.documents;
create trigger documents_stamp_uploader
  before insert on public.documents
  for each row execute function stamp_document_uploader();

revoke execute on function public.stamp_document_uploader() from public, anon, authenticated;

--------------------------------------------------------------------------------
-- 9. "Remove guest" now actually removes
--------------------------------------------------------------------------------
-- `kickShareGuest` deleted the `essay_share_members` row; `claim_essay_share`
-- re-created it from the token the guest still holds, checking only `revoked`
-- and `expires_at`. Verified: kicked, then a member again on the next load.
-- Revoking the whole link was the only real removal, and that is a different
-- action with a different blast radius.
--
-- Soft-delete rather than delete, per the never-delete rule: the row records
-- that this person was here, and the timestamp is what refuses them.
alter table public.essay_share_members
  add column if not exists revoked_at timestamptz;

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

-- The choke point has to agree, or the row is inert and the guest keeps reach.
create or replace function public.has_essay_share(p_essay uuid, needed text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from essay_share_members m
    join essay_shares s on s.id = m.share_id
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

-- The kick is now an UPDATE, so the policy has to admit one. Scoped the same
-- way the delete was: someone with edit on the essay, or the guest themselves.
drop policy if exists share_members_update on public.essay_share_members;
create policy share_members_update on public.essay_share_members
  for update using (can_edit(workspace_id, 'essays') or user_id = auth.uid())
  with check (can_edit(workspace_id, 'essays') or user_id = auth.uid());

drop trigger if exists share_members_no_rehome on public.essay_share_members;
create trigger share_members_no_rehome
  before update on public.essay_share_members
  for each row execute function prevent_rehome(
    'share_id', 'user_id', 'essay_id', 'workspace_id');

-- A share link that never expires is a permanent grant on a minor's essay to
-- whoever the email was forwarded to. Existing rows are untouched; new links
-- get a season. §8 filed this as needing a UI — it does not, it needs a default.
alter table public.essay_shares
  alter column expires_at set default (now() + interval '180 days');

--------------------------------------------------------------------------------
-- 10. comments — authorship and visibility were unpinned
--------------------------------------------------------------------------------
-- `comments_update`'s edit-share disjunct satisfies both `using` and
-- `with check` regardless of authorship, and the rehome trigger pinned the
-- pointers but not `author_id` or `visibility`. Verified: an edit-link guest
-- rewrote a member's comment. Re-attributing it, or flipping a private comment
-- to shared, were the two remaining steps.
drop trigger if exists comments_no_rehome on public.comments;
create trigger comments_no_rehome
  before update on public.comments
  for each row execute function prevent_rehome(
    'workspace_id', 'entity_type', 'entity_id', 'draft_id', 'author_id', 'visibility');

--------------------------------------------------------------------------------
-- 11. notifications — removal did not revoke the bell
--------------------------------------------------------------------------------
-- `notifications_select` was `user_id = auth.uid()` with nothing else. It is the
-- only self-scoped SELECT policy in the schema that stores *another person's
-- words*: 90-character excerpts of comments and chat messages, essay titles and
-- admissions outcomes. A removed counselor kept all of it permanently and the
-- student could not delete it. This is the pass-4 notes finding on a second
-- table, and it materially undoes pass-2's MED-3 (chat access after removal).
drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select using (
    user_id = auth.uid()
    and (
      workspace_id is null
      or is_member(workspace_id)
      or has_workspace_share(workspace_id, 'view')
    )
  );

-- The mute catalog is deliberately in TS so a new kind needs no migration
-- (000046). The cost is that an actor-supplied `kind` outside the catalog walks
-- straight past `notifications_respect_mutes` — the recipient's only block-like
-- control. Constrain the shape, not the vocabulary: a kind must look like one.
alter table public.notifications
  add constraint notifications_kind_shape
  check (kind ~ '^[a-z][a-z0-9_]{1,39}$')
  not valid;

--------------------------------------------------------------------------------
-- 12. An owner could orphan their own workspace
--------------------------------------------------------------------------------
-- `members_delete`'s `user_id = auth.uid()` disjunct is how a collaborator
-- leaves. Applied to the owner it is a one-way door: they lose all access, they
-- cannot re-add themselves (`members_insert_self_owner` needs the membership it
-- would create), nobody else can be made owner — and every collaborator keeps
-- full access to the student's data forever. Verified.
drop policy if exists members_delete on public.workspace_members;
create policy members_delete on public.workspace_members
  for delete using (
    (is_owner(workspace_id) and role <> 'owner')
    or (user_id = auth.uid() and role <> 'owner')
  );

--------------------------------------------------------------------------------
-- 13. Two definer functions that skipped a check their siblings have
--------------------------------------------------------------------------------
-- prune_essay_versions deletes `essay_versions` rows that `essay_versions_delete`
-- reserves for members (`can_edit`). The workbench fires it from the guest
-- client, so the RPC and the policy disagreed about who may delete a snapshot.
create or replace function public.prune_essay_versions(p_essay_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  n int;
  ws uuid;
begin
  select workspace_id into ws from essays where id = p_essay_id;
  if ws is null then
    raise exception 'no_essay';
  end if;
  -- Snapshot pruning is destructive, so it takes the members-only gate its
  -- sibling delete_essay_version already has, not merely essay-edit access.
  if not (essay_access(p_essay_id, 'edit') and is_member(ws)) then
    raise exception 'not_authorized';
  end if;
  delete from essay_versions v
  using (
    select id,
           row_number() over (
             partition by essay_id, draft_id, date_trunc('day', created_at)
             order by created_at desc
           ) as rn
    from essay_versions
    where essay_id = p_essay_id
      and label is null
      and created_at < now() - interval '7 days'
  ) old
  where v.id = old.id and old.rn > 1;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke execute on function public.prune_essay_versions(uuid) from public, anon;
grant execute on function public.prune_essay_versions(uuid) to authenticated;

-- chat_unread_total's direct branch checks conversation_participants but not
-- current membership, while chat_can_access (the real choke point) checks both.
-- conversation_participants has no FK to workspace_members, so a removed member
-- kept an unread-count oracle on DMs they can no longer read.
create or replace function public.chat_unread_total(ws uuid)
returns integer language sql stable security definer set search_path = public as $$
  with accessible as (
    select c.id from conversations c
    where c.workspace_id = ws
      and exists (
        select 1 from workspace_members m
        where m.workspace_id = ws and m.user_id = auth.uid()
      )
      and (
        c.kind = 'group'
        or (c.kind = 'direct' and exists (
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

revoke execute on function public.chat_unread_total(uuid) from public, anon;
grant execute on function public.chat_unread_total(uuid) to authenticated;

--------------------------------------------------------------------------------
-- 14. The one function still on PostgreSQL's built-in EXECUTE TO PUBLIC
--------------------------------------------------------------------------------
-- SECURITY.md §7 records pass 4 as having established that no function sits on
-- the default `EXECUTE TO PUBLIC`. That check enumerated schema `public` only.
-- `private.user_is_member` — the cross-tenant membership oracle that L-6 moved
-- into `private` precisely because it is dangerous — still carries it. It is
-- contained by PostgREST's `db_schema` and by anon holding no USAGE on
-- `private`, i.e. by two settings that live outside this repo. Close it in the
-- ACL, which is the only evidence that counts (the 2026-07-29 lesson).
revoke execute on function private.user_is_member(uuid, uuid) from public, anon;
grant execute on function private.user_is_member(uuid, uuid) to authenticated;

--------------------------------------------------------------------------------
-- 15. essays.last_edited_by — the residual after four guard migrations
--------------------------------------------------------------------------------
-- `essays_update` is column-agnostic and 000035/36/37/38/53/54 pinned the desk,
-- the structural pointers and the metadata. `last_edited_by` is what is left: a
-- guest could stamp a member's uuid on their own edit. Small, but it is the same
-- enumerate-the-row discipline, and it is the last one.
create or replace function public.prevent_guest_desk_writes()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.on_deck_at is distinct from old.on_deck_at
      or new.due_date is distinct from old.due_date)
     and not public.is_member(new.workspace_id) then
    raise exception 'desk_is_members_only' using errcode = '42501';
  end if;

  if auth.uid() is not null
     and (new.activity_entry_id is distinct from old.activity_entry_id
          or new.list_school_id  is distinct from old.list_school_id
          or new.active_draft_id is distinct from old.active_draft_id
          or new.uc_piq_number   is distinct from old.uc_piq_number)
     and not public.is_member(new.workspace_id) then
    raise exception 'essay_structure_is_members_only' using errcode = '42501';
  end if;

  if auth.uid() is not null
     and (new.title      is distinct from old.title
          or new.prompt  is distinct from old.prompt
          or new.kind    is distinct from old.kind
          or new.word_limit is distinct from old.word_limit)
     and not public.is_member(new.workspace_id) then
    raise exception 'essay_metadata_is_members_only' using errcode = '42501';
  end if;

  -- 000059: whoever writes the essay is who gets recorded as writing it.
  if auth.uid() is not null
     and new.last_edited_by is distinct from old.last_edited_by
     and new.last_edited_by is distinct from auth.uid() then
    raise exception 'last_edited_by_is_the_actor' using errcode = '42501';
  end if;

  if new.active_draft_id is not null
     and new.active_draft_id is distinct from old.active_draft_id
     and not exists (
       select 1 from essay_drafts d
       where d.id = new.active_draft_id and d.essay_id = new.id
     ) then
    raise exception 'active_draft_must_belong_to_essay' using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke execute on function public.prevent_guest_desk_writes() from public, anon, authenticated;
