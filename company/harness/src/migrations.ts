/**
 * Vetting of database migrations before the release tool applies them. The rule: a migration may add objects and may
 * only narrow access, and nothing in it may run during the migration.
 *
 * The SQL is normalised first: comments are stripped, quoted names are unquoted, case is folded, and the text is
 * split into statements without being fooled by ';' inside '…' strings or $tag$…$tag$ bodies. Each statement must
 * start with an allowed form. The statement and every body inside it (and, for functions, the string bodies) are
 * then searched for words that remove data or structure, for writes, and for any use of the auth or storage schemas.
 * Anything that widens access (permissive policies, triggers, grants, realtime) is allowed only on objects the same
 * change creates, and the vetter cannot see the live database, so it errs toward refusing.
 */

interface Stmt { text: string; bodies: string[]; strings: string[] }
interface Parsed { file: string; stmt: Stmt; code: string; head: string; index: number }

/** Characters Postgres allows inside a name, so a `$` after one is part of the name, not a quote. */
const ident = (c: string | undefined) => !!c && /[a-z0-9_$\u0080-\uffff]/i.test(c);

/** Split SQL into normalised statements, or return why it can't be read. */
function split(src: string): Stmt[] | string {
  if (/u&\s*['"]/i.test(src)) return 'uses Unicode-escaped names or strings (U&), which hide what they say';
  const out: Stmt[] = [];
  let cur: Stmt = { text: '', bodies: [], strings: [] };
  const push = () => {
    cur.text = cur.text.replace(/\s+/g, ' ').trim();
    if (cur.text) out.push(cur);
    cur = { text: '', bodies: [], strings: [] };
  };
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (src.startsWith('--', i)) {
      const j = src.indexOf('\n', i);
      i = j < 0 ? n : j;
      cur.text += ' ';
      continue;
    }
    if (src.startsWith('/*', i)) { // Postgres block comments nest
      let depth = 1;
      i += 2;
      while (i < n && depth) {
        if (src.startsWith('/*', i)) { depth++; i += 2; } else if (src.startsWith('*/', i)) { depth--; i += 2; } else i++;
      }
      if (depth) return 'has a comment that never ends';
      cur.text += ' ';
      continue;
    }
    if (c === "'") {
      const escapes = /e/i.test(src[i - 1] ?? '') && !ident(src[i - 2]); // E'…' takes backslash escapes
      let j = i + 1, val = '';
      for (;;) {
        if (j >= n) return 'has a string that never ends';
        if (escapes && src[j] === '\\') { val += src.slice(j, j + 2); j += 2; continue; }
        if (src[j] === "'") { if (src[j + 1] === "'") { val += "'"; j += 2; continue; } break; }
        val += src[j++];
      }
      cur.strings.push(val);
      cur.text += "''";
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1, val = '';
      for (;;) {
        if (j >= n) return 'has a quoted name that never ends';
        if (src[j] === '"') { if (src[j + 1] === '"') { val += '"'; j += 2; continue; } break; }
        val += src[j++];
      }
      cur.text += val.toLowerCase().replace(/[^a-z0-9_$.]/g, '_');
      i = j + 1;
      continue;
    }
    if (c === '$' && !ident(src[i - 1])) {
      const m = /^\$([a-z_\u0080-\uffff][a-z0-9_\u0080-\uffff]*)?\$/i.exec(src.slice(i, i + 80));
      if (m) {
        const end = src.indexOf(m[0], i + m[0].length);
        if (end < 0) return `has a ${m[0]} body that never ends`;
        cur.bodies.push(src.slice(i + m[0].length, end));
        cur.text += ' $body$ ';
        i = end + m[0].length;
        continue;
      }
    }
    if (c === ';') { push(); i++; continue; }
    cur.text += c.toLowerCase();
    i++;
  }
  push();
  return out;
}

/** All the code of a body, nested $-bodies included, as one normalised string. Its '…' strings are data: they could
 *  only become code through execute or the functions FORBIDDEN names, which the scan refuses. */
function bodyCode(src: string, depth = 0): string | null {
  if (depth > 8) return null;
  const st = split(src);
  if (typeof st === 'string') return null;
  const parts: string[] = [];
  for (const s of st) {
    parts.push(s.text);
    for (const b of s.bodies) {
      const inner = bodyCode(b, depth + 1);
      if (inner == null) return null;
      parts.push(inner);
    }
  }
  return parts.join(' ; ');
}

const NAME = '([a-z0-9_$.]+)';
const bare = (name: string) => name.replace(/^public\./, '').replace(/\s*\(.*$/, '');

const ALLOWED_START = [
  /^create table\b/, /^create (unique )?index\b/, /^create (or replace )?view\b/, /^create type\b/, /^create sequence\b/,
  /^create policy\b/, /^create trigger\b/, /^create (or replace )?function\b/, /^alter table\b/,
  /^alter publication supabase_realtime add table\b/, /^comment on\b/, /^grant\b/, /^revoke\b/,
];
const FORMS = 'create table/index/view/type/sequence/policy/trigger/function, alter table … add column, '
  + 'alter table … enable row level security, alter publication supabase_realtime add table, comment on, grant, revoke';

/** Words that remove data or structure, or run SQL built at run time, wherever they appear. */
const FORBIDDEN = /\b(drop|rename|disable|execute|inherits|dblink\w*|query_to_xml\w*|set_config|pg_read_\w+|pg_terminate_backend|lo_(import|export|unlink|put|from_bytea))\b/;
/** Writes. Allowed only inside the body of a security-invoker function, which runs later as its caller. */
const WRITES = /\b(insert|update|delete|merge|truncate)\b/;

/** Functions a column default, generated column, check or index may call; and the keywords that come before '('. */
const SAFE_CALLS = new Set([
  'now', 'gen_random_uuid', 'uuid_generate_v4', 'extensions.uuid_generate_v4', 'clock_timestamp', 'statement_timestamp',
  'transaction_timestamp', 'timezone', 'lower', 'upper', 'length', 'char_length', 'octet_length', 'btrim', 'trim',
  'coalesce', 'nullif', 'greatest', 'least', 'cast', 'abs', 'round', 'date_trunc', 'extract', 'to_tsvector',
  'jsonb_build_object', 'json_build_object', 'jsonb_build_array', 'cardinality', 'array_length', 'auth_fn',
  // keywords and type modifiers, not calls
  'check', 'key', 'unique', 'default', 'as', 'identity', 'with', 'in', 'any', 'all', 'array', 'references', 'include',
  'using', 'where', 'btree', 'gin', 'gist', 'hash', 'brin', 'numeric', 'decimal', 'varchar', 'char', 'character',
  'varying', 'bit', 'varbit', 'time', 'timestamp', 'timestamptz', 'interval', 'float', 'vector', 'and', 'or', 'not',
]);

/** The first call in `expr` that is not a vetted built-in, or null. */
function unsafeCall(expr: string): string | null {
  for (const m of expr.matchAll(/([a-z_][a-z0-9_$.]*) ?\(/g)) if (!SAFE_CALLS.has(m[1])) return m[1];
  return null;
}

/** Neutralise the harmless phrases that use a forbidden word, so the scan doesn't trip on them. */
function permitted(text: string): string {
  let t = text
    .replace(/\bon (delete|update) (cascade|restrict|no action|set null|set default)\b/g, 'on change action')
    .replace(/\bauth ?\. ?(uid|jwt|role|email) ?\(/g, 'auth_fn(')
    .replace(/\breferences auth ?\. ?users\b/g, 'references auth_users');
  if (/^create trigger\b/.test(t)) {
    for (let k = 0; k < 4; k++) t = t.replace(/\b(before|after|instead of|or) (insert|update|delete|truncate)\b/g, '$1 event');
    t = t.replace(/\bexecute (function|procedure)\b/g, 'calls');
  }
  if (/^create policy\b/.test(t)) t = t.replace(/\bfor (all|select|insert|update|delete)\b/, 'for command');
  if (/^(grant|revoke)\b/.test(t)) t = t.replace(/^(grant|revoke) .*? on /, '$1 privileges on ');
  return t;
}

/** Split on commas that are not inside parentheses. */
function topLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    else if (text[i] === ',' && depth === 0) { parts.push(text.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

/** Index of the ')' that closes the '(' at `open`. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Names in a grant/revoke object list: `function f(int), g()` → f, g. */
const objectNames = (list: string) =>
  topLevel(list.replace(/^(table|sequence|function|view) /, '')).map(raw => bare(raw.replace(/^(table|sequence|function|view) /, '').trim()));

interface Change {
  /** Objects created by a plain create (not or replace), by name, with the position of the first. */
  created: Map<string, number>;
  /** Tables a policy is created on. */
  policies: Set<string>;
  /** Tables row level security is turned on for. */
  rls: Set<string>;
  /** Security definer functions, with the position they are created at. */
  definers: Map<string, number>;
  /** Per function: the position of the last revoke of execute from public, and from anon. */
  revoked: Map<string, { public: number; anon: number }>;
}

/** Why one statement isn't allowed, or null. */
function vetStatement(p: Parsed, c: Change): string | null {
  const t = p.stmt.text;
  if (!ALLOWED_START.some(re => re.test(t))) return `is not one of the allowed forms (${FORMS})`;
  let depth = 0;
  for (const ch of t) if ((depth += ch === '(' ? 1 : ch === ')' ? -1 : 0) < 0) break;
  if (depth !== 0) return 'has unbalanced parentheses';
  const head = permitted(t), code = permitted(p.code);
  const scan = `${head} ; ${code}`;
  const bad = FORBIDDEN.exec(scan);
  if (bad) return `contains "${bad[1]}"`;
  if (/\b(auth|storage)\b/.test(scan)) return 'touches the auth or storage schema (only auth.uid(), auth.jwt(), auth.role(), auth.email() and references auth.users may be used)';
  const alters = (scan.match(/\balter\b/g) ?? []).length;
  if (alters > (t.startsWith('alter ') ? 1 : 0)) return 'alters something other than adding a column or turning on row level security';
  if (p.code && /\b(create|grant|revoke)\b/.test(p.code)) return 'creates, grants or revokes something from inside a body';

  const fn = /^create (or replace )?function\b/.test(t);
  const definer = fn && /\bsecurity definer\b/.test(t);
  const w = WRITES.exec(head);
  if (w) return `writes data ("${w[1]}"), and nothing in a migration may run`;
  if (p.code && (!fn || definer)) {
    const bw = WRITES.exec(code);
    if (bw) return fn ? `is a security definer function that writes ("${bw[1]}"); a security definer body may only read` : `writes data ("${bw[1]}")`;
  }
  if (fn && (!/\blanguage (plpgsql|sql)\b/.test(t) || /\blanguage (?!plpgsql\b|sql\b)/.test(t)))
    return 'is a function not written in plpgsql or sql';

  const replace = /^create or replace (function|view) ([a-z0-9_$.]+)/.exec(t);
  if (replace) {
    const at = c.created.get(bare(replace[2]));
    if (at == null || at >= p.index)
      return `replaces ${bare(replace[2])}, which this change did not create first; use a plain create ${replace[1]} for something new`;
  }

  if (/^create table\b/.test(t)) {
    const m = new RegExp(`^create table (if not exists )?${NAME} ?\\(`).exec(t);
    if (!m) return 'must list its columns (create table … as, partition of and the like are refused)';
    const open = m[0].length - 1, close = closing(t, open);
    const tail = t.slice(close + 1).trim();
    if (tail && !/^with \([^()]*\)$/.test(tail)) return `has "${tail.slice(0, 40)}" after its columns; a new table may only list its columns`;
    const call = unsafeCall(permitted(t.slice(open + 1, close)).replace(/\breferences [a-z0-9_$.]+ ?\(/g, 'references ('));
    if (call) return `calls ${call}() in a column; defaults, checks and generated columns may only use built-ins`;
  }
  if (/^create (unique )?index\b/.test(t)) {
    const m = new RegExp(` on (only )?${NAME}(.*)$`).exec(t);
    if (!m) return 'is an index that could not be read';
    const call = unsafeCall(permitted(m[3]));
    if (call) return `calls ${call}() in an index; indexes may only use built-ins`;
  }
  if (/^create (or replace )?view\b/.test(t)) {
    const m = /^create (or replace )?view [a-z0-9_$.]+ (\([^()]*\) )?with \(([^()]*)\) as /.exec(t);
    if (!m || !/\bsecurity_invoker ?= ?(true|on|1|yes)\b/.test(m[3])) return 'is a view without with (security_invoker = true)';
  }
  if (/^create policy\b/.test(t)) {
    const m = new RegExp(`^create policy \\S+ on (only )?${NAME}(.*)$`).exec(t);
    if (!m) return 'is a policy that could not be read';
    if (!/^ as restrictive\b/.test(m[3]) && !c.created.has(bare(m[2])))
      return `is a permissive policy on ${bare(m[2])}, which this change does not create (only restrictive policies may be added to existing tables)`;
  }
  if (/^create trigger\b/.test(t)) {
    const m = new RegExp(`^create trigger \\S+ (before|after|instead of) .*? on (only )?${NAME}`).exec(t);
    if (!m) return 'is a trigger that could not be read';
    if (!c.created.has(bare(m[3]))) return `adds a trigger to ${bare(m[3])}, which this change does not create`;
  }
  if (t.startsWith('alter table')) {
    const m = new RegExp(`^alter table (if exists )?(only )?${NAME} (.+)$`).exec(t);
    if (!m) return 'is an alter table that could not be read';
    const rest = m[4];
    if (rest === 'enable row level security') return null;
    for (const part of topLevel(rest)) {
      if (!/^add column\b/.test(part)) return 'may only add columns (alter table … add column) or enable row level security';
      if (/\bnot null\b/.test(part) && !/\bdefault\b/.test(part)) return 'adds a not null column without a default, which fails on a table with rows';
      const call = unsafeCall(permitted(part).replace(/\breferences [a-z0-9_$.]+ ?\(/g, 'references ('));
      if (call) return `calls ${call}() in a new column, which would run on every existing row; use built-ins only`;
    }
  }
  if (t.startsWith('alter publication')) {
    for (const obj of objectNames(t.replace(/^alter publication supabase_realtime add table (only )?/, '')))
      if (!c.created.has(obj)) return `adds ${obj} to realtime, which this change does not create`;
  }
  if (t.startsWith('grant')) {
    const m = /^grant .+? on (.+?) to (.+)$/.exec(t);
    if (!m) return 'grants a role rather than privileges on an object';
    const to = topLevel(m[2].replace(/ with grant option$/, ''));
    for (const obj of objectNames(m[1])) {
      if (!c.created.has(obj)) return `grants on ${obj}, which this change does not create (grant only on new objects)`;
      if (c.definers.has(obj) && to.some(r => r === 'public' || r === 'anon'))
        return `grants the security definer function ${obj} to ${to.join(', ')}; keep it away from public and anon`;
    }
  }
  if (t.startsWith('revoke') && !/^revoke .+? on .+? from .+$/.test(t)) return 'revokes a role rather than privileges on an object';
  return null;
}

/** Parses the change, then collects what it creates in order. */
function collect(parsed: Parsed[]): Change {
  const c: Change = { created: new Map(), policies: new Set(), rls: new Set(), definers: new Map(), revoked: new Map() };
  for (const { stmt: { text: t }, index } of parsed) {
    const m = new RegExp(`^create (table (if not exists )?|view |sequence (if not exists )?|type |function )${NAME}`).exec(t);
    if (m && !c.created.has(bare(m[4]))) c.created.set(bare(m[4]), index);
    const f = new RegExp(`^create (or replace )?function ${NAME}`).exec(t);
    if (f && /\bsecurity definer\b/.test(t) && !c.definers.has(bare(f[2]))) c.definers.set(bare(f[2]), index);
    const pm = new RegExp(`^create policy \\S+ on (only )?${NAME}`).exec(t);
    if (pm) c.policies.add(bare(pm[2]));
    const rm = new RegExp(`^alter table (if exists )?(only )?${NAME} enable row level security$`).exec(t);
    if (rm) c.rls.add(bare(rm[3]));
    const rv = /^revoke (.+?) on function (.+?) from (.+)$/.exec(t);
    if (rv && /\b(execute|all)\b/.test(rv[1])) {
      const from = topLevel(rv[3].replace(/ (cascade|restrict)$/, ''));
      for (const name of objectNames(rv[2])) {
        const r = c.revoked.get(name) ?? { public: -1, anon: -1 };
        if (from.includes('public')) r.public = index;
        if (from.includes('anon')) r.anon = index;
        c.revoked.set(name, r);
      }
    }
  }
  return c;
}

/**
 * Why a change's migrations can't be applied, or null when they only add and only narrow access.
 * Rules that span files (row level security needs a policy, grant only on new objects, a security definer function
 * must be revoked from public and anon) look at all of them together, in file order.
 */
export function vetMigrations(files: { name: string; sql: string }[]): string | null {
  const parsed: Parsed[] = [];
  for (const f of files) {
    const st = split(f.sql);
    if (typeof st === 'string') return `${f.name} ${st}.`;
    for (const s of st) {
      const fn = /^create (or replace )?function\b/.test(s.text);
      const codes: string[] = [];
      for (const b of [...s.bodies, ...(fn ? s.strings : [])]) {
        const code = bodyCode(b);
        if (code == null) return `${f.name}: a body in "${s.text.slice(0, 80)}" could not be read.`;
        codes.push(code);
      }
      parsed.push({ file: f.name, stmt: s, code: codes.join(' ; '), head: s.text.slice(0, 80), index: parsed.length });
    }
  }
  const c = collect(parsed);
  for (const p of parsed) {
    const why = vetStatement(p, c);
    if (why) return `${p.file}: "${p.head}" ${why}.`;
  }
  for (const table of c.rls)
    if (!c.policies.has(table)) return `Row level security is turned on for ${table} with no create policy on it in this change, which would lock everyone out.`;
  for (const [name, at] of c.definers) {
    const r = c.revoked.get(name);
    if (!r || r.public < at || r.anon < at)
      return `${name} is security definer, so anyone could call it over the API. Follow it with: revoke execute on function ${name} from public, anon;`;
  }
  return null;
}

/** One migration on its own: a reason it can't be applied, or null. */
export const vetMigration = (sql: string): string | null => vetMigrations([{ name: 'The migration', sql }]);
