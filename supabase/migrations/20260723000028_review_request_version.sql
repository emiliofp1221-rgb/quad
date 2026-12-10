-- Ask for feedback on a SPECIFIC version.
--
-- essay_review_requests already carried draft_id (the version the ask was made
-- on), but review_queue() ignored it — it always reported the essay's *active*
-- (latest-edited) version. So asking someone to read "Version 2" showed up in
-- their queue as "Version 3" the moment the writer touched a newer version, and
-- the deep-link opened the wrong one. Fix: when there's an explicit pending ask,
-- the queue reports and links to the version that was actually requested. The
-- open-call path (a draft moved to `awaiting_feedback`, no named reviewer) keeps
-- pointing at the active version, unchanged.
--
-- Everything else about the function is identical: same columns, same SECURITY
-- DEFINER + explicit workspace gating, same grants. Re-run smoke-caseload.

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
  -- The essay's active (latest-edited) version — the fallback a reviewer reads
  -- when there's no version-specific ask.
  live as (
    select d.*
    from essay_drafts d
    join essays e on e.active_draft_id = d.id
    join mine on mine.ws = d.workspace_id
  ),
  -- One row per essay: the caller's most recent pending ask, carrying the exact
  -- version it was raised on (draft_id may be null for legacy pre-version asks).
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
    -- Prefer the specifically-requested version; fall back to the active one.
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
  -- The exact version the ask names (same workspace as the request).
  left join essay_drafts ad on ad.id = asked.draft_id
  left join stamped on stamped.essay_id = e.id
  left join oc on oc.essay_id = e.id
  left join list_schools ls on ls.id = e.list_school_id
  where
    (asked.essay_id is not null or live.status = 'awaiting_feedback')
    -- Unstamped, or stamped before the active version opened (stale sign-off).
    and (stamped.essay_id is null
         or (live.created_at is not null and stamped.created_at < live.created_at))
  order by asked.created_at asc nulls last, ls.round_date asc nulls last;
$$;

grant execute on function public.review_queue() to authenticated;
