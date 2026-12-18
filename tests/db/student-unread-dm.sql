-- #129 student_unread_dm_counts(): run with tests/db/run.sh tests/db/student-unread-dm.sql
-- Only unread messages the STUDENT (workspace owner) sent the caller in their
-- direct thread count. Group chat, parent DMs, the caller's own messages and
-- former members give 0 / no row. Synthetic @quadtest.dev users.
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
-- The count for workspace ws as the current caller (0 when there is no row).
-- rows = how many rows the call returned for ws (0 or 1), to tell "no row" apart.
create function t.want(label text, ws uuid, want int) returns void language plpgsql as $$
declare got int; rows int; msg text := '';
begin
  begin
    select coalesce(sum(unread), 0), count(*) into got, rows from public.student_unread_dm_counts() where workspace_id = ws;
  exception when others then msg := sqlerrm; end;
  insert into t.out(line) values ((case when msg = '' and got = want and (want > 0 or rows = 0) then 'PASS ' else 'FAIL ' end)
    || label || '  [got ' || coalesce(got::text, 'null') || ' in ' || coalesce(rows::text, '?') || ' row(s), want ' || want
    || case when msg <> '' then ', ' || msg else '' end || ']');
end $$;
grant execute on function t.want(text, uuid, int) to anon, authenticated;

