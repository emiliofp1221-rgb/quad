-- #15 invite forgery: run with tests/db/run.sh tests/db/invite-forgery.sql
-- Mirrors tests/invite-forgery.spec.ts against a plain Postgres. Synthetic @quadtest.dev users.
\set ON_ERROR_STOP 1
\pset tuples_only on
create schema t; grant usage on schema t to anon, authenticated;
create table t.out (n serial, line text); grant insert, select on t.out to anon, authenticated; grant usage on sequence t.out_n_seq to anon, authenticated;
-- A refusal passes only if its error contains `why` (when given), so a typo or
-- an unrelated error (unique key, foreign key) can't pass as a refusal.
create function t.chk(label text, q text, want_ok boolean, why text default null) returns void language plpgsql as $$
declare ok boolean := true; msg text := '';
begin
  begin execute q; exception when others then ok := false; msg := sqlerrm; end;
  insert into t.out(line) values ((case when ok = want_ok and (ok or why is null or msg ilike '%' || why || '%') then 'PASS ' else 'FAIL ' end) || label || case when msg <> '' then '  [' || msg || ']' else '' end);
end $$;
grant execute on function t.chk(text,text,boolean,text) to anon, authenticated;
-- people (handle_new_user makes profiles)
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a','owner@quadtest.dev','{"name":"Olive Owner","age_attested":"true"}'),
 ('00000000-0000-0000-0000-00000000000b','victim@quadtest.dev','{"name":"Vera Counselor","age_attested":"true"}'),
 ('00000000-0000-0000-0000-00000000000c','joiner@quadtest.dev','{"name":"Jo Student","age_attested":"true"}'),
 ('00000000-0000-0000-0000-00000000000d','late@quadtest.dev','{"name":"Lee Late","age_attested":"true"}');
insert into public.workspaces(id,name,owner_id) values
 ('11111111-1111-1111-1111-111111111111','Lincoln High Counseling','00000000-0000-0000-0000-00000000000a'),
 ('22222222-2222-2222-2222-222222222222','Owner Side Project','00000000-0000-0000-0000-00000000000a'),
 ('33333333-3333-3333-3333-333333333333','Vera Real Workspace','00000000-0000-0000-0000-00000000000b');
insert into public.workspace_members(workspace_id,user_id,role) values
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','owner'),
 ('22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-00000000000a','owner'),
 ('33333333-3333-3333-3333-333333333333','00000000-0000-0000-0000-00000000000b','owner') on conflict do nothing;

