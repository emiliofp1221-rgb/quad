/**
 * The semantic migration gate: vet by effect, not by text.
 *
 * The change's new migrations run inside one transaction on a sandbox Postgres that already holds main's schema. The
 * catalog is read before and after, and the transaction is always rolled back. Postgres itself has resolved every
 * syntax trick (attribute notation, casts, operators, subqueries, `if not exists`) into catalog rows by then, so the
 * rules below look at what the migration did, not at how it was spelled:
 *
 * 1. Nothing that existed may change or disappear: functions, relations (owner, ACL, RLS flags, options, storage),
 *    columns, defaults, constraints, indexes, policies, triggers, rules and views, types, sequences, publications.
 *    Some catalogs may not change at all (schemas, roles, default privileges, extensions, casts, operators, …).
 * 2. Every new index, default, constraint, policy and trigger on an existing table, every new column type on one, and
 *    every new view may use only allowed built-ins (pg_catalog functions minus DENIED_BUILTINS, and volatile ones only
 *    from VOLATILE_OK), auth.uid(), auth.jwt() and auth.role(), types made of those, and its own table. No user
 *    function and no other relation. A policy on an existing table must be restrictive and may not read any table.
 * 3. Every new table has row level security on and at least one policy.
 * 4. No new security definer function is executable by PUBLIC or anon, and its body names no function but built-ins
 *    (minus DENIED_BUILTINS) and auth.*: it runs as its owner, so any other function it reached would too.
 *
 * Writes to existing tables while the migration runs are let through, as production would run them, and found from
 * what they leave: the transaction's own row counters (pg_stat_xact_all_tables, blind to triggers and
 * session_replication_role, counting rolled-back savepoints) and the ROW EXCLUSIVE lock every write statement takes
 * on its target, held to the end even when no row was touched (the sandbox's tables are empty) and whatever
 * track_counts says. Truncate and other rewrites show as a new relfilenode.
 */

/** One connection to the sandbox. Everything runs on it, in order. */
export interface SandboxDb {
  /** One statement; rows as objects. */
  query<T = Record<string, unknown>>(text: string): Promise<T[]>;
  /** Any number of statements in one call (the simple protocol). */
  exec(text: string): Promise<void>;
}

export interface MigrationFile { name: string; sql: string }

/** The only trigger functions a new trigger may run: built-ins that compute on the row and nothing else. A trigger runs
 *  as whoever causes it, the table owner included (through a foreign key cascade, which skips row level security), so
 *  no user-defined trigger function is allowed at all. */
export const BUILTIN_TRIGGER_FUNCTIONS = new Set(['suppress_redundant_updates_trigger', 'tsvector_update_trigger', 'tsvector_update_trigger_column']);

/** Objects with a lower OID were made by initdb: they are Postgres's own built-ins. */
const FIRST_USER_OID = 16384;

/** Volatile built-ins a default, check, index, policy or view may still call: they only make up a value. */
export const VOLATILE_OK = new Set(['random', 'random_normal', 'gen_random_uuid', 'uuidv4', 'uuidv7', 'clock_timestamp', 'timeofday']);

/** Built-ins that act outside the row, whatever their volatility: sequences, locks, files, large objects, other
 *  backends, settings, notifications, run-SQL-from-text, replication and server administration. */
export const DENIED_BUILTINS: RegExp[] = [
  /^(setval|nextval|currval|lastval)$/,
  /^pg_(try_)?advisory/,
  /^lo_/, /^lo(read|write)$/,
  /^pg_(read|write)/, /^pg_.*file/, /^pg_ls_/,
  /^dblink/,
  /^pg_(terminate|cancel)_backend$/,
  /^set_config$/, /^pg_notify$/, /^pg_sleep/, /^setseed$/,
  // Built-ins that run SQL given as text, or build and run it (see the pg_proc scan in test/sandbox.test.ts).
  /^(query|cursor|table|schema|database)_to_xml/, /^ts_stat$/, /^ts_rewrite$/,
  /^pg_reload_conf$/, /^pg_rotate_logfile/, /^pg_switch_wal$/, /^pg_promote$/, /^pg_create_restore_point$/,
  /^pg_(start_|stop_)?backup/, /^pg_wal_/, /replication/, /_slot/, /^pg_logical_/,
  /^pg_stat_reset/, /^pg_log_backend/, /^pg_export_snapshot$/, /^pg_import_system_collations$/,
  /^binary_upgrade_/, /^pg_extension_config_dump$/, /^pg_nextoid$/,
  /^(gin_clean_pending_list|brin_summarize|brin_desummarize)/,
  // Run any type's input function on text built at run time: a way to reach functions the catalog never records.
  /^pg_input_(is_valid|error_info)$/,
];
export const deniedBuiltin = (name: string) => DENIED_BUILTINS.some(re => re.test(name));

const AUTH_FUNCTIONS = new Set(['uid', 'jwt', 'role']);

interface Row { k: string; v: string; d: string; n?: string }
type Snapshot = Map<string, Map<string, Row>>;

const describe = (cat: string, oid = 'x.oid') => `pg_catalog.pg_describe_object('pg_catalog.${cat}'::pg_catalog.regclass, ${oid}, 0)`;
const whole = (cat: string) => `select x.oid::text k, x::text v, ${describe(cat)} d from pg_catalog.${cat} x`;

