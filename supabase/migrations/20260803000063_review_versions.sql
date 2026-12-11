-- Ask for feedback on MORE THAN ONE version, and sign off per version.
--
-- Two constraints stood in the way, both left over from when an essay had a
-- single live draft (pre-v0.19.0):
--
--   1. `essay_review_requests_live_idx` made a pending ask unique on
--      (essay_id, requested_of). A student could hold exactly one live "please
--      read this" per person per essay, so "read both of these and tell me
--      which opening lands" was not expressible. The dialog worked around it by
--      RE-POINTING the existing ask at the newly chosen version — which silently
--      withdrew the first request. Asking about a second version cancelled the
--      first, and nothing said so.
--
--   2. `essay_reviews` was keyed (essay_id, user_id) with no version column at
--      all, so "Reviewed" was a claim about the whole essay. With parallel
--      versions that reads as a lie in both directions: sign off on Version 1
--      and the badge appears on "Tighter open" too, a version the reviewer never
--      opened; and there is no way to say "I've read v1, still owe you v3".
--
-- Both constraints widen here. Nothing is deleted and nothing is reinterpreted:
-- every existing request row is untouched, and a legacy stamp keeps
-- `draft_id is null`, which now means "signed off before sign-off was
-- per-version" and still counts for every version of that essay.

-- ---------- 1. a pending ask is per (essay, person, VERSION) ----------
-- draft_id is nullable (legacy pre-version asks), and Postgres treats NULLs as
-- distinct in a unique index — which would let a person accumulate unlimited
-- null-version asks on one essay. coalesce to the nil uuid so the old
-- one-ask-per-person guarantee still holds for those.
drop index if exists public.essay_review_requests_live_idx;

create unique index essay_review_requests_live_version_idx
  on public.essay_review_requests
     (essay_id, requested_of, coalesce(draft_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'pending';

-- ---------- 2. a sign-off names the version it read ----------
alter table public.essay_reviews
  add column if not exists draft_id uuid references public.essay_drafts (id) on delete cascade;

-- The composite key has to allow a null draft_id (legacy rows), and a null
-- cannot sit in a primary key — so the PK becomes a surrogate and the real
-- constraint moves to a unique index. essay_reviews is in supabase_realtime, so
-- it MUST keep a primary key: without one, replica identity is unset and every
-- UPDATE/DELETE on the table errors out, which would break un-marking a review.
alter table public.essay_reviews
  add column if not exists id uuid not null default gen_random_uuid();

alter table public.essay_reviews drop constraint if exists essay_reviews_pkey;
alter table public.essay_reviews add constraint essay_reviews_pkey primary key (id);

create unique index essay_reviews_one_per_version
  on public.essay_reviews
     (essay_id, user_id, coalesce(draft_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- CLAUDE.md, "when a table names its parent twice, constrain the pair":
-- essay_reviews is authorised on essay_id (essay_reviews_insert →
-- essay_access(essay_id, 'comment')) and is now consumed on draft_id, so
-- without this a reviewer could stamp a row naming a version of a DIFFERENT
-- essay they can also reach. Same composite FK the other four essay children
-- got in 000056; essay_drafts(id, essay_id) is unique, and null draft_id rows
-- are exempt under MATCH SIMPLE, which is what the legacy rows need.
alter table public.essay_reviews
  add constraint essay_reviews_draft_matches_essay
  foreign key (draft_id, essay_id) references public.essay_drafts (id, essay_id)
  on delete cascade;

-- And the other half of the same rule: workspace_id was never pinned to the
-- essay's own workspace. essay_reviews_insert authorises on essay_access() and
-- says nothing about workspace_id, so the column was whatever the client sent —
-- and the client sent the ACTIVE workspace, not the essay's. A parent with two
-- students who opens child A's essay from a notification while the switcher is
-- still on child B stamped a row filed under B. review_queue() and
-- caseload_summary() both join essay_reviews on workspace_id, so the sign-off
-- landed in the wrong student's numbers. Reuse the trigger 000056 already
-- built for essay_versions / essay_review_requests.
drop trigger if exists essay_reviews_ws_matches_essay on public.essay_reviews;
create trigger essay_reviews_ws_matches_essay
  before insert or update on public.essay_reviews
  for each row execute function public.enforce_essay_workspace('essay_id');

-- ---------- 3. review_queue() follows the version ----------
-- Same signature, same columns, same SECURITY DEFINER gating, same two LOW-4
-- join constraints from 000029. What changes is which ask it reports and when a
-- sign-off retires an essay from the queue:
--
--   * `asked` now picks the OLDEST pending ask rather than the newest, and skips
--     any whose version the caller has already signed off. Asked to read v1 and
--     v3, you get v1; sign off v1 and the row becomes v3 instead of vanishing.
--     Oldest-first also matches the ORDER BY at the bottom, which has always
--     sorted the queue by `asked.created_at asc`.
--
--   * the staleness test is now against the version the row actually reports
--     (the requested one, else the essay's current one), not always the current
--     one. A stamp on the version in hand retires the row; a stamp older than
--     that version is stale and does not, exactly as before.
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
  -- The caller's oldest still-owed ask on each essay. An ask whose version the
  -- caller has already stamped is not owed, so it steps aside for the next one.
  asked as (
    select distinct on (r.essay_id) r.essay_id, r.created_at, r.note, r.draft_id
    from essay_review_requests r join mine on mine.ws = r.workspace_id
    where r.requested_of = auth.uid() and r.status = 'pending'
      and not exists (
        select 1
        from essay_reviews v join mine m2 on m2.ws = v.workspace_id
        where v.user_id = auth.uid()
          and v.essay_id = r.essay_id
          and (v.draft_id is null or v.draft_id is not distinct from r.draft_id)
      )
    order by r.essay_id, r.created_at asc, r.draft_id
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

-- A `create or replace` keeps the existing ACL, but state it anyway: CLAUDE.md's
-- standing rule is that a revoke statement is not evidence, the ACL is, and
-- restating both halves means this file alone describes the intended end state.
revoke execute on function public.review_queue() from public, anon;
grant execute on function public.review_queue() to authenticated;
