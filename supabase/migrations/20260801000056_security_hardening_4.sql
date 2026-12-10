-- Security hardening, pass 4 (2026-08-01 sweep).
--
-- Findings this migration closes. Each is written up in SECURITY.md §7.
--
--   1. Removing a collaborator did not revoke their view of the notes board.
--   2. profiles.email was self-writable, and the People page renders it as if
--      it were the verified address on the account.
--   3. The join-code preview RPC answered `anon`, making the 6-character code
--      space a free unauthenticated oracle.
--   4. essay_versions / essay_review_requests / comments could be written with
--      a workspace_id or draft_id that does not belong to the essay named on
--      the row — a write keyed into another tenant's space.
--   5. essay_docs lacked the composite FK that already pins essay_doc_updates.
--   6. The `vault` bucket accepted any MIME type, so a docs-edit collaborator
--      could store text/html and have it served inline from *.supabase.co.

-- ---------------------------------------------------------------------------
-- 1. Leaving a workspace must actually revoke the notes board.
--
-- Since 000044 the board is workspace-wide and EVERY role has at least
-- notes='view', so `author_id = auth.uid()` never widens access for a current
-- member — it is pure residue from the pre-000044 per-author model. What it
-- does do is survive `members_delete`: a counselor removed from a student's
-- workspace kept SELECT on every note they had authored, and because any
-- member can edit any note on the shared board, those rows keep changing after
-- the counselor is gone. That is a live read channel into a minor's workspace
-- held by someone who was deliberately removed from it.
--
-- The one other population it covers is a member whose owner set an explicit
-- notes='none' override — for whom hiding the board is the point.
drop policy if exists notes_select on public.notes;
create policy notes_select on public.notes
  for select using (can_view(workspace_id, 'notes'));

drop policy if exists note_clusters_select on public.note_clusters;
create policy note_clusters_select on public.note_clusters
  for select using (can_view(workspace_id, 'notes'));

-- ---------------------------------------------------------------------------
-- 2. profiles: own-row UPDATE is column-scoped.
--
-- `profiles_update_own` gates the ROW (id = auth.uid()) but RLS cannot gate a
-- column, and anon/authenticated hold table-wide UPDATE by Supabase default.
-- So any user could rewrite their own `profiles.email` — the column
-- handle_new_user() mirrors from auth.users and PeoplePage renders next to a
-- collaborator's name. A "counselor" could present themselves in a student's
-- People list under any address they liked, with nothing in the UI marking it
-- as self-declared.
--
-- Nothing authorises on this column, so this is impersonation surface rather
-- than privilege escalation — but the fix is a grant, not a policy. The app
-- only ever writes these three columns (SettingsPage, OnboardingPage,
-- JoinPage, CounselorJoinPage); seed/smoke scripts use the service role, which
-- is unaffected by grants.
revoke update on public.profiles from anon, authenticated;
grant update (name, role_hint, onboarded) on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The join-code preview is not a pre-auth surface.
--
-- `get_invite_code_info` is the only one of the four token-preview RPCs whose
-- UI (JoinWorkspaceDialog, rendered only inside AppShell and SettingsPage) is
-- reachable exclusively when signed in. It was nevertheless granted to `anon`
-- alongside the three that genuinely need it, which handed an unauthenticated
-- caller a free oracle over the 6-character code space: a hit returns the
-- workspace name, the inviter's name and the role on offer, and
-- `accept_invite_code` then converts it into a membership in a minor's
-- workspace.
--
-- 32^6 with a 15-minute window and max_uses=1 is a large space, but there is no
-- rate limit in front of PostgREST, and requiring an account at least makes the
-- attempt attributable. The link path (`/join/:token`, a genuine pre-signup
-- page) keeps its anon grant on `get_invite_info`.
revoke execute on function public.get_invite_code_info(text) from anon;

-- ---------------------------------------------------------------------------
-- 4/5. An essay's children belong to that essay, in that essay's workspace.
--
-- `essay_versions_insert` checked only `essay_access(essay_id,'edit')` and
-- `err_insert` only membership in the claimed workspace — neither tied the row
-- to the essay it names. So a caller with edit on ANY essay (everyone has their
-- own) could insert rows carrying a stranger's workspace_id or a stranger's
-- draft_id. Today the SELECT policies key on essay_id, so the victim cannot
-- read those rows back and this is pollution rather than disclosure — plus
-- realtime churn, since essay_versions is in the publication and the injected
-- workspace_id is what the schema-wide channel filters on. It is one natural
-- refactor (keying reads on draft_id, which the collab client already does)
-- away from being a cross-tenant write, and review_queue() already carries two
-- "FIX LOW-4" joins compensating for exactly this in the query layer.
--
-- Fix it in the data instead. essay_doc_updates already has the composite FK;
-- give the other three the same treatment. Verified against production first:
-- zero existing rows violate any of these.

