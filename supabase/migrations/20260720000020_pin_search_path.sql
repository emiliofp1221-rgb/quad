-- Pin search_path on the three utility functions that were still missing it, so
-- every function in the schema shares the same search-path-hijack guard. These
-- don't read user tables (default_perm is a pure role/module lookup,
-- comment_module maps an entity string, set_updated_at stamps a timestamp), so
-- this is discipline/linter hygiene rather than a fix for an active hole.
-- Security audit finding L-2 (2026-07-20).
alter function public.default_perm(text, text) set search_path = public;
alter function public.comment_module(text) set search_path = public;
alter function public.set_updated_at() set search_path = public;
