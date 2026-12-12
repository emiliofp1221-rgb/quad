-- #23: invites forged before the #15 fix are revoked by migration
-- 20261211000071_revoke_invites_forged_before_15.sql.
--
-- Run:   tests/db/run.sh tests/db/invites-forged-before-15.sql \
--          supabase/migrations/20261211000071_revoke_invites_forged_before_15.sql
-- (the 2nd argument stops the harness before the fix, so this file can seed
-- rows first and then apply the fix itself.)
-- Prove it fails without the fix:  SKIP_FIX=1 <same command>

\set QUIET on
set client_min_messages = warning;

create schema t;
create function t.chk(label text, ok boolean) returns text language sql as $$
  select case when coalesce(ok, false) then 'PASS ' else 'FAIL ' end || label
$$;
-- Run a statement as a signed-in user; returns the error message, or 'ok'.
create function t.try_as(uid uuid, stmt text) returns text language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
  execute stmt;
  execute 'reset role';
  return 'ok';
exception when others then
  return sqlerrm;
end $$;
-- Call an RPC as a signed-in user and return its jsonb result.
create function t.info_as(uid uuid, stmt text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
  execute stmt into r;
  execute 'reset role';
  return r;
end $$;

-- ---------- people and workspaces ----------
-- A owns W. B is a supporter in W (the forger). C owns W2 but has demoted
-- their own membership with dev_set_role (a legitimate path), so C's honest
-- invite must survive. S is a student who opens the links. S2 opens codes.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a1', 'a@example.test', '{"name":"Owner A"}'),
  ('00000000-0000-0000-0000-0000000000b1', 'b@example.test', '{"name":"Forger B"}'),
  ('00000000-0000-0000-0000-0000000000c1', 'c@example.test', '{"name":"Owner C"}'),
  ('00000000-0000-0000-0000-0000000000d1', 's@example.test', '{"name":"Student S"}'),
  ('00000000-0000-0000-0000-0000000000d2', 's2@example.test', '{"name":"Student S2"}');
insert into workspaces (id, name, owner_id) values
  ('00000000-0000-0000-0000-00000000aaaa', 'W', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-00000000cccc', 'W2', '00000000-0000-0000-0000-0000000000c1');
insert into workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1', 'owner'),
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000b1', 'supporter'),
  ('00000000-0000-0000-0000-00000000cccc', '00000000-0000-0000-0000-0000000000c1', 'supporter');

-- ---------- invites ----------
-- Legitimate rows, made the way the app makes them.
-- good_link: PeoplePage -> createInvite (src/lib/invites.ts), as owner A.
select t.chk('seed: owner A can create a link invite through RLS', t.try_as(
  '00000000-0000-0000-0000-0000000000a1',
  $s$insert into invites (workspace_id, created_by, role, label, max_uses, token)
     values ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1',
             'supporter', 'good_link', 1, 'tok_good_link')$s$) = 'ok');
-- good_link_multi: createInvite allows maxUses > 1.
select t.chk('seed: owner A can create a multi-use link invite', t.try_as(
  '00000000-0000-0000-0000-0000000000a1',
  $s$insert into invites (workspace_id, created_by, role, label, max_uses, token)
     values ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1',
             'advisor', 'good_link_multi', 5, 'tok_good_link_multi')$s$) = 'ok');
-- good_code: create_invite_code, as owner A.
create table t.codes (label text primary key, code text);
insert into t.codes
select 'good_code', t.info_as('00000000-0000-0000-0000-0000000000a1',
  $s$select public.create_invite_code('00000000-0000-0000-0000-00000000aaaa', 'supporter')$s$) ->> 'code';
update invites set label = 'good_code' where code = (select code from t.codes where label = 'good_code');
-- good_demoted_owner: C made a link invite while owner of W2, then demoted
-- themselves (dev_set_role does exactly this update). workspaces.owner_id is
-- still C, so the invite came from a legitimate path.
insert into invites (workspace_id, created_by, role, label, token) values
  ('00000000-0000-0000-0000-00000000cccc', '00000000-0000-0000-0000-0000000000c1',
   'viewer', 'good_demoted_owner', 'tok_good_demoted_owner');
-- already_revoked: an honest row the owner revoked; must stay as it is.
insert into invites (workspace_id, created_by, role, label, token, revoked) values
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1',
   'viewer', 'already_revoked', 'tok_already_revoked', true);