-- Ben's workspace (B) and Ana's workspace (A); Mr Ortiz advises both, Pat is Ben's parent.
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000000b1','ben@quadtest.dev','{"name":"Ben Student","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000a1','ana@quadtest.dev','{"name":"Ana Student","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000c1','ortiz@quadtest.dev','{"name":"Mr Ortiz","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000d1','pat@quadtest.dev','{"name":"Pat Parent","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000e1','zed@quadtest.dev','{"name":"Zed Outsider","age_attested":"true"}');
insert into public.workspaces(id,name,owner_id) values
 ('11111111-1111-1111-1111-111111111111','Ben','00000000-0000-0000-0000-0000000000b1'),
 ('22222222-2222-2222-2222-222222222222','Ana','00000000-0000-0000-0000-0000000000a1');
insert into public.workspace_members(workspace_id,user_id,role) values
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','owner'),
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000c1','advisor'),
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000d1','supporter'),
 ('22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000a1','owner'),
 ('22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000c1','advisor') on conflict do nothing;
insert into public.conversations(id,workspace_id,kind,dm_key) values
 -- Ben's family group, Ben<->Pat DM, Ben<->Ortiz DM, Pat<->Ortiz DM, Ana's group
 ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','group',null),
 ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','direct',
  '00000000-0000-0000-0000-0000000000b1:00000000-0000-0000-0000-0000000000d1'),
 ('aaaaaaaa-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','direct',
  '00000000-0000-0000-0000-0000000000b1:00000000-0000-0000-0000-0000000000c1'),
 ('aaaaaaaa-0000-0000-0000-000000000004','11111111-1111-1111-1111-111111111111','direct',
  '00000000-0000-0000-0000-0000000000c1:00000000-0000-0000-0000-0000000000d1'),
 ('aaaaaaaa-0000-0000-0000-000000000005','22222222-2222-2222-2222-222222222222','group',null);
insert into public.conversation_participants(conversation_id,workspace_id,user_id) values
 ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1'),
 ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000d1'),
 ('aaaaaaaa-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1'),
 ('aaaaaaaa-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000c1'),
 ('aaaaaaaa-0000-0000-0000-000000000004','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000c1'),
 ('aaaaaaaa-0000-0000-0000-000000000004','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000d1');

create function t.as_user(uid text) returns void language sql as $$ select set_config('request.jwt.claim.sub', uid, false) $$;
\set B '\'11111111-1111-1111-1111-111111111111\''
\set A '\'22222222-2222-2222-2222-222222222222\''

-- ===== 1. Nothing posted yet =====
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('1 counselor: nothing posted -> no row', :B, 0);
reset role;

-- ===== 2. Family-group chatter (Ben and Pat in Ben's group, Ana in hers) =====
insert into public.chat_messages(conversation_id,workspace_id,author_id,body,created_at) values
 ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','group from Ben','2026-12-18 09:00+00'),
 ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000d1','group from Pat','2026-12-18 09:01+00'),
 ('aaaaaaaa-0000-0000-0000-000000000005','22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000a1','group from Ana','2026-12-18 09:02+00');
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('2 counselor: a family-group message from the student gives 0', :B, 0);
select t.want('2 counselor: Ana''s group chatter gives 0 (no row for Ana)', :A, 0);
reset role;

-- ===== 3. Ben writes to Pat in their DM; Pat writes to Ortiz in theirs =====
insert into public.chat_messages(conversation_id,workspace_id,author_id,body,created_at) values
 ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','dm to Pat','2026-12-18 10:00+00'),
 ('aaaaaaaa-0000-0000-0000-000000000004','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000d1','parent dm to Ortiz','2026-12-18 10:01+00');
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('3 counselor: a student<->parent DM gives 0', :B, 0);
select t.want('3 counselor: a parent''s DM to the counselor gives 0', :B, 0);
select t.as_user('00000000-0000-0000-0000-0000000000d1');
select t.want('3 parent: Ben''s DM to the parent counts for the parent only', :B, 1);
reset role;

-- ===== 4. One unread DM from Ben to Ortiz =====
insert into public.chat_messages(conversation_id,workspace_id,author_id,body,created_at) values
 ('aaaaaaaa-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','question for you','2026-12-18 11:00+00');
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('4 counselor: one unread DM from the student gives 1', :B, 1);
select t.want('4 counselor: still nothing for Ana', :A, 0);
select t.as_user('00000000-0000-0000-0000-0000000000e1');
select t.want('4 non-member: no row', :B, 0);
reset role;

-- ===== 5. The counselor's own reply in the DM does not count =====
insert into public.chat_messages(conversation_id,workspace_id,author_id,body,created_at) values
 ('aaaaaaaa-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000c1','reply','2026-12-18 11:05+00');
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('5 counselor: own message in the DM gives 0 extra', :B, 1);
-- ===== 6. Reading the DM (chat_reads upsert, as the app does) clears it =====
insert into public.chat_reads(conversation_id,workspace_id,user_id,last_read_at) values
 ('aaaaaaaa-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000c1','2026-12-18 11:10+00')
 on conflict (conversation_id,user_id) do update set last_read_at = excluded.last_read_at;
select t.want('6 counselor: after the read marker passes it -> 0', :B, 0);
reset role;

-- ===== 7. Another user's read marker never counts for the caller =====
insert into public.chat_messages(conversation_id,workspace_id,author_id,body,created_at) values
 ('aaaaaaaa-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','one more','2026-12-18 12:00+00'),
 ('aaaaaaaa-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','and another','2026-12-18 12:01+00');
insert into public.chat_reads(conversation_id,workspace_id,user_id,last_read_at) values
 ('aaaaaaaa-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','2026-12-18 13:00+00')
 on conflict (conversation_id,user_id) do update set last_read_at = excluded.last_read_at;
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('7 counselor: two new DMs after the marker -> 2 (Ben''s own marker ignored)', :B, 2);
reset role;

-- ===== 8. anon =====
set role anon;
select t.chk('8 anon cannot execute', $q$select * from public.student_unread_dm_counts()$q$, false, 'permission denied');
reset role;

-- ===== 9. A counselor removed from the workspace sees nothing =====
delete from public.workspace_members where user_id = '00000000-0000-0000-0000-0000000000c1'
  and workspace_id = '11111111-1111-1111-1111-111111111111';
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.want('9 former counselor (still a DM participant): no row', :B, 0);
reset role;

select line from t.out order by n;