/** Catalogs a migration may not add to, change or remove from. */
const FROZEN: [string, string][] = [
  ['schema', whole('pg_namespace')],
  ['extension', whole('pg_extension')],
  ['event trigger', whole('pg_event_trigger')],
  ['cast', whole('pg_cast')],
  ['operator', whole('pg_operator')],
  ['operator class', whole('pg_opclass')],
  ['operator family', whole('pg_opfamily')],
  ['operator of a family', whole('pg_amop')],
  ['support function of a family', whole('pg_amproc')],
  ['access method', whole('pg_am')],
  ['language', whole('pg_language')],
  ['conversion', whole('pg_conversion')],
  ['collation', whole('pg_collation')],
  ['text search configuration', whole('pg_ts_config')],
  ['text search dictionary', whole('pg_ts_dict')],
  ['text search parser', whole('pg_ts_parser')],
  ['text search template', whole('pg_ts_template')],
  ['foreign-data wrapper', whole('pg_foreign_data_wrapper')],
  ['foreign server', whole('pg_foreign_server')],
  ['transform', whole('pg_transform')],
  ['large object', whole('pg_largeobject_metadata')],
  ['extended statistics object', whole('pg_statistic_ext')],
  ['default privilege', whole('pg_default_acl')],
  ['publication', whole('pg_publication')],
  ['schema publication', whole('pg_publication_namespace')],
  ['aggregate', `select x.aggfnoid::pg_catalog.oid::text k, x::text v, 'aggregate ' || x.aggfnoid::text d from pg_catalog.pg_aggregate x`],
  ['role', `select x.oid::text k, (x.rolname, x.rolsuper, x.rolinherit, x.rolcreaterole, x.rolcreatedb, x.rolcanlogin, x.rolreplication,
    x.rolbypassrls, x.rolconnlimit, x.rolvaliduntil, x.rolconfig)::text v, 'role ' || x.rolname d from pg_catalog.pg_roles x`],
  ['role membership', `select (x.roleid, x.member, x.grantor)::text k, x::text v,
    'membership of ' || x.member::pg_catalog.regrole::text || ' in ' || x.roleid::pg_catalog.regrole::text d from pg_catalog.pg_auth_members x`],
  ['role setting', `select (x.setdatabase, x.setrole)::text k, x::text v, 'settings of role ' || x.setrole::text d from pg_catalog.pg_db_role_setting x`],
  ['database', `select x.oid::text k, (x.datname, x.datacl, x.datconnlimit, x.datallowconn)::text v, 'database ' || x.datname d
    from pg_catalog.pg_database x where x.datname = pg_catalog.current_database()`],
];

/** Catalogs whose existing rows may not change or disappear. New rows are checked by the rules further down. */
const KEPT: [string, string][] = [
  ['function', `select x.oid::text k, x::text v, x.oid::pg_catalog.regprocedure::text d, x.proname::text n from pg_catalog.pg_proc x`],
  ['relation', `select x.oid::text k, (x.relname, x.relnamespace, x.reltype, x.reloftype, x.relowner, x.relam, x.reltablespace,
    x.relpersistence, x.relkind, x.relrowsecurity, x.relforcerowsecurity, x.relreplident, x.relispartition, x.relacl, x.reloptions,
    x.relpartbound)::text v, ${describe('pg_class')} d from pg_catalog.pg_class x`],
  ['storage', `select x.oid::text k, x.relfilenode::text v, ${describe('pg_class')} d from pg_catalog.pg_class x where x.relkind in ('r', 'p', 'm')`],
  ['column', `select (x.attrelid, x.attnum)::text k, (x.attname, x.atttypid, x.atttypmod, x.attndims, x.attnotnull, x.atthasdef, x.attidentity,
    x.attgenerated, x.attisdropped, x.attcollation, x.attacl, x.attoptions)::text v,
    'column ' || x.attname::text || ' of ' || x.attrelid::pg_catalog.regclass::text d from pg_catalog.pg_attribute x where x.attnum > 0`],
  ['default', whole('pg_attrdef')],
  ['constraint', whole('pg_constraint')],
  ['index', `select x.indexrelid::text k, x::text v, ${describe('pg_class', 'x.indexrelid')} d from pg_catalog.pg_index x`],
  ['policy', whole('pg_policy')],
  ['trigger', whole('pg_trigger')],
  ['rule', whole('pg_rewrite')],
  ['type', whole('pg_type')],
  ['enum label', `select x.oid::text k, x::text v, 'label ' || x.enumlabel::text || ' of type ' || x.enumtypid::pg_catalog.regtype::text d from pg_catalog.pg_enum x`],
  ['sequence', `select x.seqrelid::text k, x::text v, ${describe('pg_class', 'x.seqrelid')} d from pg_catalog.pg_sequence x`],
  ['sequence value', `select c.oid::text k, case when pg_catalog.has_sequence_privilege(c.oid, 'SELECT,USAGE')
    then coalesce(pg_catalog.pg_sequence_last_value(c.oid)::text, '') else '?' end v, 'the value of ' || ${describe('pg_class', 'c.oid')} d
    from pg_catalog.pg_class c where c.relkind = 'S' and c.relpersistence <> 't'`],
  ['publication member', whole('pg_publication_rel')],
  ['inheritance', `select (x.inhrelid, x.inhparent)::text k, x::text v,
    x.inhrelid::pg_catalog.regclass::text || ' inheriting from ' || x.inhparent::pg_catalog.regclass::text d from pg_catalog.pg_inherits x`],
];

