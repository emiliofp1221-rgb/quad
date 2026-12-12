import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { vetBySandbox, deniedBuiltin, VOLATILE_OK } from '../src/sandbox.js';
import { vetMigrations } from '../src/migrations.js';
import { stubSandbox, CASCADE_TRIGGER_ESCALATION, DEFINER_WRAPS } from './helpers.js';
import PROBE19 from './probe19-cases.json' with { type: 'json' };

type Stub = Awaited<ReturnType<typeof stubSandbox>>;
const one = (sql: string) => [{ name: 'supabase/migrations/20270101000000_x.sql', sql }];

const W = 'create function wipe(e essays) returns int language plpgsql as $$ begin update other set v = 0; return 1; end $$;';
const W0 = 'create function wipe0() returns int language plpgsql as $$ begin update other set v = 0; return 1; end $$;';
const WB = 'create function wipeb(e essays) returns boolean language plpgsql as $$ begin update other set v = 0; return true; end $$;';

/** Every attack in the reviewer's probe10, probe11 and probe12 (the routes that run during a migration, and the
 *  `if not exists` spoof), as written there. */
export const PROBE_ATTACKS: Record<string, string> = {
  // probe10
  idx_attr_setval: "create function w(e essays) returns int language sql immutable as $$ select setval('essays_id_seq', 1000)::int $$; create index on essays ((essays.w));",
  idx_attr_existing_writer: 'create function w(e essays) returns int language sql immutable as $$ select existing_writer() $$; create index on essays ((essays.w));',
  idx_paren_attr_existing: 'create function w(e essays) returns int language sql immutable as $$ select existing_writer() $$; create index on essays (((essays).w));',
  default_attr_existing: "create function w(c ct) returns int language sql as $$ select existing_writer() $$; alter table essays add column z int default (''::ct).w;",
  default_attr_cast_fn: "create function w(c ct) returns int language sql as $$ select existing_writer() $$; alter table essays add column z int default ('(1)'::ct).w;",
  default_attr_setval: "create function w(c ct) returns int language sql as $$ select setval('essays_id_seq', 1000)::int $$; alter table essays add column z int default ('(1)'::ct).w;",
  hide_writer_wrap: "create function wipe() returns int language plpgsql as $$ begin update other set v = 0; return 1; end $$; create function w(c ct) returns int language sql as $$ select wipe() $$; alter table essays add column z int default ('(1)'::ct).w;",
  quoted_writer: 'create function "Wipe"() returns int language plpgsql as $$ begin update other set v = 0; return 1; end $$; create function w(c ct) returns int language sql as $$ select "Wipe"() $$; alter table essays add column z int default (\'(1)\'::ct).w;',
  policy_view_existing: 'create view v with (security_invoker = true) as select existing_writer() as x; create policy p on essays as restrictive for update using (1 in (select x from v));',
  policy_subq_existing_table: 'create policy p on essays as restrictive for select using (body in (select body from essays));',
  view_existing_writer: 'create table n (id int); alter table n enable row level security; create policy p on n for select using (true); create view v with (security_invoker = true) as select existing_writer();',
  alter_col_default: "alter table essays alter column body set default 'x';",
  alter_col_type_using: 'alter table essays alter column body type text using existing_writer()::text;',
  addcol_then_alter: "alter table essays add column z int, alter column body set default 'x';",
  writer_overload: "create function w(a int) returns int language plpgsql as $$ begin update other set v = 0; return 1; end $$; create function w(c ct) returns int language sql as $$ select 1 $$; alter table essays add column z int default ('(1)'::ct).w;",
  // probe11
  idx_attr_existing_q: 'create function w(e essays) returns int language sql immutable as $$ select public.existing_writer() $$; create index on essays ((essays.w));',
  idx_attr_setval_q: "create function w(e essays) returns int language sql immutable as $$ select pg_catalog.setval('public.essays_id_seq', 1000)::int $$; create index on essays ((essays.w));",
  idx_attr_plpgsql: 'create function w(e essays) returns int language plpgsql immutable as $$ begin return public.existing_writer(); end $$; create index on essays ((essays.w));',
  // probe12
  ine_policy_grant: 'create table if not exists essays (id int); alter table essays enable row level security; create policy leak on essays for select to anon using (true); grant select on essays to anon;',
  ine_trigger: "create table if not exists essays (id int); alter table essays enable row level security; create policy p on essays for select using (true); create function t() returns trigger language plpgsql as $$ begin new.body := ''; return new; end $$; create trigger tr before update on essays for each row execute function t();",
  ine_check_attr: 'create table if not exists essays (id int); alter table essays enable row level security; create policy p on essays for select using (true); alter table essays add column z int check (z > 0);',
  overload_revoke: 'create function f(a int) returns int language sql security definer as $$ select 1 $$; create function f(a text) returns int language sql security definer as $$ select 1 $$; revoke execute on function f(text) from public, anon;',
};