-- Forged rows, as the #15 gap allowed (written directly, bypassing RLS here).
insert into invites (workspace_id, created_by, role, label, token, code, code_expires_at, expires_at, max_uses, use_count, created_at) values
  -- rule 1: B (not an owner) as created_by
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000b1', 'supporter', 'bad_r1_forged_inviter', 'tok_bad_r1', null, null, now() + interval '7 days', 1, 0, now()),
  -- rule 2: code with no code_expires_at
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1', 'supporter', 'bad_r2_code_no_expiry', 'tok_bad_r2a', 'R2AAAA', null, now() + interval '10 minutes', 1, 0, now()),
  -- rule 2: code_expires_at years after created_at
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1', 'supporter', 'bad_r2_code_long', 'tok_bad_r2b', 'R2BBBB', now() + interval '5 years', now() + interval '10 minutes', 1, 0, now()),
  -- rule 2: max_uses <> 1
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1', 'supporter', 'bad_r2_code_many_uses', 'tok_bad_r2c', 'R2CCCC', now() + interval '10 minutes', now() + interval '10 minutes', 500, 0, now()),
  -- rule 2: token (expires_at) outlives the code window
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1', 'supporter', 'bad_r2_code_token_long', 'tok_bad_r2d', 'R2DDDD', now() + interval '10 minutes', now() + interval '5 years', 1, 0, now()),
  -- rule 3: link invite living longer than the 30-day default
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1', 'supporter', 'bad_r3_link_long', 'tok_bad_r3', null, null, now() + interval '5 years', 1, 0, now()),
  -- rule 4: negative use_count (gives extra uses)
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1', 'supporter', 'bad_r4_negative_uses', 'tok_bad_r4', null, null, now() + interval '7 days', 1, -100, now()),
  -- rule 5: created_at in the future, so rules 2 and 3 (measured from
  -- created_at) would not see a years-long code or link
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1', 'supporter', 'bad_r5_future_code', 'tok_bad_r5a', 'R5AAAA', now() + interval '5 years', now() + interval '5 years', 1, 0, now() + interval '5 years' - interval '1 minute'),
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1', 'supporter', 'bad_r5_future_link', 'tok_bad_r5b', null, null, now() + interval '5 years', 1, 0, now() + interval '5 years' - interval '1 day');
-- Pre-revoked forgery: a 5-year link the forger revoked themselves before the
-- fix, so the migration (which only looks at unrevoked rows) passes over it,
-- meaning to switch it back on afterwards (review #128).
insert into invites (workspace_id, created_by, role, label, token, expires_at, revoked) values
  ('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000a1',
   'supporter', 'bad_prerevoked_link_long', 'tok_bad_prerevoked', now() + interval '5 years', true);

-- ---------- before the fix ----------
select t.chk('before: forged invite shows the forged inviter',
  (select get_invite_info('tok_bad_r1') ->> 'inviter_name') = 'Forger B');
select t.chk('before: good link is valid',
  (get_invite_info('tok_good_link') ->> 'valid')::boolean);
select t.chk('before: good code is valid', (t.info_as('00000000-0000-0000-0000-0000000000d2',
  format('select get_invite_code_info(%L)', (select code from t.codes where label = 'good_code'))) ->> 'valid')::boolean);

create table t.before as select * from invites;

-- ---------- the fix ----------
\if :SKIP_FIX
\echo '-- SKIP_FIX set: not applying the migration'
\else
\set ROOTMIG :ROOT '/supabase/migrations/20261211000071_revoke_invites_forged_before_15.sql'
\i :ROOTMIG
\endif

-- ---------- exactly the bad rows are revoked ----------
select t.chk('after: revoked set is exactly the seeded bad rows (got: ' ||
  coalesce((select string_agg(label, ',' order by label) from invites where revoked and label not in ('already_revoked', 'bad_prerevoked_link_long')), '') || ')',
  (select array_agg(label order by label) from invites where revoked) =
  array['already_revoked', 'bad_prerevoked_link_long', 'bad_r1_forged_inviter', 'bad_r2_code_long', 'bad_r2_code_many_uses',
        'bad_r2_code_no_expiry', 'bad_r2_code_token_long', 'bad_r3_link_long',
        'bad_r4_negative_uses', 'bad_r5_future_code', 'bad_r5_future_link']);
select t.chk('after: no column other than revoked changed, no row added or removed', not exists (
  (select id, workspace_id, token, role, label, created_by, expires_at, max_uses, use_count, created_at, code, code_expires_at from t.before
   except
   select id, workspace_id, token, role, label, created_by, expires_at, max_uses, use_count, created_at, code, code_expires_at from invites)
  union all
  (select id, workspace_id, token, role, label, created_by, expires_at, max_uses, use_count, created_at, code, code_expires_at from invites
   except
   select id, workspace_id, token, role, label, created_by, expires_at, max_uses, use_count, created_at, code, code_expires_at from t.before)));

-- Done 1: forged inviter -> revoked message, no names, cannot join.
select t.chk('done1: forged link reports revoked, without inviter or workspace name',
  get_invite_info('tok_bad_r1') = '{"valid": false, "reason": "revoked"}'::jsonb);
select t.chk('done1: accepting the forged link is refused',
  t.try_as('00000000-0000-0000-0000-0000000000d1', $s$select accept_invite('tok_bad_r1')$s$) = 'invite_invalid');
-- Done 2: broken-shape codes are refused like any revoked code.
select t.chk('done2: code ' || c || ' reports revoked',
  t.info_as('00000000-0000-0000-0000-0000000000d2', format('select get_invite_code_info(%L)', c))
    = '{"valid": false, "reason": "revoked"}'::jsonb)
from unnest(array['R2AAAA', 'R2BBBB', 'R2CCCC', 'R2DDDD', 'R5AAAA']) c;
select t.chk('done2: code ' || c || ' cannot be redeemed',
  t.try_as('00000000-0000-0000-0000-0000000000d2', format('select accept_invite_code(%L)', c)) = 'invite_invalid')
from unnest(array['R2AAAA', 'R2BBBB', 'R2CCCC', 'R2DDDD', 'R5AAAA']) c;
-- Done 3: long-lived links, negative use_count (and future created_at).
select t.chk('done3: link ' || k || ' reports revoked and cannot be accepted',
  get_invite_info(k) = '{"valid": false, "reason": "revoked"}'::jsonb
  and t.try_as('00000000-0000-0000-0000-0000000000d1', format('select accept_invite(%L)', k)) = 'invite_invalid')
from unnest(array['tok_bad_r3', 'tok_bad_r4', 'tok_bad_r5b', 'tok_bad_r2b']) k;
select t.chk('done1-3: nobody joined W through a bad invite',
  not exists (select 1 from workspace_members where workspace_id = '00000000-0000-0000-0000-00000000aaaa'
              and user_id in ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d2')));

-- Done 5: running it twice changes nothing more.
create table t.after1 as select * from invites;
\if :SKIP_FIX
\else
\i :ROOTMIG
\endif
select t.chk('done5: a second run changes nothing',
  not exists ((select * from t.after1 except select * from invites) union all (select * from invites except select * from t.after1)));

-- Done 4: invites made the normal way still work after the fix.
select t.chk('done4: good link still valid and names the real owner',
  get_invite_info('tok_good_link') @> '{"valid": true, "inviter_name": "Owner A", "workspace_name": "W"}'::jsonb);
select t.chk('done4: good multi-use link still valid',
  (get_invite_info('tok_good_link_multi') ->> 'valid')::boolean);
select t.chk('done4: demoted owner''s link still valid',
  (get_invite_info('tok_good_demoted_owner') ->> 'valid')::boolean);
-- Accept and look in separate statements: one statement's snapshot cannot
-- see the membership its own RPC call inserted.
select t.chk('done4: student S can accept the good link',
  t.try_as('00000000-0000-0000-0000-0000000000d1', $s$select accept_invite('tok_good_link')$s$) = 'ok');
select t.chk('done4: student S is now a supporter of W',
  exists (select 1 from workspace_members where workspace_id = '00000000-0000-0000-0000-00000000aaaa'
              and user_id = '00000000-0000-0000-0000-0000000000d1' and role = 'supporter'));
select t.chk('done4: student S2 can redeem the good code',
  t.try_as('00000000-0000-0000-0000-0000000000d2',
    format('select accept_invite_code(%L)', (select code from t.codes where label = 'good_code'))) = 'ok');
select t.chk('done4: student S2 is now a member of W',
  exists (select 1 from workspace_members where workspace_id = '00000000-0000-0000-0000-00000000aaaa'
              and user_id = '00000000-0000-0000-0000-0000000000d2'));
select t.chk('done4: a code minted after the fix works',
  t.try_as('00000000-0000-0000-0000-0000000000d1', format('select accept_invite_code(%L)',
    t.info_as('00000000-0000-0000-0000-0000000000a1',
      $s$select public.create_invite_code('00000000-0000-0000-0000-00000000aaaa', 'viewer')$s$) ->> 'code')) = 'ok');

-- ---------- revocation is one-way (review #128) ----------
-- In the #15 gap the forger is an owner of the workspace, and invites_all_owner
-- lets an owner update its invites. Un-revoking must be refused, for the rows
-- this migration revoked and for rows the forger revoked beforehand.
select t.chk('oneway: owner A cannot un-revoke ' || k || ' through RLS', t.try_as(
  '00000000-0000-0000-0000-0000000000a1',
  format('update invites set revoked = false where token = %L', k)) <> 'ok')
from unnest(array['tok_bad_r1', 'tok_bad_r3', 'tok_bad_r5a', 'tok_bad_prerevoked', 'tok_already_revoked']) k;
select t.chk('oneway: ' || k || ' still reports revoked after the attempt',
  get_invite_info(k) = '{"valid": false, "reason": "revoked"}'::jsonb)
from unnest(array['tok_bad_r1', 'tok_bad_r3', 'tok_bad_prerevoked']) k;
select t.chk('oneway: code R5AAAA still reports revoked after the attempt',
  t.info_as('00000000-0000-0000-0000-0000000000d2', $s$select get_invite_code_info('R5AAAA')$s$)
    = '{"valid": false, "reason": "revoked"}'::jsonb);
select t.chk('oneway: every revoked row is still revoked',
  not exists (select 1 from t.after1 a join invites i using (id) where a.revoked and not i.revoked));
-- The app's own revoke (PeoplePage.tsx:444) still works.
select t.chk('oneway: owner A can still revoke an honest invite', t.try_as(
  '00000000-0000-0000-0000-0000000000a1',
  $s$update invites set revoked = true where token = 'tok_good_link_multi'$s$) = 'ok');
select t.chk('oneway: the honest invite now reports revoked',
  get_invite_info('tok_good_link_multi') = '{"valid": false, "reason": "revoked"}'::jsonb);
