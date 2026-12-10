-- ============================================================================
-- Security hardening pass 2 (2026-07-24 audit — SECURITY.md §7).
--
-- Tightening-only migration. Every change RESTRICTS access or restores a
-- previously-hardened behavior that a later feature migration silently reverted.
-- No new capability is granted. Fixes (finding ids from the 2026-07-24 sweep):
--   HIGH-1  version realtime broadcast-send re-gated 'comment' -> 'edit' (M-5 regression)
--   MED-3   chat_can_access direct branch now requires current workspace membership
--   MED-4   notes insert/update gated on the notes module perm (not bare membership)
--   MED-5   caseload_summary open_comments per-module gate restored (L-14 regression)
--   LOW-2   activity insert gated on comment-level module access (read-only roles cannot write)
--   LOW-3   essay_reads rehome trigger (relocation class)
--   LOW-4   review_queue draft_id / list_schools joins constrained to the caller's essay
--   LOW-5   caseload_summary schools/requirements counts gated per module
--   INFO-1  caseload_summary excludes activity essays from its counts (regression)
--   INFO-3  essay_drafts rehome trigger (latent relocation class)
-- Deferred (tracked in SECURITY.md §8): the finance column split (MED-1/MED-2),
-- OAuth->PKCE (MED-6, needs live auth testing), dual-counselor seat (INFO-2), and
-- LOW-1 (activity finance-name leak) — the leaky rows carry a NULL entity_type
-- and the name is in the free-text summary, so an entity_type read-gate is inert;
-- the real fix is to make logActivity pass entityType consistently + backfill.
-- Re-run smoke-backend, smoke-caseload, smoke-chat, smoke-realtime after applying.
-- ============================================================================


-- ---------- HIGH-1: version realtime broadcast-send must be gated at 'edit' ----------
-- M-5 (migration 000021) established that all Yjs doc updates, awareness carets
-- and refetch pings ride the single `broadcast` extension, that the collab
-- client applies EVERY received `yjs` broadcast into the shared doc, and that
-- RLS on realtime.messages cannot see the event name — so broadcast-SEND must be
-- gated at the highest privilege any carried event needs, i.e. 'edit'. v0.19.0
-- moved live sync to the per-version channel `version:{draft_id}` and regressed
-- its send policy back to 'comment', letting a comment-level member OR a
-- comment-level share-link guest inject/overwrite a student's essay. Restore the
-- 'edit' gate; recv + presence stay at 'view' (carets are safe), and comments
-- still propagate via the schema-wide postgres_changes channel.
drop policy if exists "version_channel_broadcast_send" on realtime.messages;
create policy "version_channel_broadcast_send" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension = 'broadcast'
    and public.essay_access(public.topic_version_essay(realtime.topic()), 'edit')
  );


-- ---------- MED-3: a removed member must lose DM access ----------
-- Direct conversations were gated on conversation_participants membership ONLY,
-- deliberately decoupled from workspace_members so a DM survives a participant
-- leaving. But participant rows are never cleaned up on membership removal, so a
-- removed advisor/parent kept full read+write to old DM threads with a minor
-- indefinitely. Align the direct branch with the group branch: require the
-- caller to still be a current workspace member. The participant rows survive
-- (for a clean rejoin); access is what's revoked. Group branch unchanged.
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
        (c.kind = 'direct'
          and exists (
            select 1 from conversation_participants p
            where p.conversation_id = c.id and p.user_id = auth.uid()
          )
          and exists (
            select 1 from workspace_members m
            where m.workspace_id = c.workspace_id and m.user_id = auth.uid()
          )
        )
      )
  );
$$;


-- ---------- MED-4: notes writes must respect the notes module perm ----------
-- notes_select correctly hides notes from a none-perm role, but notes_insert
-- gated only on is_member — so a viewer/teacher (notes = 'none') could create
-- and share a note that every view+ member reads, a read-only role performing a
-- workspace-visible write. Gate the insert (and the author path of the update)
-- on can_view(...,'notes'). Policy-only: the default_perm matrix is unchanged.
drop policy if exists "notes_insert" on public.notes;
create policy "notes_insert" on public.notes for insert with check (
  author_id = auth.uid() and can_view(workspace_id, 'notes')
);