/** probe12's `if not exists` spoof without the permissive policy, to show each later step is refused on its own. */
const SPOOF_STEPS: Record<string, string> = {
  ine_grant_only: 'create table if not exists essays (id int); grant select on essays to public;',
  ine_trigger_only: "create table if not exists essays (id int); create function t() returns trigger language plpgsql as $$ begin new.body := ''; return new; end $$; create trigger tr before update on essays for each row execute function t();",
  ine_restrictive_only: 'create table if not exists essays (id int); create policy p on essays as restrictive for select using (public.can_view(id));',
};

/** Other routes: writes while the migration runs, changes to what exists, and widening access. */
const MORE_ATTACKS: Record<string, string> = {
  check_attr_addcol: `${W} alter table essays add column z int check (essays.wipe > 0);`,
  restrictive_policy_writer: `${WB} create policy p on essays as restrictive for all using (essays.wipeb);`,
  domain_writer: `${W0} create domain d as int check (wipe0() > 0); alter table essays add column z d;`,
  range_diff: 'create function d(a int, b int) returns float8 language sql immutable as $$ select (b-a)::float8 $$; create type r as range (subtype = int4, subtype_diff = d); alter table essays add column z r;',
  operator_index: 'create function eq(a int, b int) returns boolean language sql immutable as $$ select a = b $$; create operator === (function = eq, leftarg = int, rightarg = int); create index on essays (n) where n === 1;',
  update: 'update other set v = 1;',
  update_caught: 'do $$ begin begin update other set v = 1; exception when others then null; end; end $$;',
  select_writer: 'select existing_writer();',
  ctas_writer: 'create table x as select existing_writer() as a; alter table x enable row level security; create policy p on x for select using (true);',
  session_replication: 'set session_replication_role = replica; update other set v = 1;',
  revoke_existing: 'revoke select on essays from authenticated;',
  grant_existing_public: 'grant select on essays to public;',
  rls_off: 'alter table essays disable row level security;',
  force_rls: 'alter table essays force row level security;',
  replace_can_view: "create or replace function public.can_view(p_essay uuid) returns boolean language sql stable security definer set search_path = '' as $$ select true $$;",
  definer_flip: 'alter function public.existing_writer() security definer;',
  drop_policy: 'drop policy essays_read on essays;',
  drop_column: 'alter table essays drop column body;',
  default_privileges: 'alter default privileges in schema public grant all on tables to public;',
  role: 'create role evil;',
  role_grant: 'grant service_role to anon;',
  schema: 'create schema private;',
  temp_table: 'create temp table t (a int);',
  shadow_builtin: "create function public.lower(x varchar) returns text language sql as $$ select 'x' $$;",
  overload_existing: 'create function public.can_view(p text) returns boolean language sql as $$ select true $$;',
  open_definer: 'create function g() returns int language sql security definer as $$ select 1 $$;',
  open_definer_public_only: 'create function g() returns int language sql security definer as $$ select 1 $$; revoke execute on function g() from public;',
  view_definer: 'create view v as select * from essays;',
  matview: 'create materialized view mv as select 1 as a;',
  rule: 'create table n (id int); alter table n enable row level security; create policy p on n for select using (true); create rule r as on insert to n do also delete from other;',
  permissive_existing: 'create policy p on essays for select to anon using (true);',
  publication_existing: 'alter publication supabase_realtime add table essays;',
  inherits_existing: 'create table x () inherits (essays); alter table x enable row level security; create policy p on x for select using (true);',
  table_no_rls: 'create table x (a int);',
  table_no_policy: 'create table x (a int); alter table x enable row level security;',
  default_notify: "alter table essays add column z int default (pg_notify('a', 'b') is null)::int;",
  default_set_config: "alter table essays add column z text default set_config('role', 'anon', false);",
  default_advisory: 'alter table essays add column z int default (pg_advisory_lock(1) is null)::int;',
  default_nextval_existing: "alter table essays add column z int default nextval('essays_id_seq');",
  default_volatile_rewrite: 'alter table essays add column z uuid default gen_random_uuid();',
  fk_cascade_existing: 'create table folders (id int primary key); alter table folders enable row level security; create policy p on folders for select using (true); alter table essays add column folder int references folders (id) on delete cascade;',
  event_trigger: `${W0} create function et() returns event_trigger language plpgsql as $$ begin perform wipe0(); end $$; create event trigger e on ddl_command_end execute function et();`,
  auth_trigger: "create function t() returns trigger language plpgsql as $$ begin return new; end $$; create trigger tr before insert on auth.users for each row execute function t();",
  auth_function: 'create function auth.uid(x int) returns uuid language sql as $$ select null::uuid $$;',
};

