-- Follow-up to 000063: make "which version am I asked to read first" deterministic.
--
-- 000063 let one ask name several versions, and review_queue() picks the oldest
-- still-owed one with `order by r.essay_id, r.created_at asc, r.draft_id`. But
-- asking about two versions in one action inserts both rows in a single
-- statement, so `created_at` is IDENTICAL (now() is the transaction timestamp)
-- and the tie fell to `r.draft_id` — a random uuid. A student who asked their
-- counselor to compare Version 1 and Version 2 got whichever the uuid sort
-- happened to favour, and it changed per essay for no reason a reader could see.
--
-- Break the tie on the version's own number instead, so the queue walks the
-- version bar left to right. A legacy null-version ask sorts first: it covers
-- the whole essay, so nothing is more general than it.
--
-- Body is otherwise 000063's verbatim, which is 000029's plus that migration's
-- two changes. Signature, columns, SECURITY DEFINER gating and both LOW-4 join
-- constraints are untouched.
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
  -- The caller's oldest still-owed ask on each essay, ties broken by version
  -- number. An ask whose version the caller has already stamped is not owed, so
  -- it steps aside for the next one.
  asked as (
    select distinct on (r.essay_id) r.essay_id, r.created_at, r.note, r.draft_id
    from essay_review_requests r
    join mine on mine.ws = r.workspace_id
    -- Same-essay constraint as the LOW-4 join below: draft_id is client-supplied.
    left join essay_drafts rd on rd.id = r.draft_id and rd.essay_id = r.essay_id
    where r.requested_of = auth.uid() and r.status = 'pending'
      and not exists (
        select 1
        from essay_reviews v join mine m2 on m2.ws = v.workspace_id
        where v.user_id = auth.uid()
          and v.essay_id = r.essay_id
          and (v.draft_id is null or v.draft_id is not distinct from r.draft_id)
      )
    order by r.essay_id, r.created_at asc, rd.draft_number asc nulls first, r.draft_id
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
  -- FIX LOW-4 (000029): the requested version must belong to THIS essay.
  left join essay_drafts ad on ad.id = asked.draft_id and ad.essay_id = e.id
  left join oc on oc.essay_id = e.id
  -- FIX LOW-4 (000029): the school must belong to THIS essay's workspace.
  left join list_schools ls on ls.id = e.list_school_id and ls.workspace_id = e.workspace_id
  where
    (asked.essay_id is not null or live.status = 'awaiting_feedback')
    -- Retire the row only on a sign-off that covers the version being reported
    -- AND is not older than it. The third coalesce arm reproduces the old
    -- behaviour when the essay has no version at all: any stamp retires it.
    and not exists (
      select 1
      from essay_reviews v join mine m2 on m2.ws = v.workspace_id
      where v.user_id = auth.uid()
        and v.essay_id = e.id
        and (v.draft_id is null or v.draft_id = coalesce(ad.id, live.id))
        and v.created_at >= coalesce(ad.created_at, live.created_at, v.created_at)
    )
  order by asked.created_at asc nulls last, ls.round_date asc nulls last;
$$;

revoke execute on function public.review_queue() from public, anon;
grant execute on function public.review_queue() to authenticated;