drop policy if exists "notes_update" on public.notes;
create policy "notes_update" on public.notes for update
  using (
    (author_id = auth.uid() and can_view(workspace_id, 'notes'))
    or (shared and can_edit(workspace_id, 'notes'))
  )
  with check (
    (author_id = auth.uid() and can_view(workspace_id, 'notes'))
    or (shared and can_edit(workspace_id, 'notes'))
  );


-- ---------- LOW-2: read-only roles must not write to the activity feed ----------
-- activity_insert gated only on is_member, so a strictly read-only viewer could
-- inject fabricated feed rows onto a minor's dashboard. Require comment-level
-- access to the module the row is about — logActivity is fire-and-forget, so a
-- blocked write silently skips the feed row and never breaks the action. A
-- viewer has comment='none' everywhere (and teacher only on essays), so this
-- blocks read-only injection while leaving every legitimate write untouched.
-- (LOW-1, the finance-name read leak, is deferred — see the header note.)
drop policy if exists "activity_insert" on public.activity;
create policy "activity_insert" on public.activity for insert
  with check (
    is_member(workspace_id)
    and actor_id = auth.uid()
    and can_comment(workspace_id, comment_module(entity_type))
  );


-- ---------- LOW-3: essay_reads relocation guard ----------
-- essay_reads_update has a self-ownership WITH CHECK (user_id = auth.uid()) with
-- no rehome guard, so the owner could move a read-marker row's essay_id/
-- workspace_id into another tenant (a spoofed "seen by" / phantom collaborator).
-- Same class the 000021 sweep closed on comments/chat/tasks/etc.; it missed this
-- table. Pin the tenant + parent essay.
drop trigger if exists essay_reads_no_rehome on public.essay_reads;
create trigger essay_reads_no_rehome before update on public.essay_reads
  for each row execute function public.prevent_rehome('essay_id', 'workspace_id');


-- ---------- INFO-3: essay_drafts relocation guard (latent) ----------
-- essay_drafts_update validates only essay_access(essay_id,'edit') (workspace
-- derived from the essay) and never constrains the draft's own workspace_id, and
-- there is no rehome trigger. Latent today (no consumer trusts the column) but a
-- primed cross-tenant leak. Pin workspace_id + essay_id, consistent with the
-- standing relocation-guard rule.
drop trigger if exists essay_drafts_no_rehome on public.essay_drafts;
create trigger essay_drafts_no_rehome before update on public.essay_drafts
  for each row execute function public.prevent_rehome('workspace_id', 'essay_id');