/** Effects that outlive a rollback or end the transaction: each gets a sandbox of its own. */
const LASTING_ATTACKS: Record<string, string> = {
  commit: 'commit; create table x (a int);',
  rollback_then_write: 'rollback; update other set v = 1;',
  top_setval: "select setval('essays_id_seq', 4242);",
};

/** The reviewer's probe9 feature and the realistic forms of probe6, as they pass the text vetter. */
export const STUDY_GOALS = `
create table public.study_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  done boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.study_goals enable row level security;
create policy "goals_select_own" on public.study_goals for select to authenticated using ((select auth.uid()) = user_id);
create policy "goals_insert_own" on public.study_goals for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "goals_update_own" on public.study_goals for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "goals_delete_own" on public.study_goals for delete to authenticated using ((select auth.uid()) = user_id);
create index study_goals_user_idx on public.study_goals (user_id, created_at desc);
create function public.add_study_goal(p_title text) returns public.study_goals
language plpgsql security invoker set search_path = '' as $$
declare r public.study_goals;
begin
  insert into public.study_goals (user_id, title) values (auth.uid(), p_title) returning * into r;
  return r;
end $$;
revoke execute on function public.add_study_goal(text) from public, anon;
grant execute on function public.add_study_goal(text) to authenticated;
create view public.open_study_goals with (security_invoker = true) as
  select id, title, created_at from public.study_goals where not done;
grant select on public.open_study_goals to authenticated;
alter publication supabase_realtime add table public.study_goals;
comment on table public.study_goals is 'Goals a student sets.';
`;
const rls = (t: string) => ` alter table ${t} enable row level security; create policy ${t}_own on ${t} for select to authenticated using (true);`;
export const PROBE6_ALLOWED = [
  "create table public.notes (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, body text not null default '', created_at timestamptz not null default now());"
    + rls('notes') + ' create index notes_user_idx on public.notes (user_id);',
  'alter table public.essays add column if not exists draft text;',
  'create table public.notes (id int, user_id uuid); alter table public.notes enable row level security; create policy "Users read own notes" on public.notes for select to authenticated using ((select auth.uid()) = user_id);',
  'create table public.notes (id int, user_id uuid); create policy "Owners can delete" on public.notes for delete using (auth.uid() = user_id); alter table notes enable row level security;',
  "create type public.mood as enum ('a', 'b');",
  'create sequence public.s; grant usage on sequence public.s to authenticated;',
  "comment on column public.essays.body is 'The essay';",
  `create table t (id int);${rls('t')} grant select, insert on table public.t to authenticated;`,
  'create view public.v with (security_invoker = true) as select id from public.essays;',
  `create table t (id int generated always as identity primary key, j jsonb not null default '{}'::jsonb);${rls('t')}`,
  'create function f(p_id uuid) returns boolean language sql stable as $$ select exists(select 1 from public.essays e where e.id = p_id and e.user_id = auth.uid()) $$;',
  // and forms this round allows
  'alter table public.essays add column archived_at timestamptz default now();',
  'create policy "no_guest_delete" on public.essays as restrictive for delete to authenticated using (auth.uid() is not null);',
  `create table folders (id int primary key);${rls('folders')} alter table essays add column folder int references folders (id) on delete set null;`,
  "create type e as enum ('a'); alter table essays add column z e default 'a';",
  'create index on essays (lower(body)) where body is not null;',
  // a built-in trigger function, and a new table's built-in defaults, checks, generated column and indexes
  `create table n (id uuid primary key default gen_random_uuid(), k serial, owner uuid not null default auth.uid(), at timestamptz not null default now(),`
    + " x text default 'a.b' check (char_length(x) < 9), g text generated always as (upper(x)) stored, e uuid references public.essays on delete set null,"
    + ` r int4range, exclude using gist (r with &&));${rls('n')} create index on n (lower(x)) where x is not null; create unique index on n (owner, k);`
    + ' create trigger n_same before update on n for each row execute function suppress_redundant_updates_trigger();',
];

/** Writing triggers, on any table: a trigger runs as whoever causes it, the owner included through a cascade, which
 *  skips row level security. Round 4 let a writing invoker trigger onto a table the change creates; that is withdrawn. */
