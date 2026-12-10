-- Retire the developer persona switch.
--
-- The flask toggle (dev_set_role + the developer_emails allowlist, migrations
-- 000011/000012, extended in 000014) existed so a single allowlisted login could
-- view Quad as each persona without keeping four real accounts alive. Now that
-- there is a permanent, separate account per persona (Student/Parent/Counselor/
-- Other/Observer on @quad.demo), the toggle is obsolete: switch personas by
-- signing in as the account you want to see.
--
-- Nothing else references these — dev_set_role() was called only by the (now
-- deleted) DevRoleToggle client, is_developer() only by dev_set_role(), and
-- developer_emails() only by is_developer(). No RLS policy depends on any of
-- them, so dropping is clean. The dev@quadtest.dev auth user is deleted out of
-- band (it lives in auth, not the app schema).

drop function if exists public.dev_set_role(uuid, text);
drop function if exists public.is_developer();
drop function if exists public.developer_emails();
