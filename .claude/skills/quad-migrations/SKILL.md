---
name: quad-migrations
description: How to write a Supabase migration the release tool will apply - the vetter's exact allow and deny rules, Quad's row-level-security conventions, one file per change, and what to do when a data fix can't be a migration. Load it before planning, building or reviewing anything under supabase/.
---

# Migrations Quad can ship

The release tool vets every migration twice before it touches production, and refuses the whole release if either
says no: a text vetter (`company/harness/src/migrations.ts`) and then a run on a throwaway copy of main's database
(`company/harness/src/sandbox.ts`) that compares the catalog before and after. The rule behind both: **a migration may
add things and may only narrow access; nothing in it may change existing data or structure, or run while it is
applied.** Nobody can override a refusal, so a plan or build that needs a refused statement is dead on arrival.
Decide it is vetter-safe at plan time, not at release.

## Don't copy main's old migrations

Nearly every file in `supabase/migrations/` was written before the vetter and would be refused today (67 of 69 on
2026-12-11: `drop … if exists`, `create table if not exists`, `do $$` blocks, user trigger functions, `create or
replace` of existing functions, `alter function`). Two pass and are good models:
`20260802000056_workspace_dictionary.sql` (a new table with its policies) and
`20260730000051_list_school_in_state_cost.sql` (a column added to an existing table).

## One file per change

- Exactly one new file directly in `supabase/migrations/`, named `<version>_<what>.sql`, with a version newer than the
  newest on `main` (the current style is the date plus a sequence: `20261112000069_…`). The release refuses two
  pending files ("a second file that fails after the first applied would leave production ahead of main") and a
  version that is not newer than main's.
- After `git merge origin/main`, run `ls supabase/migrations | tail -1`. If main gained a newer one, rename yours.
- Nothing under `supabase/` may be a link.

## What the text vetter allows

Each statement must start with one of: `create table`, `create [unique] index`, `create [or replace] view`,
`create type`, `create sequence`, `create policy`, `create trigger`, `create [or replace] function`, `alter table`,
`alter publication supabase_realtime add table`, `comment on`, `grant`, `revoke`. So no `do`, `drop`, `update`,
`insert`, `delete`, `alter function`, `alter policy`, `set`.

Refused anywhere in the file, bodies included: `drop`, `rename`, `disable`, `execute`, `inherits`, `dblink…`,
`set_config`, `pg_read_…`, `pg_terminate_backend`, `lo_…`, `http_…`, `ts_rewrite`, `ts_stat`, `…_to_xml`; the schemas
`net`, `vault`, `pgsodium`, `cron`, `supabase_functions`, `extensions`, `graphql`, `realtime`, `supabase_migrations`,
`http`; and any use of the `auth` or `storage` schemas except `auth.uid()`, `auth.jwt()`, `auth.role()`,
`auth.email()` and `references auth.users`. `U&'…'` escapes are refused.

**Writes** (`insert`, `update`, `delete`, `merge`, `truncate`) are refused in any statement. The one place they may
appear is the body of a plain (security invoker) function, which runs later as its caller under row-level security;
such a function may not be used by any column default, index, policy, view or trigger.

**New objects:**
- `create table` lists its columns (no `as select`, `like`, `partition of`, no `if not exists`). Defaults, checks and
  generated columns use built-ins only (`now()`, `gen_random_uuid()`, `length()`, `lower()`, `coalesce()`…).
- Every new table needs `alter table … enable row level security` and at least one permissive `create policy` on it
  in the same change.
- `create or replace` only for a function or view this same change created earlier. Otherwise plain `create`.
- Views need `with (security_invoker = true)`.
- Functions are `language sql` or `plpgsql`. A `security definer` function may only read, may call only built-ins
  and `auth.*`, must be followed by `revoke execute on function public.f(<arg types>) from public, anon;`, and may not
  be granted to anyone. Prefer a security invoker function.
- Triggers only on tables this change creates, and only with built-in trigger functions
  (`suppress_redundant_updates_trigger`, `tsvector_update_trigger`, `tsvector_update_trigger_column`). Set values
  such as `updated_at` from the app.