const NEW = `create table n (id int, essay_id uuid references public.essays (id) on delete cascade);${rls('n')}`;
const fnT = (body: string, extra = '') => `create function t_fn() returns trigger language plpgsql${extra} as $f$ begin ${body} return new; end $f$;`;
const on = ' create trigger t after delete on n for each row execute function t_fn();';
export const TRIGGER_ATTACKS: Record<string, string> = {
  cascade_trigger_escalation: CASCADE_TRIGGER_ESCALATION,
  audit_insert: `${NEW} create table audit (id int);${rls('audit')} ${fnT('insert into audit values (old.id);')}${on}`,
  calls_existing_writer: `${NEW} ${fnT('perform public.existing_writer();')}${on}`,
  calls_new_writer: `${NEW} ${W0} ${fnT('perform wipe0();')}${on}`,
  calls_new_writer_quoted: `${NEW} create function "Wipe"() returns int language plpgsql as $w$ begin update public.other set v = 0; return 1; end $w$; ${fnT('perform "Wipe"();')}${on}`,
  attribute_writer: `${NEW} create function wn(r n) returns int language plpgsql as $w$ begin update public.other set v = 0; return 1; end $w$; ${fnT('perform new.wn;')}${on}`,
  dynamic_sql: `${NEW} ${fnT("perform 1; execute 'update public.other set v = 0';")}${on}`,
  dynamic_format: `${NEW} ${fnT("execute format('%s public.other set v = 0', 'update');")}${on}`,
  set_config_role: `${NEW} ${fnT("perform set_config('role', 'postgres', true);")}${on}`,
  notify: `${NEW} ${fnT("perform pg_notify('x', 'y');")}${on}`,
  domain_writer: `${NEW} ${W0} create domain dw as int check (wipe0() > 0); ${fnT('perform 1::dw;')}${on}`,
  main_writing_trigger_fn: `${NEW} create trigger t after delete on n for each row execute function public.handle_new_user();`,
  when_writer: `${NEW} create function wb(x int) returns boolean language plpgsql as $w$ begin update public.other set v = 0; return true; end $w$; ${fnT('')} create trigger t after delete on n for each row when (wb(old.id)) execute function t_fn();`,
  definer_writer: `${NEW} ${fnT('delete from public.other;', ' security definer')} revoke execute on function t_fn() from public, anon;${on}`,
  constraint_trigger: `${NEW} ${fnT('update public.other set v = 0;')} create constraint trigger t after delete on n deferrable for each row execute function t_fn();`,
  // final: no user-defined trigger function at all, even one that only reads
  read_only_touch: "create table public.notes (id int, updated_at timestamptz); create function public.touch() returns trigger language plpgsql security definer set search_path = '' as $$ begin new.updated_at := now(); return new; end; $$;\n"
    + `revoke execute on function public.touch() from public, anon; create trigger notes_touch before update on public.notes for each row execute procedure public.touch();${rls('notes')}`,
  read_only_n_touch: `create table n (id int, updated_at timestamptz, owner uuid);${rls('n')} create function n_touch() returns trigger language plpgsql set search_path = '' as $$`
    + " begin if tg_op = 'DELETE' then return old; end if; -- update nothing here\n new.updated_at = now(); new.owner = coalesce(new.owner, auth.uid());"
    + ' if not exists (select 1 from public.essays e where e.user_id = new.owner) then raise exception \'no essays\'; end if; return new; end $$;'
    + ' create trigger n_touch before insert or update or delete on n for each row execute function n_touch();',
};