-- ===== as the owner =====
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
select t.chk('1 forged created_by (victim) refused',
 $q$insert into public.invites(workspace_id,created_by,role) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000b','viewer')$q$, false, 'row-level security');
select t.chk('1 insert into a workspace the caller does not own refused', $q$insert into public.invites(workspace_id,created_by,role) values ('33333333-3333-3333-3333-333333333333','00000000-0000-0000-0000-00000000000a','viewer')$q$, false, 'row-level security');
select t.chk('4 insert setting code refused', $q$insert into public.invites(workspace_id,created_by,role,code) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer','ABCDEF')$q$, false, 'row-level security');
select t.chk('4 insert setting code_expires_at refused', $q$insert into public.invites(workspace_id,created_by,role,code_expires_at) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer','2099-01-01')$q$, false, 'row-level security');
select t.chk('4 insert setting use_count refused', $q$insert into public.invites(workspace_id,created_by,role,use_count) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer',-100)$q$, false, 'row-level security');
select t.chk('4 insert with revoked = true refused', $q$insert into public.invites(workspace_id,created_by,role,revoked) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer',true)$q$, false, 'row-level security');
select t.chk('4 insert with expires_at a year out refused', $q$insert into public.invites(workspace_id,created_by,role,expires_at) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer',now() + interval '1 year')$q$, false, 'row-level security');
select t.chk('5 honest link invite (role,label,max_uses) works + returns row', $q$insert into public.invites(workspace_id,created_by,role,label,max_uses) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','advisor','Mom',3) returning id$q$, true);
select t.chk('5 owner lists invites', $q$do $d$ begin if (select count(*) from public.invites) <> 1 then raise exception 'saw %', (select count(*) from public.invites); end if; end $d$$q$, true);
select t.chk('3 update alone: created_by refused', $q$update public.invites set created_by='00000000-0000-0000-0000-00000000000b'$q$, false, 'row-level security');
select t.chk('3 update alone: workspace_id refused', $q$update public.invites set workspace_id='22222222-2222-2222-2222-222222222222'$q$, false, 'row-level security');
select t.chk('3 update alone: code refused', $q$update public.invites set code='ZZZZZZ'$q$, false, 'row-level security');
select t.chk('3 update alone: code_expires_at refused', $q$update public.invites set code_expires_at='2099-01-01'$q$, false, 'row-level security');
select t.chk('3 update alone: use_count refused', $q$update public.invites set use_count=0$q$, false, 'row-level security');
select t.chk('3 update alone: max_uses refused', $q$update public.invites set max_uses=1000$q$, false, 'row-level security');
select t.chk('5 revoke (update revoked) works', $q$do $d$ declare n int; begin update public.invites set revoked=true where label='Mom'; get diagnostics n = row_count; if n <> 1 then raise exception 'updated %', n; end if; end $d$$q$, true);
select t.chk('7 un-revoke (revoked = false) refused', $q$update public.invites set revoked=false where label='Mom'$q$, false, 'row-level security');
select t.chk('7 still revoked after the refused un-revoke', $q$do $d$ begin if not (select revoked from public.invites where label='Mom') then raise exception 'un-revoked'; end if; end $d$$q$, true);
-- done 3, second half: each column edit sent WITH revoked = true succeeds but leaves a dead invite
insert into public.invites(workspace_id,created_by,role,label,max_uses)
 select '11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer','dead-'||c,5 from unnest(array['created_by','workspace_id','code','code_expires_at','use_count','max_uses']) c;
select t.chk('3 dead: created_by + revoked', $q$update public.invites set created_by='00000000-0000-0000-0000-00000000000b', revoked=true where label='dead-created_by'$q$, true);
select t.chk('3 dead: workspace_id + revoked', $q$update public.invites set workspace_id='22222222-2222-2222-2222-222222222222', revoked=true where label='dead-workspace_id'$q$, true);
select t.chk('3 dead: code + code_expires_at + revoked', $q$update public.invites set code='DEADQQ', code_expires_at='2099-01-01', revoked=true where label='dead-code'$q$, true);
select t.chk('3 dead: code_expires_at + revoked', $q$update public.invites set code_expires_at='2099-01-01', revoked=true where label='dead-code_expires_at'$q$, true);
select t.chk('3 dead: use_count + revoked', $q$update public.invites set use_count=-100, revoked=true where label='dead-use_count'$q$, true);
select t.chk('3 dead: max_uses + revoked', $q$update public.invites set max_uses=100000, revoked=true where label='dead-max_uses'$q$, true);
create temp table dead as select label, token from public.invites where label like 'dead-%';
grant select on dead to anon, authenticated;
-- link invite for joiner
select t.chk('6 second honest invite', $q$insert into public.invites(workspace_id,created_by,role) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer')$q$, true);
create temp table tok as select token from public.invites where revoked is not true and code is null and label is null;
grant select on tok to anon, authenticated;
-- join code
create temp table jc as select public.create_invite_code('11111111-1111-1111-1111-111111111111','viewer') j;
grant select on jc to anon, authenticated;
select t.chk('4 code expires in (14,15.1] min', $q$do $d$ declare m numeric; begin select extract(epoch from ((j->>'expires_at')::timestamptz - now()))/60 into m from jc; if not (m > 14 and m <= 15.1) then raise exception 'minutes %', m; end if; end $d$$q$, true);
select t.chk('4 owner cannot extend code_expires_at', $q$update public.invites set code_expires_at='2099-01-01' where code=(select j->>'code' from jc)$q$, false, 'row-level security');
select t.chk('4 owner cannot raise max_uses on code', $q$update public.invites set max_uses=1000 where code=(select j->>'code' from jc)$q$, false, 'row-level security');
reset role;
-- ===== anon: get_invite_info names the real creator =====
set role anon;
select t.chk('2 get_invite_info names Olive Owner (anon)', $q$do $d$ declare r jsonb; begin r := public.get_invite_info((select token from tok)); if r->>'inviter_name' is distinct from 'Olive Owner' then raise exception 'got %', r; end if; end $d$$q$, true);
select t.chk('3 dead: get_invite_info says revoked with no inviter_name (all 6)', $q$do $d$ declare r record; j jsonb; begin for r in select * from dead loop j := public.get_invite_info(r.token); if j->>'reason' is distinct from 'revoked' or j ? 'inviter_name' then raise exception '% got %', r.label, j; end if; end loop; if (select count(*) from dead) <> 6 then raise exception 'dead rows %', (select count(*) from dead); end if; end $d$$q$, true);
select t.chk('anon insert refused', $q$insert into public.invites(workspace_id,created_by,role) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer')$q$, false, 'permission denied');
reset role;
-- ===== joiner accepts link; victim uses code; late can't =====
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000c',false);
select t.chk('3 dead: get_invite_code_info on the edited code says revoked, no inviter_name', $q$do $d$ declare j jsonb; begin j := public.get_invite_code_info('DEADQQ'); if j->>'reason' is distinct from 'revoked' or j ? 'inviter_name' then raise exception 'got %', j; end if; end $d$$q$, true);
select t.chk('3 dead: accept_invite_code on the edited code refused', $q$select public.accept_invite_code('DEADQQ')$q$, false, 'invite_invalid');
select t.chk('3 dead: accept_invite on dead-created_by refused', $q$select public.accept_invite((select token from dead where label='dead-created_by'))$q$, false, 'invite_invalid');
select t.chk('3 dead: accept_invite on dead-workspace_id refused', $q$select public.accept_invite((select token from dead where label='dead-workspace_id'))$q$, false, 'invite_invalid');
select t.chk('3 dead: accept_invite on dead-code refused', $q$select public.accept_invite((select token from dead where label='dead-code'))$q$, false, 'invite_invalid');
select t.chk('3 dead: accept_invite on dead-code_expires_at refused', $q$select public.accept_invite((select token from dead where label='dead-code_expires_at'))$q$, false, 'invite_invalid');
select t.chk('3 dead: accept_invite on dead-use_count refused', $q$select public.accept_invite((select token from dead where label='dead-use_count'))$q$, false, 'invite_invalid');
select t.chk('3 dead: accept_invite on dead-max_uses refused', $q$select public.accept_invite((select token from dead where label='dead-max_uses'))$q$, false, 'invite_invalid');
select t.chk('6 get_invite_code_info valid + names owner', $q$do $d$ declare r jsonb; begin r := public.get_invite_code_info((select j->>'code' from jc)); if not ((r->>'valid')::boolean and r->>'inviter_name' = 'Olive Owner') then raise exception 'got %', r; end if; end $d$$q$, true);
select t.chk('6 accept_invite (link) joins workspace', $q$do $d$ begin if public.accept_invite((select token from tok)) <> '11111111-1111-1111-1111-111111111111' then raise exception 'wrong ws'; end if; end $d$$q$, true);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000b',false);
select t.chk('4/6 accept_invite_code first use works', $q$do $d$ begin if public.accept_invite_code((select j->>'code' from jc)) <> '11111111-1111-1111-1111-111111111111' then raise exception 'wrong ws'; end if; end $d$$q$, true);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000d',false);
select t.chk('4 second use of code refused (invite_invalid)', $q$do $d$ begin perform public.accept_invite_code((select j->>'code' from jc)); end $d$$q$, false, 'invite_invalid');
reset role;
select line from t.out order by n;
-- a run that aborts early must not look like a pass
\pset tuples_only off
do $$ begin if (select count(*) from t.out) <> 43 then raise exception 'expected 43 checks, ran %', (select count(*) from t.out); end if; end $$;
