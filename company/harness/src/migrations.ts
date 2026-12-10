/**
 * Vetting of database migrations before the release tool applies them. Migrations may only add.
 *
 * The SQL is normalised first: comments are stripped, quoted names are unquoted, case is folded, and the text is
 * split into statements without being fooled by ';' inside '…' strings or $tag$…$tag$ bodies. Each statement must
 * start with an allowed form. The statement and every body inside it (and, for functions, the string bodies) are
 * then searched for words that remove data or structure, and for any use of the auth or storage schemas.
 */

interface Stmt { text: string; bodies: string[]; strings: string[] }
interface Parsed { file: string; stmt: Stmt; code: string; head: string }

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
const bare = (name: string) => name.replace(/^public\./, '');

const ALLOWED_START = [
  /^create table\b/, /^create (unique )?index\b/, /^create view\b/, /^create type\b/, /^create sequence\b/,
  /^create policy\b/, /^create trigger\b/, /^create (or replace )?function\b/, /^alter table\b/, /^comment on\b/, /^grant\b/,
];

/** Words that remove data or structure, or run SQL built at run time, wherever they appear. */
const FORBIDDEN = /\b(drop|delete|truncate|rename|disable|execute|revoke|dblink\w*|query_to_xml\w*|set_config|pg_read_\w+|pg_terminate_backend|lo_(import|export|unlink|put|from_bytea))\b/;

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
  if (/^grant\b/.test(t)) t = t.replace(/^grant .*? on /, 'grant privileges on ');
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

/** Why one statement isn't allowed, or null. `created`: objects the change's migrations create. */
function vetStatement(p: Parsed, created: Set<string>, rls: Set<string>): string | null {
  const t = p.stmt.text;
  if (!ALLOWED_START.some(re => re.test(t)))
    return 'is not one of the allowed forms (create table/index/view/type/sequence/policy/trigger/function, alter table … add column, alter table … enable row level security, comment on, grant)';
  let depth = 0;
  for (const ch of t) if ((depth += ch === '(' ? 1 : ch === ')' ? -1 : 0) < 0) break;
  if (depth !== 0) return 'has unbalanced parentheses';
  const scan = `${permitted(t)} ; ${permitted(p.code)}`;
  const bad = FORBIDDEN.exec(scan);
  if (bad) return `contains "${bad[1]}"`;
  if (/\b(auth|storage)\b/.test(scan)) return 'touches the auth or storage schema (only auth.uid(), auth.jwt(), auth.role(), auth.email() and references auth.users may be used)';
  const alters = (scan.match(/\balter\b/g) ?? []).length;
  if (alters > (t.startsWith('alter ') ? 1 : 0)) return 'alters something other than adding a column or turning on row level security';
  if (p.code && /\b(create|grant)\b/.test(p.code)) return 'creates or grants something from inside a body';
  if (/^create (or replace )?function\b/.test(t) && (!/\blanguage (plpgsql|sql)\b/.test(t) || /\blanguage (?!plpgsql\b|sql\b)/.test(t)))
    return 'is a function not written in plpgsql or sql';

  if (t.startsWith('alter table')) {
    const m = new RegExp(`^alter table (if exists )?(only )?${NAME} (.+)$`).exec(t);
    if (!m) return 'is an alter table that could not be read';
    const rest = m[4];
    if (rest === 'enable row level security') { rls.add(bare(m[3])); return null; }
    for (const part of topLevel(rest)) {
      if (!/^add column\b/.test(part)) return 'may only add columns (alter table … add column) or enable row level security';
      if (/\bnot null\b/.test(part) && !/\bdefault\b/.test(part)) return 'adds a not null column without a default, which fails on a table with rows';
    }
  }
  if (t.startsWith('grant')) {
    const m = /^grant .+? on (.+?) to .+$/.exec(t);
    if (!m) return 'grants a role rather than privileges on an object';
    for (const raw of topLevel(m[1].replace(/^(table|sequence|function|view) /, ''))) {
      const obj = bare(raw.replace(/^(table|sequence|function|view) /, '').replace(/\s*\(.*\)$/, '').trim());
      if (!created.has(obj)) return `grants on ${obj}, which this change does not create (grant only on new objects)`;
    }
  }
  return null;
}

/**
 * Why a change's migrations can't be applied, or null when every statement only adds.
 * Rules that span files (row level security needs a policy, grant only on new objects) look at all of them together.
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
        const c = bodyCode(b);
        if (c == null) return `${f.name}: a body in "${s.text.slice(0, 80)}" could not be read.`;
        codes.push(c);
      }
      parsed.push({ file: f.name, stmt: s, code: codes.join(' ; '), head: s.text.slice(0, 80) });
    }
  }
  const created = new Set<string>(), policies = new Set<string>(), rls = new Set<string>();
  for (const { stmt: { text: t } } of parsed) {
    const m = new RegExp(`^create (table (if not exists )?|view |sequence (if not exists )?|type |(or replace )?function )${NAME}`).exec(t);
    if (m) created.add(bare(m[5]));
    const pm = new RegExp(`^create policy \\S+ on (only )?${NAME}`).exec(t);
    if (pm) policies.add(bare(pm[2]));
  }
  for (const p of parsed) {
    const why = vetStatement(p, created, rls);
    if (why) return `${p.file}: "${p.head}" ${why}.`;
  }
  for (const table of rls)
    if (!policies.has(table)) return `Row level security is turned on for ${table} with no create policy on it in this change, which would lock everyone out.`;
  return null;
}

/** One migration on its own: a reason it can't be applied, or null. */
export const vetMigration = (sql: string): string | null => vetMigrations([{ name: 'The migration', sql }]);