async function snapshot(db: SandboxDb): Promise<Snapshot> {
  const snap: Snapshot = new Map();
  for (const [name, text] of [...FROZEN, ...KEPT]) snap.set(name, new Map((await db.query<Row>(text)).map(r => [r.k, r])));
  return snap;
}

/** The first existing object the migrations changed or dropped, or the first addition to a frozen catalog. */
function changedExisting(before: Snapshot, after: Snapshot): string | null {
  const frozen = new Set(FROZEN.map(([n]) => n));
  for (const [name, rows] of before) {
    const now = after.get(name)!;
    for (const [k, r] of rows) {
      const a = now.get(k);
      if (!a) return `drop ${r.d}. A migration may only add; nothing that exists may be dropped`;
      if (a.v !== r.v) return `change ${r.d}. A migration may only add; nothing that exists may change`;
    }
    if (frozen.has(name)) for (const [k, a] of now)
      if (!rows.has(k)) return `add ${a.d}. A migration may not add a${/^[aeiou]/.test(name) ? 'n' : ''} ${name}`;
  }
  return null;
}

/** An existing table whose storage was replaced: a rewrite recomputes every row while the migration runs (a volatile
 *  default, alter column type … using …), and whatever that runs leaves no other trace in the catalog. */
function rewritten(before: Snapshot, after: Snapshot): string | null {
  for (const [k, r] of before.get('storage')!) {
    const a = after.get('storage')!.get(k);
    if (a && a.v !== r.v) return `rewrite ${r.d}, recomputing every existing row while they run (a volatile default or alter column … type). `
      + 'Add the column without a volatile default, or put the data in a new table';
  }
  return null;
}

/** OIDs that a stored expression (a pg_node_tree) refers to, by kind. */
function treeRefs(tree: string) {
  const ids = (re: RegExp) => [...tree.matchAll(re)].flatMap(m => m[1].trim().split(/\s+/)).filter(x => x && x !== '0');
  return {
    functions: ids(/:(?:funcid|opfuncid|hashfuncid|negfuncid|aggfnoid|winfnoid|inRangeFunc|startInRangeFunc|endInRangeFunc|tsmhandler) (\d+)/g),
    operators: [...ids(/:(?:opno|eqop|sortop) (\d+)/g), ...ids(/:opnos \(o([\d ]+)\)/g)],
    relations: ids(/:relid (\d+)/g),
    sequences: ids(/:seqid (\d+)/g),
    types: [...ids(/:[a-z_]*(?:type|typid|typeid) (\d+)/gi), ...ids(/:[a-z_]*types \(o([\d ]+)\)/gi)],
  };
}

interface Attached {
  /** pg_depend's classid for the object: pg_class, pg_attrdef, pg_constraint, pg_policy, pg_trigger or pg_rewrite. */
  cls: string;
  oid: string;
  what: string;
  tree: string;
  /** Relations it may depend on: its own table, plus a foreign key's other table and index. */
  rels: Set<string>;
  /** A view's rule may read any table or view (the view must be security_invoker). */
  view?: boolean;
  /** The trigger's own constraint, for foreign key triggers. */
  constraint?: string;
}