- `grant`/`revoke` and `alter publication supabase_realtime add table` only on objects this change creates.
- `create type` only `as enum (…)` or a composite `as (…)`. `comment on … is '<plain string>'`.

**Existing tables:**
- `alter table … add column` only. `not null` needs a default. No `check` or `generated`. No volatile default
  (`gen_random_uuid()`, `nextval`, `serial`, `random()`): add it without a default (a constant or `now()` is fine).
  A reference may not be `on delete cascade` or `set default`; use `set null`, `restrict` or `no action`.
- `create index` is fine (built-in expressions only).
- New policies must be `as restrictive`, may call only `auth.uid()`, `auth.jwt()`, `auth.role()`, `now()`,
  `current_setting()`, and refer to the table's own columns by name: no `select`, no dotted names. Write
  `auth.uid()`, not `(select auth.uid())`, here.
- No triggers, no `enable row level security` (it could lock everyone out), no grants or revokes.

The sandbox then checks effects: nothing that existed may change, a policy on an existing table may read no other
table, new tables have row-level security and a policy, and no new security definer function is executable by
`public` or `anon`.

## Quad's row-level-security conventions

From `20260802000056_workspace_dictionary.sql` and `20260729000046_notification_prefs.sql`:
- A comment at the top saying why the change exists and why each policy is shaped the way it is.
- One policy per operation, named `<table>_<operation>`.
- Workspace data gates on the module helpers: `can_view(workspace_id, '<module>')` to read, `can_edit` or
  `can_comment` to write, `is_owner(workspace_id)` for owner-only. Attribution is pinned on insert
  (`added_by = auth.uid()`), so nobody can write a row in someone else's name.
- A row that belongs to one person: `user_id = auth.uid()` in `using` and in `with check` on update, so a row can't be
  moved to someone else.
- Leave out an operation the feature doesn't need (the dictionary has no update policy, so rows can't be re-homed).
- Index every foreign key and every column a policy filters on.

A vetter-safe new table (checked against the text vetter on 2026-12-11):

```sql
create table public.essay_goals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  essay_id uuid not null references public.essays (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  goal text not null check (length(goal) between 1 and 200),
  created_at timestamptz not null default now()
);
create index essay_goals_workspace_idx on public.essay_goals (workspace_id);
create index essay_goals_essay_idx on public.essay_goals (essay_id);
alter table public.essay_goals enable row level security;
create policy essay_goals_select on public.essay_goals for select using (can_view(workspace_id, 'essays'));
create policy essay_goals_insert on public.essay_goals for insert
  with check (can_edit(workspace_id, 'essays') and created_by = (select auth.uid()));
create policy essay_goals_update on public.essay_goals for update
  using (can_edit(workspace_id, 'essays')) with check (can_edit(workspace_id, 'essays'));
create policy essay_goals_delete on public.essay_goals for delete using (can_edit(workspace_id, 'essays'));
```

Keep `src/lib/types.ts` in step with any new table or column.

## Data fixes: when a migration can't do it

There is **no route today** for changing existing rows in production. Both vetters refuse writes, and nobody in the
company can touch the live database. Item #23 (pull request #17) shipped a `do $$ … update public.invites set
revoked = true …` block and was refused ("do $body$ is not one of the allowed forms"); item #15's `drop policy if
exists` was refused the same way. Say this honestly in the plan, before anyone builds. What you can do instead:

1. **Narrow access** with a restrictive policy on the table's own columns (for example
   `create policy invites_after_fix on public.invites as restrictive for select to authenticated using (created_at >= '2026-12-11');`
   passes). It hides or refuses bad rows without changing them. Check what it also hides from honest users.
2. **Fix forward in the app**: add a nullable column, and let the app (or a security invoker function it calls under
   row-level security) correct rows when their owners next act.
3. **Neither works**: post on the item that the fix needs a data change the company can't make, so the CEO can park it
   with that reason. Don't open a change the release tool will refuse.

## Testing a migration

Apply it to the local database and run the specs (see `quad-testing`, section 3), or use `tests/db/run.sh` if it is
on `main`. Show the test fails without the migration and passes with it.
