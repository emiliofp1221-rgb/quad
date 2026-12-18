-- #101 student_last_chat_at(): run with tests/db/run.sh tests/db/student-last-chat.sql
-- The student's own chat messages count toward "last seen", but only those in a
-- conversation the calling adult can read. Synthetic @quadtest.dev users.
-- Without the migration every check fails (the function does not exist).
\set ON_ERROR_STOP 1
\pset tuples_only on
create schema t; grant usage on schema t to anon, authenticated;
create table t.out (n serial, line text); grant insert, select on t.out to anon, authenticated; grant usage on sequence t.out_n_seq to anon, authenticated;
create function t.chk(label text, q text, want_ok boolean, why text default null) returns void language plpgsql as $$
declare ok boolean := true; msg text := '';
begin
  begin execute q; exception when others then ok := false; msg := sqlerrm; end;
  insert into t.out(line) values ((case when ok = want_ok and (ok or why is null or msg ilike '%' || why || '%') then 'PASS ' else 'FAIL ' end) || label || case when msg <> '' then '  [' || msg || ']' else '' end);
end $$;
grant execute on function t.chk(text,text,boolean,text) to anon, authenticated;
-- What the function returns for workspace W, as the current caller (null = no row).
create function t.seen() returns timestamptz language sql as $$
  select last_chat_at from public.student_last_chat_at() where workspace_id = '11111111-1111-1111-1111-111111111111' $$;
grant execute on function t.seen() to anon, authenticated;
create function t.want(label text, want timestamptz) returns void language plpgsql as $$
declare got timestamptz; msg text := '';
begin
  begin got := t.seen(); exception when others then msg := sqlerrm; end;
  insert into t.out(line) values ((case when msg = '' and got is not distinct from want then 'PASS ' else 'FAIL ' end)
    || label || '  [got ' || coalesce(got::text, 'null') || ', want ' || coalesce(want::text, 'null') || case when msg <> '' then ', ' || msg else '' end || ']');
end $$;
grant execute on function t.want(text, timestamptz) to anon, authenticated;

insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000000b1','ben@quadtest.dev','{"name":"Ben Student","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000c1','ortiz@quadtest.dev','{"name":"Mr Ortiz","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000d1','pat@quadtest.dev','{"name":"Pat Parent","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000e1','zed@quadtest.dev','{"name":"Zed Outsider","age_attested":"true"}');
insert into public.workspaces(id,name,owner_id) values
 ('11111111-1111-1111-1111-111111111111','Ben','00000000-0000-0000-0000-0000000000b1');
insert into public.workspace_members(workspace_id,user_id,role) values
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','owner'),
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000c1','advisor'),
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000d1','supporter') on conflict do nothing;
insert into public.conversations(id,workspace_id,kind,dm_key) values
 ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','group',null),
 ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','direct',
  '00000000-0000-0000-0000-0000000000b1:00000000-0000-0000-0000-0000000000d1');
insert into public.conversation_participants(conversation_id,workspace_id,user_id) values
 ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1'),
 ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000d1');

create function t.as_user(uid text) returns void language sql as $$ select set_config('request.jwt.claim.sub', uid, false) $$;

-- ===== 1. Nothing posted yet =====
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('1 counselor: no chat yet -> null', null);
reset role;

-- ===== 2. Ben posts ONLY in the direct thread with Pat (counselor not in it) =====
insert into public.chat_messages(conversation_id,workspace_id,author_id,body,created_at) values
 ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','dm to Pat','2026-12-18 10:00+00');
set role authenticated;
select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('2 counselor: Ben''s DM with Pat does not count (no access) -> null', null);
select t.as_user('00000000-0000-0000-0000-0000000000d1');
select t.want('2 parent in that DM: it counts', '2026-12-18 10:00+00');
reset role;

-- ===== 3. Ben posts in the team chat, EARLIER than the DM =====
insert into public.chat_messages(conversation_id,workspace_id,author_id,body,created_at) values
 ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','rec letter by Friday?','2026-12-18 09:00+00');
set role authenticated;
select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('3 counselor: team-chat message counts; the later DM still does not', '2026-12-18 09:00+00');
select t.as_user('00000000-0000-0000-0000-0000000000d1');
select t.want('3 parent: the later of the two it can read', '2026-12-18 10:00+00');
reset role;

-- ===== 4. Adults' own messages never count as the student's =====
insert into public.chat_messages(conversation_id,workspace_id,author_id,body,created_at) values
 ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000c1','sure','2026-12-18 11:00+00'),
 ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000d1','hi','2026-12-18 12:00+00');
set role authenticated;
select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('4 counselor: own reply does not move Ben''s time', '2026-12-18 09:00+00');
select t.as_user('00000000-0000-0000-0000-0000000000d1');
select t.want('4 parent: own reply does not move Ben''s time', '2026-12-18 10:00+00');

-- ===== 5. Outsiders and anon =====
select t.as_user('00000000-0000-0000-0000-0000000000e1');
select t.want('5 non-member: no row', null);
reset role;
set role anon;
select t.chk('5 anon cannot execute', $q$select * from public.student_last_chat_at()$q$, false, 'permission denied');
reset role;

-- ===== 6. A counselor who leaves the workspace stops seeing the team chat =====
delete from public.workspace_members where user_id = '00000000-0000-0000-0000-0000000000c1';
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('6 former counselor: no row', null);
reset role;

select line from t.out order by n;
