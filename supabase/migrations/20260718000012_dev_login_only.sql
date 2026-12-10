-- Narrow the developer allowlist to the developer login alone.
--
-- 000011 shipped with Emilio's personal address alongside dev@quadtest.dev, so
-- the persona toggle appeared on his everyday account. The ask was a SEPARATE
-- developer login — the point of one is that the tool is somewhere you have to
-- deliberately go, not something riding along in the account you use for real
-- work, where a stray click silently demotes you in your own workspace.
--
-- Mirrored by DEVELOPER_EMAILS in src/lib/dev.ts.

create or replace function public.developer_emails()
returns text[]
language sql
immutable
as $$
  select array['dev@quadtest.dev'];
$$;
