-- Re-close the function ACL that migration 000048 reopened.
--
-- 000048 had to `drop function` + `create function` to add columns to
-- caseload_summary's `returns table` signature, and it re-stated
-- `grant execute ... to authenticated`. That was necessary but not sufficient:
-- the recreated function came back with PostgreSQL's built-in default of
-- **EXECUTE TO PUBLIC**, which `anon` inherits. `scripts/smoke-grants.mjs`
-- caught it immediately — "FAIL anon reached caseload_summary".
--
-- Impact was limited, and only by luck of the function's shape: caseload_summary
-- starts from `workspace_members where user_id = auth.uid()`, and for anon
-- `auth.uid()` is NULL, so the membership CTE is empty and the call returned 0
-- rows. Verified live with the bundled publishable key before this fix. It was a
-- broken invariant, not a disclosure — but it is the exact shape of CRIT-1
-- (2026-07-29), where a definer function reachable unauthenticated *did* write a
-- `workspace_members` row, so it does not get to stand.
--
-- The lesson worth keeping, because it contradicts what the schema looked like it
-- guaranteed: **000037's `alter default privileges ... revoke execute on
-- functions from public/anon` did NOT protect this function.** Default
-- privileges apply per creating-role and evidently did not cover the role
-- `supabase db push` used here. So an explicit `revoke` is mandatory on every
-- new OR recreated function, exactly as CRIT-1 concluded: a revoke statement is
-- not evidence, and neither is a default-privileges statement — the ACL is.
-- Re-run smoke-grants after ANY migration that creates or recreates a function.

revoke execute on function public.caseload_summary() from public, anon;

-- Belt and braces: `review_queue()` is the sibling aggregate RPC and was NOT
-- recreated by 000048, so it should still be closed. Restating the revoke is
-- idempotent and cheap, and means this migration leaves both cross-workspace
-- definer RPCs in a known state rather than an assumed one.
revoke execute on function public.review_queue() from public, anon;

-- The legitimate caller keeps its grant (000048 set this; restated so this file
-- alone describes the intended end state).
grant execute on function public.caseload_summary() to authenticated;
grant execute on function public.review_queue() to authenticated;