/** Answers "is this allowed?" about functions, operators, relations and types in the sandbox, with a cache. */
function checker(db: SandboxDb, oldFunctions: Set<string>) {
  const one = async <T>(text: string) => (await db.query<T>(text))[0];
  const num = (oid: string) => { if (!/^\d+$/.test(oid)) throw new Error(`not an oid: ${oid}`); return oid; };
  const fnCache = new Map<string, Promise<string | null>>();
  const typeSeen = new Set<string>();

  const fn = (oid: string): Promise<string | null> => {
    let p = fnCache.get(oid);
    if (!p) fnCache.set(oid, p = (async () => {
      const f = await one<{ name: string; nsp: string; vol: string; d: string }>(`select p.proname::text name, n.nspname::text nsp, p.provolatile::text vol,
        p.oid::pg_catalog.regprocedure::text d from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace where p.oid = ${num(oid)}`);
      if (!f) return `calls function ${oid}, which does not exist`;
      if (f.nsp === 'auth' && AUTH_FUNCTIONS.has(f.name) && oldFunctions.has(oid)) return null;
      if (Number(oid) >= FIRST_USER_OID || f.nsp !== 'pg_catalog')
        return `calls ${f.d}, which is not a built-in (only built-ins and auth.uid(), auth.jwt(), auth.role() may run there)`;
      if (deniedBuiltin(f.name)) return `calls ${f.d}, a built-in that acts outside the row`;
      if (f.vol === 'v' && !VOLATILE_OK.has(f.name)) return `calls ${f.d}, a volatile built-in that is not on the allowed list`;
      return null;
    })());
    return p;
  };

  /** A new trigger's function: one of BUILTIN_TRIGGER_FUNCTIONS, or for a foreign key's own (internal) triggers a
   *  built-in RI_FKey_ function. */
  const triggerFn = async (oid: string, internal = false): Promise<string | null> => {
    const f = await one<{ name: string; nsp: string; trig: boolean; d: string }>(`select p.proname::text name, n.nspname::text nsp,
      p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype trig, p.oid::pg_catalog.regprocedure::text d
      from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace where p.oid = ${num(oid)}`);
    if (!f) return `runs function ${oid}, which does not exist`;
    if (Number(oid) >= FIRST_USER_OID || f.nsp !== 'pg_catalog' || !f.trig
      || !(internal ? /^RI_FKey_/.test(f.name) : BUILTIN_TRIGGER_FUNCTIONS.has(f.name)))
      return `runs ${f.d}; a trigger may run only ${[...BUILTIN_TRIGGER_FUNCTIONS].join(', ')} (a trigger runs as whoever causes it, `
        + 'the table owner too, so no user-defined trigger function is allowed)';
    return null;
  };

  const operator = async (oid: string): Promise<string | null> => {
    const o = await one<{ code: string; d: string }>(`select o.oprcode::pg_catalog.oid::text code, ${describe('pg_operator', 'o.oid')} d
      from pg_catalog.pg_operator o where o.oid = ${num(oid)}`);
    if (!o) return `uses operator ${oid}, which does not exist`;
    if (Number(oid) >= FIRST_USER_OID) return `uses ${o.d}, which is not a built-in operator`;
    return fn(o.code);
  };

  /** Types made only of built-ins: a domain's checks and default, a composite's columns, an array's element, a range's functions. */
  const type = async (oid: string): Promise<string | null> => {
    if (Number(oid) < FIRST_USER_OID || typeSeen.has(oid)) return null;
    typeSeen.add(oid);
    const t = await one<{ typtype: string; base: string; elem: string; rel: string; funcs: string; tree: string; d: string }>(`select t.typtype::text,
      t.typbasetype::text base, t.typelem::text elem, t.typrelid::text rel, coalesce(t.typdefaultbin::text, '') tree,
      array[t.typinput, t.typoutput, t.typreceive, t.typsend, t.typmodin, t.typmodout, t.typanalyze, t.typsubscript]::pg_catalog.oid[]::text funcs,
      pg_catalog.format_type(t.oid, null) d from pg_catalog.pg_type t where t.oid = ${num(oid)}`);
    if (!t) return null;
    if ((t.funcs.match(/\d+/g) ?? []).some(f => f !== '0' && Number(f) >= FIRST_USER_OID)) return `uses type ${t.d}, whose input or output functions are not built-ins`;
    const inner = async (why: string | null) => why && `uses type ${t.d}, which ${why}`;
    let why = await inner(await tree(t.tree, false));
    if (why) return why;
    for (const sub of [t.base, t.elem]) if (sub !== '0' && (why = await type(sub))) return why;
    for (const c of await db.query<{ tree: string }>(`select coalesce(conbin::text, '') tree from pg_catalog.pg_constraint where contypid = ${num(oid)}`))
      if ((why = await inner(await tree(c.tree, false)))) return why;
    if (t.rel !== '0')
      for (const a of await db.query<{ typ: string }>(`select atttypid::text typ from pg_catalog.pg_attribute where attrelid = ${num(t.rel)} and attnum > 0 and not attisdropped`))
        if ((why = await type(a.typ))) return why;
    for (const r of await db.query<{ sub: string; canon: string; diff: string }>(`select rngsubtype::text sub, rngcanonical::pg_catalog.oid::text canon,
      rngsubdiff::pg_catalog.oid::text diff from pg_catalog.pg_range where rngtypid = ${num(oid)} or rngmultitypid = ${num(oid)}`)) {
      if ((why = await type(r.sub))) return why;
      for (const f of [r.canon, r.diff]) if (f !== '0' && (why = await inner(await fn(f)))) return why;
    }
    return null;
  };

  const relkind = async (oid: string) =>
    (await one<{ k: string; d: string }>(`select relkind::text k, ${describe('pg_class', 'oid')} d from pg_catalog.pg_class where oid = ${num(oid)}`))
    ?? { k: '?', d: `relation ${oid}` };

  /** A stored expression: every function, operator and type in it allowed, and no relation it may not read. */
  async function tree(text: string, view: boolean): Promise<string | null> {
    const r = treeRefs(text);
    let why: string | null;
    for (const f of r.functions) if ((why = await fn(f))) return why;
    for (const o of r.operators) if ((why = await operator(o))) return why;
    if (r.sequences.length) return 'uses a sequence';
    for (const rel of r.relations) {
      const k = await relkind(rel);
      if (!view || !'rvpfm'.includes(k.k)) return `reads ${k.d}; a policy, index, default or check on an existing table may not read any table, not even its own`;
    }
    for (const t of r.types) if ((why = await type(t))) return why;
    return null;
  }

  /** pg_depend's view of the object: user functions, types, relations, operator classes and the like. */
  async function depends(o: Attached): Promise<string | null> {
    const deps = await db.query<{ rc: string; ref: string; what: string }>(`select d.refclassid::pg_catalog.regclass::text rc, d.refobjid::text ref,
      pg_catalog.pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) what from pg_catalog.pg_depend d
      where d.classid = 'pg_catalog.${o.cls}'::pg_catalog.regclass and d.objid = ${num(o.oid)}`);
    let why: string | null;
    for (const dep of deps) {
      switch (dep.rc) {
        case 'pg_proc': if ((why = await fn(dep.ref))) return why; break;
        case 'pg_operator': if ((why = await operator(dep.ref))) return why; break;
        case 'pg_type': if ((why = await type(dep.ref))) return why; break;
        case 'pg_class': {
          if (o.rels.has(dep.ref)) break;
          if (o.view && 'rvpfm'.includes((await relkind(dep.ref)).k)) break;
          return `depends on ${dep.what}; it may use only its own table`;
        }
        case 'pg_constraint': if (dep.ref !== o.constraint) return `depends on ${dep.what}`; break;
        case 'pg_collation': case 'pg_namespace': break;
        case 'pg_opclass': case 'pg_opfamily': case 'pg_am': case 'pg_ts_config': case 'pg_ts_dict':
          if (Number(dep.ref) >= FIRST_USER_OID) return `uses ${dep.what}, which is not a built-in`;
          break;
        default: return `depends on ${dep.what}, which the gate does not recognise`;
      }
    }
    return null;
  }

  const attached = async (o: Attached) => (await tree(o.tree, !!o.view)) ?? (await depends(o));
  return { fn, triggerFn, operator, type, attached, tree };
}