-- essay_drafts(id, essay_id) is unique (essay_drafts_id_essay_id_key), so it
-- can back a composite FK. NULL draft_id rows (2 legacy essay_versions) are
-- exempt under MATCH SIMPLE, which is what we want.
alter table public.essay_docs
  add constraint essay_docs_draft_matches_essay
  foreign key (draft_id, essay_id) references public.essay_drafts (id, essay_id)
  on delete cascade;

alter table public.essay_versions
  add constraint essay_versions_draft_matches_essay
  foreign key (draft_id, essay_id) references public.essay_drafts (id, essay_id)
  on delete cascade;

alter table public.essay_review_requests
  add constraint essay_review_requests_draft_matches_essay
  foreign key (draft_id, essay_id) references public.essay_drafts (id, essay_id)
  on delete cascade;

-- workspace_id must be the essay's own workspace. A CHECK cannot hold a
-- subquery, so this is a trigger — SECURITY DEFINER because it reads `essays`
-- for a caller (a share-link guest) who may not be able to select that row,
-- which is the 000008 trap in miniature.
create or replace function public.enforce_essay_workspace()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target uuid;
  ws uuid;
begin
  -- tg_argv[0] names the column holding the essay id.
  target := (to_jsonb(new) ->> tg_argv[0])::uuid;
  if target is null then
    return new;
  end if;
  select e.workspace_id into ws from essays e where e.id = target;
  if ws is null or ws is distinct from new.workspace_id then
    raise exception 'workspace_must_match_essay on %', tg_table_name
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke execute on function public.enforce_essay_workspace() from public, anon;
grant execute on function public.enforce_essay_workspace() to authenticated, service_role;

drop trigger if exists essay_versions_ws_matches_essay on public.essay_versions;
create trigger essay_versions_ws_matches_essay
  before insert or update on public.essay_versions
  for each row execute function public.enforce_essay_workspace('essay_id');

drop trigger if exists err_ws_matches_essay on public.essay_review_requests;
create trigger err_ws_matches_essay
  before insert or update on public.essay_review_requests
  for each row execute function public.enforce_essay_workspace('essay_id');

-- comments is the guest-reachable one: `comments_insert`'s share branch
-- (`entity_type='essay' and has_essay_share(entity_id,'comment')`) authorises
-- on the ESSAY and leaves workspace_id entirely free, so a comment-level share
-- guest could write rows stamped with any workspace uuid they liked — and
-- get_essay_share_info hands them a real one pre-auth. Every legitimate insert
-- already passes the entity's own workspace (CommentThread.tsx, lib/essays.ts).
--
-- Scoped to entity_type='essay': the other seven entity types are members-only
-- by `can_comment(workspace_id, …)`, so a mismatch there cannot be written by a
-- non-member.
create or replace function public.enforce_comment_essay_workspace()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ws uuid;
begin
  if new.entity_type is distinct from 'essay' or new.entity_id is null then
    return new;
  end if;
  select e.workspace_id into ws from essays e where e.id = new.entity_id;
  if ws is null or ws is distinct from new.workspace_id then
    raise exception 'comment_workspace_must_match_essay'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke execute on function public.enforce_comment_essay_workspace() from public, anon;
grant execute on function public.enforce_comment_essay_workspace() to authenticated, service_role;

drop trigger if exists comments_ws_matches_essay on public.comments;
create trigger comments_ws_matches_essay
  before insert or update on public.comments
  for each row execute function public.enforce_comment_essay_workspace();

-- ---------------------------------------------------------------------------
-- 6. The vault stops accepting scriptable files.
--
-- `allowed_mime_types = null` meant a docs-edit collaborator could upload
-- text/html or image/svg+xml; a signed URL then serves it INLINE on the
-- Supabase origin. That is not session theft against Quad (different origin),
-- but it is script execution plus a credible phishing page hosted on the
-- app's own backend domain — and the uploader can be a parent or counselor,
-- not just the student. MaterialsPage.uploadFile() already refuses these by
-- extension and its comment names server-side MIME enforcement as the
-- follow-up; this is that follow-up.
--
-- The list mirrors VAULT_ALLOWED_EXT. application/zip and
-- application/octet-stream are included deliberately: Apple iWork files
-- (.pages/.numbers/.key) arrive as one or the other, and neither renders
-- inline — a mislabelled HTML file downloads instead of executing.
update storage.buckets
set allowed_mime_types = array[
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/rtf',
  'text/rtf',
  'text/plain',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/vnd.apple.pages',
  'application/vnd.apple.numbers',
  'application/vnd.apple.keynote',
  'application/zip',
  'application/octet-stream'
]
where id = 'vault';
