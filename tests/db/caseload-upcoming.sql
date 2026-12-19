-- #137 caseload_upcoming(): run with tests/db/run.sh tests/db/caseload-upcoming.sql
-- One row per open deadline (school round, requirement, scholarship) due in
-- the window, plus each workspace's first item after it; only workspaces the
-- caller belongs to, only modules they may view; refused to anon.
-- Dates are relative to current_date (fixture "today" = 2026-12-19, so +13 is
-- Jan 1, +16 is Jan 4, +44 is Feb 1). Synthetic @quadtest.dev users.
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
-- q returns one text value; PASS when it equals want.
create function t.eq(label text, q text, want text) returns void language plpgsql as $$
declare got text; msg text := '';
begin
  begin execute q into got; exception when others then msg := sqlerrm; end;
  insert into t.out(line) values ((case when msg = '' and got is not distinct from want then 'PASS ' else 'FAIL ' end)
    || label || '  [got ' || coalesce(got, 'null') || ', want ' || coalesce(want, 'null')
    || case when msg <> '' then ', ' || msg else '' end || ']');
end $$;
grant execute on function t.eq(text, text, text) to anon, authenticated;
create function t.as_user(uid text) returns void language sql as $$ select set_config('request.jwt.claim.sub', uid, false) $$;

-- Ben (B), Dev (D), Ana (A). Ortiz advises all three; Kim advises Ana only;
-- Pat is Ben's parent with schools and finance set to none; Zed is nobody's.
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000000b1','ben@quadtest.dev','{"name":"Ben Park","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000d2','dev@quadtest.dev','{"name":"Dev Shah","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000a1','ana@quadtest.dev','{"name":"Ana Lopez","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000c1','ortiz@quadtest.dev','{"name":"Mr Ortiz","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000c2','kim@quadtest.dev','{"name":"Ms Kim","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000d1','pat@quadtest.dev','{"name":"Pat Parent","age_attested":"true"}'),
 ('00000000-0000-0000-0000-0000000000e1','zed@quadtest.dev','{"name":"Zed Outsider","age_attested":"true"}');
insert into public.workspaces(id,name,owner_id) values
 ('11111111-1111-1111-1111-111111111111','Ben','00000000-0000-0000-0000-0000000000b1'),
 ('33333333-3333-3333-3333-333333333333','Dev','00000000-0000-0000-0000-0000000000d2'),
 ('22222222-2222-2222-2222-222222222222','Ana','00000000-0000-0000-0000-0000000000a1');
insert into public.workspace_members(workspace_id,user_id,role) values
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000b1','owner'),
 ('33333333-3333-3333-3333-333333333333','00000000-0000-0000-0000-0000000000d2','owner'),
 ('33333333-3333-3333-3333-333333333333','00000000-0000-0000-0000-0000000000c1','advisor'),
 ('22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000a1','owner'),
 ('22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000c1','advisor'),
 ('22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000c2','advisor') on conflict do nothing;
insert into public.workspace_members(workspace_id,user_id,role,perms) values
 -- Ben gave Ortiz finance view; on Dev, Ortiz keeps the advisor default (finance none).
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000c1','advisor','{"finance":"view"}'),
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-0000000000d1','supporter',
  '{"schools":"none","finance":"none","planning":"view"}') on conflict do nothing;

insert into public.list_schools(id,workspace_id,name,round,round_date,app_status) values
 -- Ben: two Jan 1 rounds; the considering one must sort second.
 ('bbbbbbbb-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','Tufts University','ed2',current_date + 13,'applying'),
 ('bbbbbbbb-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','Northeastern University','rd',current_date + 13,'considering'),
 ('bbbbbbbb-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','Brandeis University','rd',current_date + 5,'submitted'),
 ('bbbbbbbb-0000-0000-0000-000000000004','11111111-1111-1111-1111-111111111111','Bates College','rd',current_date - 1,'applying'),
 -- Dev: Emory + Vanderbilt on Jan 1, Rice on Jan 4 (first after the window), Duke later still.
 ('dddddddd-0000-0000-0000-000000000001','33333333-3333-3333-3333-333333333333','Emory University','ed2',current_date + 13,'applying'),
 ('dddddddd-0000-0000-0000-000000000002','33333333-3333-3333-3333-333333333333','Vanderbilt University','rd',current_date + 13,'applying'),
 ('dddddddd-0000-0000-0000-000000000003','33333333-3333-3333-3333-333333333333','Rice University','rd',current_date + 16,'applying'),
 ('dddddddd-0000-0000-0000-000000000004','33333333-3333-3333-3333-333333333333','Duke University','rd',current_date + 20,'applying'),
 -- Ana: BU on Jan 4, Michigan on Feb 1, a decided school today.
 ('aaaaaaaa-0000-0000-0000-000000000001','22222222-2222-2222-2222-222222222222','Boston University','rd',current_date + 16,'applying'),
 ('aaaaaaaa-0000-0000-0000-000000000002','22222222-2222-2222-2222-222222222222','University of Michigan','rd',current_date + 44,'applying'),
 ('aaaaaaaa-0000-0000-0000-000000000003','22222222-2222-2222-2222-222222222222','Yale University','rd',current_date,'decided');
insert into public.requirements(workspace_id,list_school_id,title,status,due_date) values
 ('11111111-1111-1111-1111-111111111111','bbbbbbbb-0000-0000-0000-000000000001','Tufts supplement','todo',current_date),
 ('11111111-1111-1111-1111-111111111111','bbbbbbbb-0000-0000-0000-000000000001','Tufts transcript','done',current_date + 2),
 ('11111111-1111-1111-1111-111111111111','bbbbbbbb-0000-0000-0000-000000000001','Tufts portfolio','na',current_date + 3),
 ('11111111-1111-1111-1111-111111111111','bbbbbbbb-0000-0000-0000-000000000001','Tufts interview','in_progress',current_date + 15);
insert into public.scholarships(workspace_id,name,status,deadline) values
 ('11111111-1111-1111-1111-111111111111','Rotary award','applying',current_date + 7),
 ('11111111-1111-1111-1111-111111111111','Elks award','submitted',current_date + 8),
 ('11111111-1111-1111-1111-111111111111','Lions award','won',current_date + 9),
 ('33333333-3333-3333-3333-333333333333','Dev scholarship','applying',current_date + 1);

\set B '\'11111111-1111-1111-1111-111111111111\''
\set D '\'33333333-3333-3333-3333-333333333333\''
\set A '\'22222222-2222-2222-2222-222222222222\''
-- Title list for one workspace, in the function's own order.
create function t.titles(ws uuid, days int default 14) returns text language plpgsql as $$
begin
  return (select coalesce(string_agg(title || '@' || (due - current_date) || ':' || kind || case when considering then ':c' else '' end, ', ' order by n), '')
  from (select u.*, row_number() over () as n from public.caseload_upcoming(days) u) u where u.workspace_id = ws);
end $$;
grant execute on function t.titles(uuid, int) to anon, authenticated;

-- ===== 1. Ortiz: every Jan 1 round is its own row; the tie puts considering last =====
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.eq('1 Ben: today''s requirement, scholarship, both Jan 1 rounds (Tufts before Northeastern), the day-15 requirement',
  format('select t.titles(%L)', :B),
  'Tufts supplement@0:requirement, Rotary award@7:scholarship, Tufts University deadline@13:round, Northeastern University deadline@13:round:c, Tufts interview@15:requirement');
select t.eq('1 Dev: Emory and Vanderbilt on Jan 1, then Rice as the first item after the window (not Duke)',
  format('select t.titles(%L)', :D),
  'Emory University deadline@13:round, Vanderbilt University deadline@13:round, Rice University deadline@16:round');
select t.eq('1 Ana: only BU, her first item after the window (not Michigan, not decided Yale)',
  format('select t.titles(%L)', :A),
  'Boston University deadline@16:round');
select t.eq('1 whole result is ordered by date', $q$
  select (array_agg(due order by n) = array_agg(due order by due, n))::text
  from (select u.*, row_number() over () as n from public.caseload_upcoming() u) u$q$, 'true');
select t.eq('1 nothing submitted, decided, done, n/a, won or past', $q$
  select count(*)::text from public.caseload_upcoming()
  where title in ('Brandeis University deadline','Bates College deadline','Yale University deadline',
                  'Tufts transcript','Tufts portfolio','Elks award','Lions award')$q$, '0');
select t.eq('1 advisor default finance none: Dev''s scholarship is not returned', $q$
  select count(*)::text from public.caseload_upcoming() where title = 'Dev scholarship'$q$, '0');
-- ===== 2. p_days is clamped =====
select t.eq('2 p_days 0: window is today and tomorrow, then Ben''s first item after (Rotary at +7)',
  format('select t.titles(%L, 0)', :B), 'Tufts supplement@0:requirement, Rotary award@7:scholarship');
select t.eq('2 p_days -5 behaves as 0',
  format('select t.titles(%L, -5)', :B), 'Tufts supplement@0:requirement, Rotary award@7:scholarship');
select t.eq('2 p_days 1000 is capped at 60 (Michigan at +44 is inside)', $q$
  select count(*)::text from public.caseload_upcoming(1000) where title = 'University of Michigan deadline'$q$, '1');
reset role;

-- ===== 3. Kim advises Ana only: nothing of Ben's or Dev's =====
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c2');
select t.eq('3 counselor without Ben''s workspace: zero rows for Ben', format('select count(*)::text from public.caseload_upcoming() where workspace_id = %L', :B), '0');
select t.eq('3 counselor without Dev''s workspace: zero rows for Dev', format('select count(*)::text from public.caseload_upcoming() where workspace_id = %L', :D), '0');
select t.eq('3 Kim still sees Ana''s BU', format('select t.titles(%L)', :A), 'Boston University deadline@16:round');
reset role;

-- ===== 4. Zed is nobody's: nothing at all =====
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000e1');
select t.eq('4 non-member: zero rows', 'select count(*)::text from public.caseload_upcoming()', '0');
reset role;

-- ===== 5. Pat (schools none, finance none, planning view): requirements only =====
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000d1');
select t.eq('5 schools none: no round rows', 'select count(*)::text from public.caseload_upcoming() where kind = ''round''', '0');
select t.eq('5 finance none: no scholarship rows', 'select count(*)::text from public.caseload_upcoming() where kind = ''scholarship''', '0');
select t.eq('5 planning view: the open requirements', format('select t.titles(%L)', :B),
  'Tufts supplement@0:requirement, Tufts interview@15:requirement');
reset role;

-- ===== 6. A counselor removed from Ben's workspace sees none of Ben's =====
delete from public.workspace_members where user_id = '00000000-0000-0000-0000-0000000000c1'
  and workspace_id = '11111111-1111-1111-1111-111111111111';
set role authenticated; select t.as_user('00000000-0000-0000-0000-0000000000c1');
select t.eq('6 former counselor: zero rows for Ben', format('select count(*)::text from public.caseload_upcoming() where workspace_id = %L', :B), '0');
reset role;

-- ===== 7. anon =====
set role anon;
select t.chk('7 anon cannot execute', $q$select * from public.caseload_upcoming()$q$, false, 'permission denied');
reset role;

select line from t.out order by n;