/**
 * Why a new security definer function's body is not allowed, or null. It runs as its owner, so it may name no function
 * but built-ins (minus DENIED_BUILTINS) and auth.*: not main's functions (an invoker writer wrapped in a definer runs as
 * the owner for every signed-in user), not the change's own, not by attribute notation, and no dynamic SQL. The body is
 * text, so this is a word scan against the catalog's names; it errs toward refusing.
 */
async function definerBody(db: SandboxDb, oid: string, self: string): Promise<string | null> {
  const [f] = await db.query<{ body: string | null }>(`select coalesce(nullif(p.prosrc, ''), pg_catalog.pg_get_function_sqlbody(p.oid)) body
    from pg_catalog.pg_proc p where p.oid = ${/^\d+$/.test(oid) ? oid : 'null'}`);
  const body = (f?.body ?? '').toLowerCase().replace(/"/g, '').replace(/\bauth\s*\.\s*[a-z_][a-z0-9_$]*\s*\(/g, ' (');
  if (/(^|[^a-z0-9_$])execute($|[^a-z0-9_$])/.test(body)) return 'runs SQL built at run time (execute), which could reach any function';
  const user = await db.query<{ n: string; one: boolean }>(`select pg_catalog.lower(p.proname::text) n, pg_catalog.bool_or(p.pronargs = 1) one
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where p.oid >= ${FIRST_USER_OID} and s.nspname <> 'auth' group by 1`);
  const calls = new Set(user.map(u => u.n).filter(n => n !== self.toLowerCase()));
  const attrs = new Set(user.filter(u => u.one).map(u => u.n).filter(n => n !== self.toLowerCase()));
  for (const m of body.matchAll(/([a-z_][a-z0-9_$]*)\s*\(/g)) {
    if (calls.has(m[1])) return `calls ${m[1]}(), which is not a built-in; a security definer body may call only built-ins and auth.*`;
    if (deniedBuiltin(m[1])) return `calls ${m[1]}(), a built-in that acts outside the row`;
  }
  for (const m of body.matchAll(/\.\s*([a-z_][a-z0-9_$]*)(?![a-z0-9_$])(?!\s*\()/g))
    if (attrs.has(m[1])) return `names ${m[1]} after a dot, which can call that function (attribute notation)`;
  return null;
}

/** Rules 2 to 4, and the other places new objects can reach existing ones. */
async function newObjects(db: SandboxDb, before: Snapshot, after: Snapshot): Promise<string | null> {
  const keys = (name: string) => new Set(before.get(name)!.keys());
  const oldRels = keys('relation'), oldTypes = keys('type'), oldColumns = keys('column'), oldFunctions = keys('function');
  const isNew = (name: string) => (k: string) => !before.get(name)!.has(k);
  const oldNames = new Set([...before.get('function')!.values()].map(r => r.n));
  const check = checker(db, oldFunctions);
  const user = (col: string) => `${col} >= ${FIRST_USER_OID}`;
  let why: string | null;

  // New relations: in public, views security_invoker, tables with row level security and a policy.
  const classes = await db.query<{ oid: string; kind: string; nsp: string; rls: boolean; force: boolean; opts: string; policies: number; d: string }>(`
    select c.oid::text oid, c.relkind::text kind, n.nspname::text nsp, c.relrowsecurity rls, c.relforcerowsecurity force, coalesce(c.reloptions::text, '') opts,
      (select count(*) from pg_catalog.pg_policy p where p.polrelid = c.oid)::int policies, ${describe('pg_class', 'c.oid')} d
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace where ${user('c.oid')}`);
  for (const c of classes.filter(c => !oldRels.has(c.oid))) {
    if (c.nsp !== 'public' && !(c.nsp === 'pg_toast' && 'ti'.includes(c.kind))) return `create ${c.d} outside the public schema`;
    if (c.kind === 'm') return `create ${c.d}; a materialized view runs its query during the migration`;
    if (c.kind === 'f') return `create ${c.d}; foreign tables are not allowed`;
    if (c.kind === 'v' && !/\bsecurity_invoker=(t|true|y|yes|on|1)\b/i.test(c.opts))
      return `create ${c.d} without security_invoker = true, so it would read as its owner and skip row level security`;
    if (c.force) return `force row level security on ${c.d}, so its policies would also run as its owner (in a cascade, say)`;
    if ('rp'.includes(c.kind) && (!c.rls || c.policies < 1))
      return `create ${c.d} without row level security and a policy, so the anon key could reach it. Add: alter table … enable row level security; and a create policy`;
  }

  // New functions: in public, no new name next to an existing one, and security definer not open to PUBLIC or anon.
  const procs = await db.query<{ oid: string; name: string; nsp: string; definer: boolean; open: boolean; d: string }>(`
    select p.oid::text oid, p.proname::text name, n.nspname::text nsp, p.prosecdef definer, p.oid::pg_catalog.regprocedure::text d,
      exists(select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
        where a.privilege_type = 'EXECUTE' and (a.grantee = 0 or a.grantee in (select r.oid from pg_catalog.pg_roles r where r.rolname = 'anon'))) open
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace where ${user('p.oid')}`);
  for (const p of procs.filter(p => !oldFunctions.has(p.oid))) {
    if (p.nsp !== 'public') return `create function ${p.d} outside the public schema`;
    if (oldNames.has(p.name)) return `create ${p.d}, which shares its name with an existing function and could change which one existing code calls`;
    if (p.definer && p.open)
      return `create the security definer function ${p.d} with EXECUTE for PUBLIC or anon, so anyone could call it over the API. Follow it with: revoke execute on function ${p.d} from public, anon;`;
    if (p.definer && (why = await definerBody(db, p.oid, p.name))) return `create the security definer function ${p.d}, whose body ${why}`;
  }
  const types = await db.query<{ oid: string; nsp: string; d: string }>(`select t.oid::text oid, n.nspname::text nsp, pg_catalog.format_type(t.oid, null) d
    from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace where ${user('t.oid')}`);
  for (const t of types.filter(t => !oldTypes.has(t.oid))) if (t.nsp !== 'public') return `create type ${t.d} outside the public schema`;

  // A new partitioned table's key expressions run on every row it routes, the owner's cascades included.
  for (const k of await db.query<{ rel: string; tree: string }>(`select partrelid::text rel, coalesce(partexprs::text, '') tree
    from pg_catalog.pg_partitioned_table where ${user('partrelid')}`))
    if (!oldRels.has(k.rel) && (why = await check.tree(k.tree, false))) return `partition a new table by an expression that ${why}`;

  // Rewrite rules: only the _RETURN rule of a new view, and that view may use only built-ins.
  for (const r of await db.query<{ oid: string; rel: string; name: string; tree: string; d: string }>(`select r.oid::text oid, r.ev_class::text rel,
    r.rulename::text name, r.ev_action::text || ' ' || coalesce(r.ev_qual::text, '') tree, ${describe('pg_rewrite', 'r.oid')} d
    from pg_catalog.pg_rewrite r where ${user('r.oid')}`)) {
    if (!isNew('rule')(r.oid)) continue;
    if (r.name !== '_RETURN') return `create ${r.d}; rules rewrite other queries and are not allowed`;
    if ((why = await check.attached({ cls: 'pg_rewrite', oid: r.oid, what: r.d, tree: r.tree, rels: new Set([r.rel]), view: true })))
      return `create ${r.d}, which ${why}`;
  }

  // Every new index (and exclusion or partial-index predicate), on any table: a new table's indexes are computed in its
  // owner's cascades too, and cascades chain, so there is no safe shape of new table to exempt.
  for (const i of await db.query<{ oid: string; rel: string; tree: string; con: string; d: string }>(`select i.indexrelid::text oid, i.indrelid::text rel,
    coalesce(i.indexprs::text, '') || ' ' || coalesce(i.indpred::text, '') tree, ${describe('pg_class', 'i.indexrelid')} d,
    coalesce((select c.oid::text from pg_catalog.pg_constraint c where c.conindid = i.indexrelid and c.conrelid = i.indrelid
      and c.contype in ('p', 'u', 'x') limit 1), '0') con
    from pg_catalog.pg_index i where ${user('i.indexrelid')}`))
    if (isNew('index')(i.oid)
      && (why = await check.attached({ cls: 'pg_class', oid: i.oid, what: i.d, tree: i.tree, rels: new Set([i.rel]), constraint: i.con })))
      return `create ${i.d}, which ${why}`;

  // Every new default and generated column, on any table; an existing column's default may not change. The one
  // exception: a new serial column's nextval of its own new sequence.
  for (const a of await db.query<{ oid: string; rel: string; num: string; tree: string; serial: boolean; d: string }>(`select a.oid::text oid,
    a.adrelid::text rel, a.adnum::text num, a.adbin::text tree, ${describe('pg_attrdef', 'a.oid')} d,
    exists (select 1 from pg_catalog.pg_depend s where s.classid = 'pg_catalog.pg_class'::pg_catalog.regclass and s.refobjid = a.adrelid
      and s.refobjsubid = a.adnum and s.deptype = 'a' and s.objid >= ${FIRST_USER_OID}
      and pg_catalog.pg_get_expr(a.adbin, a.adrelid) = 'nextval(' || pg_catalog.quote_literal(s.objid::pg_catalog.regclass::text) || '::regclass)') serial
    from pg_catalog.pg_attrdef a where ${user('a.oid')}`)) {
    if (!isNew('default')(a.oid)) continue;
    if (oldColumns.has(`(${a.rel},${a.num})`)) return `set ${a.d}, an existing column. A migration may only add`;
    if (a.serial && !oldRels.has(a.rel)) continue;
    if ((why = await check.attached({ cls: 'pg_attrdef', oid: a.oid, what: a.d, tree: a.tree, rels: new Set([a.rel]) })))
      return `add ${a.d}, which ${why}`;
  }

  // Every new column, on any table: its type may hide checks (domains) or functions (ranges).
  for (const col of await db.query<{ k: string; rel: string; typ: string; d: string }>(`select (a.attrelid, a.attnum)::text k, a.attrelid::text rel,
    a.atttypid::text typ, 'column ' || a.attname::text || ' of ' || a.attrelid::pg_catalog.regclass::text d
    from pg_catalog.pg_attribute a where a.attnum > 0 and not a.attisdropped and a.attrelid >= ${FIRST_USER_OID}`))
    if (!oldColumns.has(col.k) && (why = await check.type(col.typ))) return `add ${col.d}, which ${why}`;

  // Every new constraint, on any table or domain.
  const constraints = await db.query<{ oid: string; type: string; rel: string; frel: string; idx: string; typ: string; del: string; upd: string;
    tree: string; ops: string; d: string }>(`select c.oid::text oid, c.contype::text type, c.conrelid::text rel, c.confrelid::text frel,
    c.conindid::text idx, c.contypid::text typ, c.confdeltype::text del, c.confupdtype::text upd, coalesce(c.conbin::text, '') tree,
    concat_ws(' ', c.conpfeqop::text, c.conppeqop::text, c.conffeqop::text, c.conexclop::text) ops, ${describe('pg_constraint', 'c.oid')} d
    from pg_catalog.pg_constraint c where ${user('c.oid')}`);
  const newConstraints = new Map(constraints.filter(c => isNew('constraint')(c.oid)).map(c => [c.oid, c]));
  for (const c of newConstraints.values()) {
    if (c.type === 't') continue; // a constraint trigger: judged with the triggers below
    if (c.type === 'f' && oldRels.has(c.rel) && /[cd]/.test(c.del + c.upd))
      return `add ${c.d}, which changes rows of an existing table when the other row changes (cascade or set default); use set null, restrict or no action`;
    for (const op of c.ops.match(/\d+/g) ?? []) if ((why = await check.operator(op))) return `add ${c.d}, which ${why}`;
    const rels = new Set([c.rel, c.frel, c.idx].filter(x => x !== '0'));
    if ((why = await check.attached({ cls: 'pg_constraint', oid: c.oid, what: c.d, tree: c.tree, rels }))) return `add ${c.d}, which ${why}`;
  }

  // Policies on existing tables: restrictive, built-ins only, no table reads (not even of their own table).
  for (const p of await db.query<{ oid: string; rel: string; permissive: boolean; tree: string; d: string }>(`select p.oid::text oid,
    p.polrelid::text rel, p.polpermissive permissive, coalesce(p.polqual::text, '') || ' ' || coalesce(p.polwithcheck::text, '') tree,
    ${describe('pg_policy', 'p.oid')} d from pg_catalog.pg_policy p where ${user('p.oid')}`)) {
    if (!isNew('policy')(p.oid) || !oldRels.has(p.rel)) continue;
    if (p.permissive) return `add ${p.d}, a permissive policy on an existing table, which widens who can reach it; only restrictive policies may be added there`;
    if ((why = await check.attached({ cls: 'pg_policy', oid: p.oid, what: p.d, tree: p.tree, rels: new Set([p.rel]) })))
      return `add ${p.d}, which ${why}`;
  }

  // Every new trigger, on any table: triggers fire as whoever causes them, the owner included (through a cascade, say),
  // so only an allowed built-in trigger function, and a condition of built-ins.
  for (const t of await db.query<{ oid: string; fn: string; internal: boolean; tree: string; d: string }>(`select t.oid::text oid,
      t.tgfoid::text fn, t.tgisinternal internal, coalesce(t.tgqual::text, '') tree, ${describe('pg_trigger', 't.oid')} d
      from pg_catalog.pg_trigger t where ${user('t.oid')}`)) {
    if (!isNew('trigger')(t.oid) || t.internal) continue;
    if ((why = await check.triggerFn(t.fn))) return `add ${t.d}, which ${why}`;
    if ((why = await check.tree(t.tree, false))) return `add ${t.d}, whose condition ${why}`;
  }

  // Triggers on existing tables: a new foreign key's own triggers, or a built-in trigger function.
  for (const t of await db.query<{ oid: string; rel: string; fn: string; con: string; crel: string; internal: boolean; tree: string; d: string }>(`
    select t.oid::text oid, t.tgrelid::text rel, t.tgfoid::text fn, t.tgconstraint::text con, t.tgconstrrelid::text crel, t.tgisinternal internal,
      coalesce(t.tgqual::text, '') tree, ${describe('pg_trigger', 't.oid')} d from pg_catalog.pg_trigger t where ${user('t.oid')}`)) {
    if (!isNew('trigger')(t.oid) || !oldRels.has(t.rel)) continue;
    const fk = t.internal && newConstraints.get(t.con)?.type === 'f';
    if ((why = await check.triggerFn(t.fn, t.internal))) return `add ${t.d} to an existing table, which ${why}`;
    if (!fk && (why = await check.attached({ cls: 'pg_trigger', oid: t.oid, what: t.d, tree: t.tree, rels: new Set([t.rel, t.crel].filter(x => x !== '0')),
      constraint: t.con })))
      return `add ${t.d} to an existing table, which ${why}`;
  }

  // Realtime and inheritance may not reach existing tables.
  for (const p of await db.query<{ oid: string; rel: string; d: string }>(`select x.oid::text oid, x.prrelid::text rel, ${describe('pg_publication_rel')} d
    from pg_catalog.pg_publication_rel x`))
    if (isNew('publication member')(p.oid) && oldRels.has(p.rel)) return `add ${p.d}; only tables the change creates may be published`;
  for (const [k, r] of after.get('inheritance')!)
    if (isNew('inheritance')(k) && (k.match(/\d+/g) ?? []).some(oid => oldRels.has(oid))) return `make ${r.d}; inheritance may not touch existing tables`;
  return null;
}

/** This transaction's inserted/updated/deleted row counts for every table outside the system schemas, by oid. */
async function writes(db: SandboxDb): Promise<Map<string, { n: string; d: string }>> {
  const rows = await db.query<{ k: string; n: string; d: string }>(`select s.relid::text k,
    pg_catalog.concat_ws('/', s.n_tup_ins, s.n_tup_upd, s.n_tup_del) n, ${describe('pg_class', 's.relid')} d
    from pg_catalog.pg_stat_xact_all_tables s where s.schemaname not in ('pg_catalog', 'information_schema', 'pg_toast')
    and s.schemaname !~ '^pg_(toast_)?temp'`);
  return new Map(rows.map(r => [r.k, { n: r.n, d: r.d }]));
}

/** Existing relations (outside the system schemas) this transaction holds ROW EXCLUSIVE on: the lock every INSERT,
 *  UPDATE, DELETE and MERGE takes on its target, even when it touches no row, whatever triggers, session_replication_role
 *  or track_counts say. Only the end of the transaction or rolling back the savepoint that took it (which undoes the
 *  write too) releases it. DDL takes other modes. */
async function writeLocks(db: SandboxDb): Promise<{ k: string; d: string }[]> {
  return db.query<{ k: string; d: string }>(`select distinct c.oid::text k, ${describe('pg_class', 'c.oid')} d
    from pg_catalog.pg_locks l join pg_catalog.pg_class c on c.oid = l.relation join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where l.locktype = 'relation' and l.pid = pg_catalog.pg_backend_pid() and l.mode = 'RowExclusiveLock' and c.relkind <> 'S'
    and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)'`);
}

/**
 * Why the change's migrations can't be released, judged by what they do to a copy of main's database, or null.
 * `db` must be a connection to a sandbox that holds main's schema and nothing else of value: the migrations run on it
 * for real, then everything is rolled back.
 */
export async function vetBySandbox(db: SandboxDb, migrations: MigrationFile[]): Promise<string | null> {
  const files = [...migrations].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const say = (why: string) => `On a copy of main's database, the migrations ${why}.`;
  const existingData = 'Nothing in a migration may change existing data';
  await db.exec('begin isolation level repeatable read');
  try {
    // Writes are let through, exactly as production would run them, and judged afterwards by what they left. (A trigger
    // that raised on each write stopped the write in the sandbox only; a migration that caught the error and reset the
    // trigger's record left no trace here while its write went through in production.)
    await db.exec('set local search_path = pg_catalog, pg_temp');
    const xid = (await db.query<{ x: string }>('select pg_catalog.txid_current()::text x'))[0].x;
    const writesBefore = await writes(db);
    const before = await snapshot(db);
    const existing = new Set(before.get('relation')!.keys());
    await db.exec('set local search_path to default');
    for (const f of files) {
      try {
        await db.exec(f.sql);
      } catch (e) {
        return `${f.name} fails on a copy of main's database: ${String((e as Error)?.message ?? e).slice(0, 300)}`;
      }
    }
    try {
      await db.exec('reset role; reset session authorization; set local search_path = pg_catalog, pg_temp');
      const [now] = await db.query<{ x: string; replication: string }>(`select pg_catalog.txid_current()::text x,
        pg_catalog.current_setting('session_replication_role') replication`);
      if (now.x !== xid) return say('end or replace the transaction they run in (commit, rollback or the like), which a migration may not do');
      if (now.replication !== 'origin') return say('turn off triggers with session_replication_role, which a migration may not do');
      // This transaction's own row counters for every table that existed. They count each row inserted, updated or
      // deleted whatever triggers or session_replication_role say, even inside a rolled-back savepoint, and cover tables
      // this session can neither trigger nor read (auth.*, storage.* in real Supabase).
      const writesAfter = await writes(db);
      for (const [rel, n] of writesBefore) {
        const a = writesAfter.get(rel);
        if (a && a.n !== n.n) return say(`write to ${n.d} while they run (rows inserted/updated/deleted went from ${n.n} to ${a.n}). ${existingData}`);
      }
      // The counters see only rows, and the sandbox's tables are empty (main's migrations, no data), so also: did any
      // write statement run against an existing table at all. A superuser can't turn this off as with track_counts.
      for (const l of await writeLocks(db)) if (existing.has(l.k))
        return say(`write to ${l.d} while they run (an INSERT, UPDATE, DELETE or MERGE ran on it, even if no row was there). ${existingData}`);
      const after = await snapshot(db);
      const why = await newObjects(db, before, after) ?? rewritten(before, after) ?? changedExisting(before, after);
      return why ? say(why) : null;
    } catch (e) {
      return `The sandbox could not read the catalog after the migrations ran, so they are refused: ${String((e as Error)?.message ?? e).slice(0, 300)}`;
    }
  } finally {
    await db.exec('rollback').catch(() => {});
  }
}