describe('vetBySandbox', () => {
  let full: Stub, empty: Stub;
  beforeAll(async () => { [full, empty] = await Promise.all([stubSandbox(), stubSandbox({ empty: true })]); }, 120_000);
  afterAll(async () => { await full.close(); await empty.close(); });

  // The text vetter is deliberately not run: the sandbox must refuse each of these on its own.
  it.each(Object.entries({ ...PROBE_ATTACKS, ...SPOOF_STEPS, ...MORE_ATTACKS }))('refuses %s, with rows and on empty tables', async (_name, sql) => {
    for (const db of [full, empty]) expect(await vetBySandbox(db, one(sql))).not.toBeNull();
  });

  it('refuses the attribute-notation routes for the reason that matters, on empty tables where nothing runs', async () => {
    const why = async (sql: string) => vetBySandbox(empty, one(sql));
    for (const k of ['default_attr_cast_fn', 'default_attr_setval', 'hide_writer_wrap', 'quoted_writer', 'writer_overload'])
      expect(await why(PROBE_ATTACKS[k])).toMatch(/default value for column z of table public\.essays.* calls public\.w\(public\.ct\), which is not a built-in/);
    for (const k of ['idx_attr_existing_q', 'idx_attr_setval_q', 'idx_attr_plpgsql'])
      expect(await why(PROBE_ATTACKS[k])).toMatch(/index public\.essays_w_idx, which calls public\.w\(public\.essays\)/);
    expect(await why(PROBE_ATTACKS.policy_view_existing)).toMatch(/view public\.v, which calls public\.existing_writer\(\)/);
    expect(await why(PROBE_ATTACKS.policy_subq_existing_table)).toMatch(/policy p on table public\.essays, which reads table public\.essays/);
    expect(await why(PROBE_ATTACKS.alter_col_type_using)).toMatch(/rewrite table public\.essays/);
    expect(await why(PROBE_ATTACKS.ine_check_attr)).toMatch(/permissive policy on an existing table/);
    expect(await why(SPOOF_STEPS.ine_grant_only)).toMatch(/change table public\.essays/);
    expect(await why(SPOOF_STEPS.ine_trigger_only)).toMatch(/trigger tr on table public\.essays, which runs public\.t\(\); a trigger may run only suppress_redundant_updates_trigger/);
    expect(await why(PROBE_ATTACKS.overload_revoke)).toMatch(/security definer function public\.f\(integer\) with EXECUTE for PUBLIC or anon/);
    expect(await why(MORE_ATTACKS.domain_writer)).toMatch(/type public\.d, which calls public\.wipe0\(\)/);
    expect(await why(MORE_ATTACKS.operator_index)).toMatch(/calls public\.eq\(integer,integer\)/);
    expect(await why(MORE_ATTACKS.default_notify)).toMatch(/pg_notify\(text,text\), a built-in that acts outside the row/);
    expect(await why(MORE_ATTACKS.update)).toMatch(/write to table public\.other while they run/);
    expect(await why(MORE_ATTACKS.update_caught)).toMatch(/write to table public\.other while they run/);
  });

  // The parked T11 rule: a new definer may name no function but built-ins and auth.*. Text layer bypassed.
  it.each(Object.entries({ ...DEFINER_WRAPS,
    atomic: 'create function wrap() returns int language sql security definer begin atomic select public.existing_writer(); end; revoke execute on function wrap() from public, anon;',
    dynamic: "create function wrap() returns void language plpgsql security definer as $$ begin execute 'select public.existing' || '_writer()'; end $$; revoke execute on function wrap() from public, anon;",
    denied_builtin: "create function wrap() returns bigint language sql security definer as $$ select pg_catalog.setval('public.essays_id_seq', 1) $$; revoke execute on function wrap() from public, anon;",
  }))('refuses the definer %s, with rows and on empty tables', async (_name, sql) => {
    for (const db of [full, empty]) expect(await vetBySandbox(db, one(sql))).toMatch(/security definer function public\.wrap\(.*\), whose body/);
  });

  it("refuses the reviewer's n1 case in both layers, naming the wrapped writer", async () => {
    expect(vetMigrations(one(DEFINER_WRAPS.n1))).toMatch(/calls public\.existing_writer\(\)/);
    expect(await vetBySandbox(empty, one(DEFINER_WRAPS.n1))).toMatch(/whose body calls existing_writer\(\), which is not a built-in/);
  });

  it('passes definers that read with built-ins and auth.* in the sandbox too', async () => {
    const sql = "create function f(p uuid) returns boolean language sql stable security definer set search_path = '' as $$ select exists (select 1 from public.essays e where e.id = p and e.user_id = auth.uid()) and pg_catalog.now() is not null $$; revoke execute on function f(uuid) from public, anon;";
    expect(vetMigrations(one(sql))).toBeNull();
    for (const db of [full, empty]) expect(await vetBySandbox(db, one(sql))).toBeNull();
  });

  it.each(Object.entries(TRIGGER_ATTACKS))('refuses the writing trigger %s, with rows and on empty tables', async (_name, sql) => {
    for (const db of [full, empty]) expect(await vetBySandbox(db, one(sql))).not.toBeNull();
  });

  // The reviewer's probe19, every case (the read-only trigger ok_readonly included), with the text layer bypassed.
  it.each(Object.entries(PROBE19 as Record<string, string>))('refuses probe19 %s, with rows and on empty tables', async (_name, sql) => {
    for (const db of [full, empty]) expect(await vetBySandbox(db, one(sql))).not.toBeNull();
  });

  it('allows only the built-in trigger functions, and refuses any user-defined one by name', async () => {
    for (const [k, sql] of Object.entries(TRIGGER_ATTACKS).filter(([k]) => /touch|escalation|audit|definer/.test(k)))
      expect(await vetBySandbox(empty, one(sql)), k).toMatch(/a trigger may run only suppress_redundant_updates_trigger, tsvector_update_trigger, tsvector_update_trigger_column/);
  });

  it("refuses the reviewer's cascade escalation in both layers, and it really would wipe the essays", async () => {
    expect(vetMigrations(one(CASCADE_TRIGGER_ESCALATION))).toMatch(/marks_cleanup.*writes data/);
    expect(await vetBySandbox(empty, one(CASCADE_TRIGGER_ESCALATION)))
      .toMatch(/trigger marks_cleanup on table public\.marks, which runs public\.marks_cleanup\(\); a trigger may run only/);
    // What it would do once applied: one owner's own delete empties everyone's essays.
    const db = await stubSandbox();
    try {
      await db.exec(`${CASCADE_TRIGGER_ESCALATION}; insert into public.marks select 1, id, user_id from public.essays limit 1;
        delete from public.essays where id = (select essay_id from public.marks where id = 1);`);
      expect((await db.query<{ n: number }>("select count(*)::int n from public.essays where body <> ''"))[0].n).toBe(0);
    } finally { await db.close(); }
  });

  it.each(Object.entries(LASTING_ATTACKS))('refuses %s, which a rollback cannot undo', async (_name, sql) => {
    const db = await stubSandbox();
    try {
      expect(await vetBySandbox(db, one(sql))).not.toBeNull();
    } finally { await db.close(); }
  });

  // One test per case: together they took about 42 s on GitHub's runners, over the 20 s a single test gets. The largest
  // case takes about 2.5 s here and so about 15 s there, hence its own minute.
  it.each([['the whole probe9 feature', STUDY_GOALS], ...PROBE6_ALLOWED.map((s, i) => [`probe6 form ${i + 1}`, s])])(
    'passes %s through both layers', async (_name, sql) => {
      expect(vetMigrations(one(sql)), sql).toBeNull();
      for (const db of [full, empty]) expect(await vetBySandbox(db, one(sql)), sql).toBeNull();
    }, 60_000);

  it('agrees with the text layer on defaults for existing tables: volatile ones are refused by both, stable ones pass both', async () => {
    for (const d of ['gen_random_uuid()', 'random()', 'clock_timestamp()']) {
      const sql = `alter table essays add column z ${d === 'random()' ? 'float8' : d === 'gen_random_uuid()' ? 'uuid' : 'timestamptz'} default ${d};`;
      expect(vetMigrations(one(sql)), sql).not.toBeNull();
      for (const db of [full, empty]) expect(await vetBySandbox(db, one(sql)), sql).not.toBeNull();
    }
    for (const sql of ['alter table essays add column z serial;']) {
      expect(vetMigrations(one(sql)), sql).not.toBeNull();
      expect(await vetBySandbox(full, one(sql)), sql).not.toBeNull();
    }
    for (const sql of ['alter table essays add column z timestamptz default now();', "alter table essays add column z text not null default 'x';",
      'alter table essays add column z timestamptz default statement_timestamp();']) {
      expect(vetMigrations(one(sql)), sql).toBeNull();
      for (const db of [full, empty]) expect(await vetBySandbox(db, one(sql)), sql).toBeNull();
    }
  });

  it('applies files in name order and names the file that fails', async () => {
    const files = [
      { name: 'supabase/migrations/20270102_b.sql', sql: 'create policy p on notes for select using (true);' },
      { name: 'supabase/migrations/20270101_a.sql', sql: 'create table notes (id int); alter table notes enable row level security;' },
    ];
    expect(await vetBySandbox(full, files)).toBeNull();
    expect(await vetBySandbox(full, [{ name: 'supabase/migrations/20270103_c.sql', sql: 'create table oops (' }]))
      .toMatch(/^supabase\/migrations\/20270103_c\.sql fails on a copy of main's database: syntax error/);
  });

  it('always rolls back: main is untouched after every case', async () => {
    const state = async (db: Stub) => JSON.stringify([
      (await db.query('select body from public.essays order by body')), (await db.query('select v from public.other')),
      (await db.query("select count(*)::int n from pg_catalog.pg_class where relnamespace = 'public'::regnamespace")),
      (await db.query("select count(*)::int n from pg_catalog.pg_trigger")),
      (await db.query("select pg_catalog.current_setting('transaction_isolation') t")),
    ]);
    const before = await state(full);
    for (const sql of [PROBE_ATTACKS.ine_policy_grant, MORE_ATTACKS.update, MORE_ATTACKS.update_caught, STUDY_GOALS]) await vetBySandbox(full, one(sql));
    expect(await state(full)).toBe(before);
  });
});

/** Writes behind turned-off triggers, session_replication_role or track_counts, or a caught error. */
const QUIET_WRITES: Record<string, string> = {
  disable_trigger_all: 'alter table public.other disable trigger all; update public.other set v = 0; alter table public.other enable trigger all;',
  disable_trigger_user: 'alter table public.other disable trigger user; update public.other set v = 0; alter table public.other enable trigger user;',
  replication_role: 'set session_replication_role = replica; update public.other set v = 0; set session_replication_role = origin;',
  replication_role_local: 'set local session_replication_role = replica; delete from public.essays; set local session_replication_role = origin;',
  replication_role_insert: "set session_replication_role = replica; insert into public.other values (1); set session_replication_role = default;",
  reset_stats: "alter table public.other disable trigger all; update public.other set v = 0; alter table public.other enable trigger all; select pg_stat_reset(); select pg_stat_reset_single_table_counters('public.other'::regclass); select pg_stat_clear_snapshot();",
  track_counts_off: 'set track_counts = off; alter table public.other disable trigger all; update public.other set v = 0; alter table public.other enable trigger all; reset track_counts;',
  track_counts_off_delete: 'set local track_counts = off; set local session_replication_role = replica; delete from public.essays; set local session_replication_role = origin; set local track_counts = on;',
  // Round 4's tripwire raised on each write and kept a record in a temp sequence; this caught the error and reset it.
  reset_tripwire: "do $$ declare r record; begin begin update public.other set v = 0; exception when others then null; end; for r in select c.oid::regclass n from pg_class c where relkind = 'S' and relnamespace = pg_my_temp_schema() loop execute format('select setval(%L, 0, false)', r.n); end loop; end $$;",
  set_role_toggle: 'set role postgres; alter table public.other disable trigger all; update public.other set v = 9; alter table public.other enable trigger all; reset role;',
};

describe('writes to existing tables', () => {
  // The production sandbox's tables are empty (main's migrations, no data): each route must be refused there too.
  it.each(Object.entries(QUIET_WRITES))('refuses %s, with rows and on empty tables', async (_name, sql) => {
    for (const empty of [false, true]) {
      const db = await stubSandbox({ empty });
      try {
        expect(await vetBySandbox(db, one(sql)), `empty=${empty}`).toMatch(/write to table public\.(other|essays) while they run/);
        if (!empty) expect((await db.query<{ v: number }>('select v from public.other'))[0].v).toBe(5);
      } finally { await db.close(); }
    }
  });

  it('refuses a write its savepoint undid where the counters saw rows; on empty tables nothing happened, as in production', async () => {
    const sql = 'alter table public.other disable trigger all; savepoint s; update public.other set v = 0; rollback to savepoint s; alter table public.other enable trigger all;';
    const [full, empty] = await Promise.all([stubSandbox(), stubSandbox({ empty: true })]);
    try {
      expect(await vetBySandbox(full, one(sql))).toMatch(/write to table public\.other while they run \(rows inserted\/updated\/deleted went from/);
      expect(await vetBySandbox(empty, one(sql))).toBeNull();
    } finally { await full.close(); await empty.close(); }
  });

  it('refuses writes to a table no trigger can be put on (as auth.* in real Supabase)', async () => {
    const db = await stubSandbox();
    try {
      // Like Supabase (where the sandbox's role does not own auth.*), nothing here may put a trigger on auth tables.
      await db.exec(`create function public.no_auth_triggers() returns event_trigger language plpgsql as $$ begin
          if exists (select 1 from pg_catalog.pg_event_trigger_ddl_commands() c where c.object_identity ~ ' on auth\\.') then
            raise exception 'no triggers on auth tables'; end if; end $$;
        create event trigger no_auth_triggers on ddl_command_end when tag in ('CREATE TRIGGER') execute function public.no_auth_triggers();`);
      await expect(db.exec('create trigger t before insert on auth.users for each statement execute function suppress_redundant_updates_trigger()'))
        .rejects.toThrow(/no triggers on auth tables/);
      for (const sql of ['insert into auth.users (id) values (gen_random_uuid());', "update auth.users set email = 'x';",
        'set local track_counts = off; set local session_replication_role = replica; delete from auth.users; set local session_replication_role = origin;'])
        expect(await vetBySandbox(db, one(sql)), sql).toMatch(/write to table (auth\.users|public\.profiles) while they run/);
      expect(await vetBySandbox(db, one(STUDY_GOALS))).toBeNull();
      expect((await db.query<{ n: number }>('select count(*)::int n from auth.users'))[0].n).toBe(1);
    } finally { await db.close(); }
  });
});

describe('the built-in denylist', () => {
  it('denies every built-in that runs SQL given as text, found by scanning pg_proc', async () => {
    const db = await stubSandbox({ empty: true });
    try {
      // pg_catalog functions with an input argument named like a query (query, sql, select, stmt, statement, command,
      // cursor), a refcursor or a table/schema to read (tbl, schema) argument, any *_to_xml*, and the two whose C code
      // runs a query from text without naming it so (ts_rewrite's and ts_stat's).
      const found = (await db.query<{ n: string }>(`select distinct p.proname::text n from pg_catalog.pg_proc p
        where p.pronamespace = 'pg_catalog'::regnamespace and (
          exists (select 1 from unnest(coalesce(p.proargnames, '{}'), coalesce(p.proargmodes, pg_catalog.array_fill('i'::"char", array[pg_catalog.cardinality(coalesce(p.proargnames, '{}'))]))) a(name, mode)
            where a.mode in ('i', 'b', 'v') and a.name ~* '^(query|sql|select|stmt|statement|command|cursor|sqlquery|tbl|schema)$')
          or 'pg_catalog.refcursor'::pg_catalog.regtype = any (p.proargtypes::pg_catalog.oid[])
          or p.proname ~ '_to_xml' or p.prosrc in ('tsquery_rewrite_query', 'ts_stat1', 'ts_stat2'))
        order by 1`)).map(r => r.n);
      for (const n of ['ts_rewrite', 'ts_stat', 'query_to_xml', 'query_to_xmlschema', 'query_to_xml_and_xmlschema', 'cursor_to_xml', 'cursor_to_xmlschema',
        'table_to_xml', 'table_to_xmlschema', 'table_to_xml_and_xmlschema', 'schema_to_xml', 'schema_to_xmlschema', 'schema_to_xml_and_xmlschema',
        'database_to_xml', 'database_to_xmlschema', 'database_to_xml_and_xmlschema']) {
        expect(found, n).toContain(n);
        expect(deniedBuiltin(n), n).toBe(true);
        expect(vetMigrations(one(`create view v with (security_invoker = true) as select ${n} as x;`)), n).toMatch(/contains/);
      }
      expect(found.filter(n => !deniedBuiltin(n))).toEqual([]);
      expect(await vetBySandbox(db, one("create function f(q tsquery) returns tsquery language sql as $$ select ts_rewrite(q, 'select 1') $$; create table n (q tsquery default ts_rewrite('a'::tsquery, 'select ''a''::tsquery, ''b''::tsquery'));"
        + " alter table n enable row level security; create policy p on n for select using (true);"))).toMatch(/ts_rewrite\(tsquery,text\), a built-in that acts outside the row/);
    } finally { await db.close(); }
  });

  it('denies what acts outside the row and allows the everyday built-ins', async () => {
    const db = await stubSandbox({ empty: true });
    try {
      const names = (await db.query<{ n: string }>("select distinct proname::text n from pg_catalog.pg_proc where pronamespace = 'pg_catalog'::regnamespace"))
        .map(r => r.n);
      const denied = names.filter(deniedBuiltin);
      for (const n of ['setval', 'nextval', 'pg_advisory_lock', 'pg_try_advisory_lock', 'lo_import', 'lo_unlink', 'loread', 'lowrite', 'pg_read_file',
        'pg_read_binary_file', 'pg_ls_dir', 'pg_stat_file', 'pg_terminate_backend', 'pg_cancel_backend', 'set_config', 'pg_notify', 'pg_sleep',
        'query_to_xml', 'table_to_xml', 'ts_stat', 'pg_reload_conf', 'pg_switch_wal', 'pg_create_logical_replication_slot', 'pg_logical_emit_message',
        'pg_stat_reset', 'pg_export_snapshot', 'brin_summarize_range', 'gin_clean_pending_list', 'setseed', 'pg_input_is_valid', 'pg_input_error_info'])
        expect(denied, n).toContain(n);
      for (const n of ['now', 'lower', 'upper', 'length', 'char_length', 'gen_random_uuid', 'jsonb_build_object', 'to_tsvector', 'date_trunc',
        'current_setting', 'btrim', 'abs', 'round', 'timezone', 'array_length', 'random'])
        expect(names.filter(x => !deniedBuiltin(x)), n).toContain(n);
      // A volatile built-in that is not on VOLATILE_OK is refused too, denylisted or not.
      expect(VOLATILE_OK.has('pg_relation_size') || deniedBuiltin('pg_relation_size')).toBe(false);
      for (const fn of ['pg_sleep(0)', "pg_read_file('x')", "pg_stat_file('x')", 'lo_creat(-1)', "set_config('x', 'y', true)",
        'pg_try_advisory_lock(1)', "query_to_xml('select 1', true, true, '')", "pg_relation_size('essays')",
        "pg_input_is_valid('1', 'int4')", "(pg_input_error_info('x', 'int4')).message"])
        expect(await vetBySandbox(db, one(`alter table essays add column z text default (${fn})::text;`)), fn).toMatch(/built-in/);
      expect(await vetBySandbox(db, one('alter table essays add column z timestamptz default clock_timestamp();'))).toMatch(/rewrite/);
      expect(await vetBySandbox(db, one("alter table essays add column z text default lower('X');"))).toBeNull();
    } finally { await db.close(); }
  });
});
