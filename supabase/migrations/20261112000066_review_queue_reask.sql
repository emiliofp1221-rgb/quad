-- A second request for feedback must come back to the reviewer.
--
-- The loop this closes: a reviewer signs off; the student revises and asks the
-- same person again. Nothing arrived. The essay never returned to that
-- reviewer's queue — on the dashboard that promises "keep writing and it comes
-- back" — and the reviewer's own button went on reading "Reviewed".
--
-- Why, in review_queue() as 000064 left it. A sign-off was treated as answering
-- an ask whenever it COVERED the ask's version, with no regard to which came
-- first:
--
--     asked:  … and not exists (select 1 from essay_reviews v
--                               where … (v.draft_id is null
--                                        or v.draft_id is not distinct from r.draft_id))
--
-- So a stamp made on Monday answered a request made on Wednesday. And because
-- a stamp with a NULL draft_id (every sign-off written before 000063, and every
-- one the released client wrote while 000063 was live ahead of its code) covers
-- every version, one such stamp silenced every later request on that essay, on
-- any version, for good.
--
-- The rule now, in both places it is applied:
--
--     A sign-off answers the asks that came BEFORE it.
--
--   * `asked`  — a pending ask is still owed unless a covering stamp was made
--     at or after the ask (`v.created_at >= r.created_at`).
--   * the final filter — the row is retired only by a covering stamp that is
--     not older than the version (as before) AND not older than the ask being
--     reported.
--
-- This is the no-threshold half of "how much editing makes a sign-off stale"
-- (open since 30 July): it does not guess at edits at all. It only says that
-- being ASKED again means being owed again, which nobody disputes.
--
-- What does not change: signature, columns, SECURITY DEFINER gating (starts
-- from the caller's memberships and re-checks perm_level), both LOW-4 join
-- constraints from 000029, oldest-owed-first with the 000064 version-number
-- tie-break, and the open-call path (`awaiting_feedback`) — a stamp newer than
-- the version still retires that. A re-ask the client makes by NUDGING an
-- existing pending row (RequestReviewDialog bumps `created_at`) re-queues the
-- same way, which is what a nudge is for.
--
-- Additive: one function body. No table, column, policy or row is touched.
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
  -- number. An ask is answered — and steps aside for the next one — only by a
  -- sign-off on its version made AT OR AFTER the ask. A stamp from before the
  -- ask is about an earlier request; the student has asked again since.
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
          and v.created_at >= r.created_at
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
    -- Retire the row only on a sign-off that covers the version being reported,
    -- is not older than that version, AND is not older than the ask being
    -- reported. The third coalesce arm reproduces the old behaviour when the
    -- essay has no version at all: any stamp retires it. With no ask (the
    -- open-call path) the last line is vacuous and this is 000064 exactly.
    and not exists (
      select 1
      from essay_reviews v join mine m2 on m2.ws = v.workspace_id
      where v.user_id = auth.uid()
        and v.essay_id = e.id
        and (v.draft_id is null or v.draft_id = coalesce(ad.id, live.id))
        and v.created_at >= coalesce(ad.created_at, live.created_at, v.created_at)
        and (asked.created_at is null or v.created_at >= asked.created_at)
    )
  order by asked.created_at asc nulls last, ls.round_date asc nulls last;
$$;

-- `create or replace` keeps the existing ACL, but CLAUDE.md's standing rule is
-- that a revoke statement is not evidence — the ACL is — and that every new or
-- recreated function states both halves. Restated so this file alone describes
-- the intended end state. smoke-grants asserts it.
revoke execute on function public.review_queue() from public, anon;
grant execute on function public.review_queue() to authenticated;