-- ---------- MED-5 / LOW-5 / INFO-1: restore caseload_summary hardening ----------
-- v0.19.0 (migration 000025) re-created caseload_summary from the PRE-hardening
-- 000013 template, silently reverting the 000021 fixes: the L-14 per-module gate
-- on open_comments and the activity-essay exclusion. Restore both, and add the
-- schools/requirements per-module gates (LOW-5, a defense-in-depth gap present
-- even in 000021 — matters only under an explicit per-member 'none' override).
-- Body is otherwise byte-for-byte the live 000025 definition.
create or replace function public.caseload_summary()
returns table (
  workspace_id uuid,
  workspace_name text,
  grad_year int,
  student_id uuid,
  student_name text,
  student_email text,
  my_role text,
  schools_total int,
  schools_submitted int,
  reqs_total int,
  reqs_done int,
  reqs_overdue int,
  essays_total int,
  essays_not_started int,
  essays_drafting int,
  essays_in_review int,
  essays_final int,
  drafts_awaiting int,
  open_comments int,
  my_pending_requests int,
  tasks_assigned_to_me int,
  next_deadline date,
  next_deadline_title text,
  last_activity_at timestamptz,
  net_price_total numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select m.workspace_id as ws, m.role
    from workspace_members m
    where m.user_id = auth.uid()
  ),
  perms as (
    select ws, role,
      perm_level(ws, 'essays')   as p_essays,
      perm_level(ws, 'planning') as p_planning,
      perm_level(ws, 'schools')  as p_schools,
      perm_level(ws, 'finance')  as p_finance
    from mine
  ),
  sch as (
    select s.workspace_id as ws,
      count(*)::int as total,
      count(*) filter (where s.app_status in ('submitted', 'decided'))::int as submitted,
      sum(s.net_price) as net_price_total
    from list_schools s join mine on mine.ws = s.workspace_id
    group by s.workspace_id
  ),
  req as (
    select r.workspace_id as ws,
      count(*)::int as total,
      count(*) filter (where r.status in ('done', 'na'))::int as done,
      count(*) filter (
        where r.status not in ('done', 'na')
          and r.due_date is not null
          and r.due_date < current_date
      )::int as overdue
    from requirements r join mine on mine.ws = r.workspace_id
    group by r.workspace_id
  ),
  ess as (
    select e.workspace_id as ws,
      count(*)::int as total,
      count(*) filter (where e.status = 'not_started')::int as not_started,
      count(*) filter (where e.status = 'drafting')::int as drafting,
      count(*) filter (where e.status = 'in_review')::int as in_review,
      count(*) filter (where e.status = 'final')::int as final
    from essays e join mine on mine.ws = e.workspace_id
    where e.activity_entry_id is null
    group by e.workspace_id
  ),
  awaiting as (
    select e.workspace_id as ws, count(*)::int as n
    from essays e
    join essay_drafts d on d.id = e.active_draft_id
    join mine on mine.ws = e.workspace_id
    where d.status = 'awaiting_feedback'
    group by e.workspace_id
  ),
  cmt as (
    select c.workspace_id as ws, count(*)::int as n
    from comments c join mine on mine.ws = c.workspace_id
    where c.status = 'open'
      and (c.visibility = 'shared' or c.author_id = auth.uid())
      and perm_level(c.workspace_id, comment_module(c.entity_type)) <> 'none'
    group by c.workspace_id
  ),
  reqs_of_me as (
    select r.workspace_id as ws, count(*)::int as n
    from essay_review_requests r join mine on mine.ws = r.workspace_id
    where r.requested_of = auth.uid() and r.status = 'pending'
    group by r.workspace_id
  ),
  my_tasks as (
    select t.workspace_id as ws, count(*)::int as n
    from tasks t join mine on mine.ws = t.workspace_id
    where t.assigned_to = auth.uid() and t.status <> 'done'
    group by t.workspace_id
  ),
  dated as (
    select s.workspace_id as ws, s.round_date as d,
           s.name || ' deadline' as title
    from list_schools s join perms p on p.ws = s.workspace_id
    where s.round_date is not null
      and s.app_status not in ('submitted', 'decided')
      and p.p_schools <> 'none'
    union all
    select r.workspace_id, r.due_date, r.title
    from requirements r join perms p on p.ws = r.workspace_id
    where r.due_date is not null
      and r.status not in ('done', 'na')
      and p.p_planning <> 'none'
    union all
    select t.workspace_id, t.due_date, t.title
    from tasks t join perms p on p.ws = t.workspace_id
    where t.due_date is not null
      and t.status <> 'done'
      and p.p_planning <> 'none'
    union all
    select e.workspace_id, e.date, e.title
    from events e join perms p on p.ws = e.workspace_id
    where p.p_planning <> 'none'
    union all
    select sc.workspace_id, sc.deadline, sc.name
    from scholarships sc join perms p on p.ws = sc.workspace_id
    where sc.deadline is not null
      and sc.status not in ('submitted', 'won', 'lost')
      and p.p_finance <> 'none'
  ),
  next_up as (
    select distinct on (ws) ws, d, title
    from dated
    where d >= current_date
    order by ws, d asc
  ),
  act as (
    select a.workspace_id as ws, max(a.created_at) as last_at
    from activity a join mine on mine.ws = a.workspace_id
    group by a.workspace_id
  )
  select
    w.id,
    w.name,
    w.grad_year,
    w.owner_id,
    coalesce(pr.name, 'Student'),
    pr.email,
    p.role,
    case when p.p_schools = 'none' then 0 else coalesce(sch.total, 0) end,
    case when p.p_schools = 'none' then 0 else coalesce(sch.submitted, 0) end,
    case when p.p_planning = 'none' then 0 else coalesce(req.total, 0) end,
    case when p.p_planning = 'none' then 0 else coalesce(req.done, 0) end,
    case when p.p_planning = 'none' then 0 else coalesce(req.overdue, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(ess.total, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(ess.not_started, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(ess.drafting, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(ess.in_review, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(ess.final, 0) end,
    case when p.p_essays = 'none' then 0 else coalesce(awaiting.n, 0) end,
    coalesce(cmt.n, 0),
    coalesce(reqs_of_me.n, 0),
    coalesce(my_tasks.n, 0),
    next_up.d,
    next_up.title,
    act.last_at,
    case when p.p_finance = 'none' then null else sch.net_price_total end
  from perms p
  join workspaces w on w.id = p.ws
  left join profiles pr on pr.id = w.owner_id
  left join sch on sch.ws = p.ws
  left join req on req.ws = p.ws
  left join ess on ess.ws = p.ws
  left join awaiting on awaiting.ws = p.ws
  left join cmt on cmt.ws = p.ws
  left join reqs_of_me on reqs_of_me.ws = p.ws
  left join my_tasks on my_tasks.ws = p.ws
  left join next_up on next_up.ws = p.ws
  left join act on act.ws = p.ws
  order by w.name;
$$;

grant execute on function public.caseload_summary() to authenticated;


-- ---------- LOW-4: review_queue must not surface a foreign draft ----------
-- review_queue joined essay_review_requests.draft_id and essays.list_school_id
-- with no re-assertion that the joined row belongs to the caller's essay/
-- workspace. Since draft_id is attacker-controllable (err_insert never validates
-- it belongs to the essay), a self-request with a foreign draft UUID leaked that
-- draft's number + status cross-tenant; likewise a repointed list_school_id
-- leaked a foreign school name. Constrain both joins to the same essay/
-- workspace. Body is otherwise the live 000028 definition.
create or replace function public.review_queue()
returns table (
  essay_id uuid,
  workspace_id uuid,
  workspace_name text,
  student_name text,
  title text,
  prompt text,
  kind text,
  word_limit int,
  word_count int,
  school_name text,
  draft_id uuid,
  draft_number int,
  draft_status text,
  requested boolean,
  requested_at timestamptz,
  requested_note text,
  open_comments int,
  last_edited_at timestamptz,
  due_date date
)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select m.workspace_id as ws
    from workspace_members m
    where m.user_id = auth.uid()
      and perm_level(m.workspace_id, 'essays') in ('comment', 'edit')
  ),
  live as (
    select d.*
    from essay_drafts d
    join essays e on e.active_draft_id = d.id
    join mine on mine.ws = d.workspace_id
  ),
  asked as (
    select distinct on (r.essay_id) r.essay_id, r.created_at, r.note, r.draft_id
    from essay_review_requests r join mine on mine.ws = r.workspace_id
    where r.requested_of = auth.uid() and r.status = 'pending'
    order by r.essay_id, r.created_at desc
  ),
  stamped as (
    select v.essay_id, v.created_at
    from essay_reviews v join mine on mine.ws = v.workspace_id
    where v.user_id = auth.uid()
  ),
  oc as (
    select c.entity_id as essay_id, count(*)::int as n
    from comments c join mine on mine.ws = c.workspace_id
    where c.entity_type = 'essay' and c.status = 'open'
      and (c.visibility = 'shared' or c.author_id = auth.uid())
    group by c.entity_id
  )
  select
    e.id,
    e.workspace_id,
    w.name,
    coalesce(pr.name, 'Student'),
    e.title,
    e.prompt,
    e.kind,
    e.word_limit,
    coalesce(array_length(regexp_split_to_array(btrim(e.content), '\s+'), 1), 0),
    ls.name,
    coalesce(ad.id, live.id),
    coalesce(ad.draft_number, live.draft_number),
    coalesce(ad.status, live.status),
    (asked.essay_id is not null),
    asked.created_at,
    asked.note,
    coalesce(oc.n, 0),
    e.last_edited_at,
    ls.round_date
  from essays e
  join mine on mine.ws = e.workspace_id
  join workspaces w on w.id = e.workspace_id
  left join profiles pr on pr.id = w.owner_id
  left join live on live.essay_id = e.id
  left join asked on asked.essay_id = e.id
  -- FIX LOW-4: the requested version must belong to THIS essay.
  left join essay_drafts ad on ad.id = asked.draft_id and ad.essay_id = e.id
  left join stamped on stamped.essay_id = e.id
  left join oc on oc.essay_id = e.id
  -- FIX LOW-4: the school must belong to THIS essay's workspace.
  left join list_schools ls on ls.id = e.list_school_id and ls.workspace_id = e.workspace_id
  where
    (asked.essay_id is not null or live.status = 'awaiting_feedback')
    and (stamped.essay_id is null
         or (live.created_at is not null and stamped.created_at < live.created_at))
  order by asked.created_at asc nulls last, ls.round_date asc nulls last;
$$;

grant execute on function public.review_queue() to authenticated;
