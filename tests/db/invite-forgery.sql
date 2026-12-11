-- #15 invite forgery: run with tests/db/run.sh tests/db/invite-forgery.sql
-- Mirrors tests/invite-forgery.spec.ts against a plain Postgres. Synthetic @quadtest.dev users.
\set ON_ERROR_STOP 1
\pset tuples_only on
create schema t; grant usage on schema t to anon, authenticated;
create table t.out (n serial, line text); grant insert, select on t.out to anon, authenticated; grant usage on sequence t.out_n_seq to anon, authenticated;
create function t.chk(label text, q text, want_ok boolean) returns void language plpgsql as $$
declare ok boolean := true; msg text := '';
begin
  begin execute q; exception when others then ok := false; msg := sqlerrm; end;
  insert into t.out(line) values ((case when ok = want_ok then 'PASS ' else 'FAIL ' end) || label || case when msg <> '' then '  [' || msg || ']' else '' end);
end $$;
grant execute on function t.chk(text,text,boolean) to anon, authenticated;
-- people (handle_new_user makes profiles)
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a','owner@quadtest.dev','{"name":"Olive Owner","age_attested":"true"}'),
 ('00000000-0000-0000-0000-00000000000b','victim@quadtest.dev','{"name":"Vera Counselor","age_attested":"true"}'),
 ('00000000-0000-0000-0000-00000000000c','joiner@quadtest.dev','{"name":"Jo Student","age_attested":"true"}'),
 ('00000000-0000-0000-0000-00000000000d','late@quadtest.dev','{"name":"Lee Late","age_attested":"true"}');
insert into public.workspaces(id,name,owner_id) values ('11111111-1111-1111-1111-111111111111','Lincoln High Counseling','00000000-0000-0000-0000-00000000000a');
insert into public.workspace_members(workspace_id,user_id,role) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','owner') on conflict do nothing;

-- ===== as the owner =====
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
select t.chk('1 forged created_by (victim) refused',
 $q$insert into public.invites(workspace_id,created_by,role) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000b','viewer')$q$, false);
select t.chk('2a insert setting code refused', $q$insert into public.invites(workspace_id,created_by,role,code) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer','ABCDEF')$q$, false);
select t.chk('2b insert setting code_expires_at refused', $q$insert into public.invites(workspace_id,created_by,role,code_expires_at) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer','2099-01-01')$q$, false);
select t.chk('2c insert setting use_count refused', $q$insert into public.invites(workspace_id,created_by,role,use_count) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer',-100)$q$, false);
select t.chk('5 honest link invite (role,label,max_uses) works + returns row', $q$insert into public.invites(workspace_id,created_by,role,label,max_uses) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','advisor','Mom',3) returning id$q$, true);
select t.chk('5 owner lists invites', $q$do $d$ begin if (select count(*) from public.invites) <> 1 then raise exception 'saw %', (select count(*) from public.invites); end if; end $d$$q$, true);
select t.chk('3 update created_by refused', $q$update public.invites set created_by='00000000-0000-0000-0000-00000000000b'$q$, false);
select t.chk('3 update workspace_id refused', $q$update public.invites set workspace_id=gen_random_uuid()$q$, false);
select t.chk('3 update code refused', $q$update public.invites set code='ZZZZZZ'$q$, false);
select t.chk('3 update code_expires_at refused', $q$update public.invites set code_expires_at='2099-01-01'$q$, false);
select t.chk('3 update use_count refused', $q$update public.invites set use_count=0$q$, false);
select t.chk('3 update max_uses refused', $q$update public.invites set max_uses=1000$q$, false);
select t.chk('5 revoke (update revoked) works', $q$do $d$ declare n int; begin update public.invites set revoked=true where label='Mom'; get diagnostics n = row_count; if n <> 1 then raise exception 'updated %', n; end if; end $d$$q$, true);
-- link invite for joiner
select t.chk('6 second honest invite', $q$insert into public.invites(workspace_id,created_by,role) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer')$q$, true);
create temp table tok as select token from public.invites where revoked is not true and code is null;
grant select on tok to anon, authenticated;
-- join code
create temp table jc as select public.create_invite_code('11111111-1111-1111-1111-111111111111','viewer') j;
grant select on jc to anon, authenticated;
select t.chk('4 code expires in (14,15.1] min', $q$do $d$ declare m numeric; begin select extract(epoch from ((j->>'expires_at')::timestamptz - now()))/60 into m from jc; if not (m > 14 and m <= 15.1) then raise exception 'minutes %', m; end if; end $d$$q$, true);
select t.chk('4 owner cannot extend code_expires_at', $q$update public.invites set code_expires_at='2099-01-01' where code=(select j->>'code' from jc)$q$, false);
select t.chk('4 owner cannot raise max_uses on code', $q$update public.invites set max_uses=1000 where code=(select j->>'code' from jc)$q$, false);
reset role;
-- ===== anon: get_invite_info names the real creator =====
set role anon;
select t.chk('2 get_invite_info names Olive Owner (anon)', $q$do $d$ declare r jsonb; begin r := public.get_invite_info((select token from tok)); if r->>'inviter_name' is distinct from 'Olive Owner' then raise exception 'got %', r; end if; end $d$$q$, true);
select t.chk('anon insert refused', $q$insert into public.invites(workspace_id,created_by,role) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','viewer')$q$, false);
reset role;
-- ===== joiner accepts link; victim uses code; late can't =====
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000c',false);
select t.chk('6 get_invite_code_info valid + names owner', $q$do $d$ declare r jsonb; begin r := public.get_invite_code_info((select j->>'code' from jc)); if not ((r->>'valid')::boolean and r->>'inviter_name' = 'Olive Owner') then raise exception 'got %', r; end if; end $d$$q$, true);
select t.chk('6 accept_invite (link) joins workspace', $q$do $d$ begin if public.accept_invite((select token from tok)) <> '11111111-1111-1111-1111-111111111111' then raise exception 'wrong ws'; end if; end $d$$q$, true);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000b',false);
select t.chk('4/6 accept_invite_code first use works', $q$do $d$ begin if public.accept_invite_code((select j->>'code' from jc)) <> '11111111-1111-1111-1111-111111111111' then raise exception 'wrong ws'; end if; end $d$$q$, true);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000d',false);
select t.chk('4 second use of code refused (invite_invalid)', $q$do $d$ begin perform public.accept_invite_code((select j->>'code' from jc)); end $d$$q$, false);
reset role;
select line from t.out order by n;
