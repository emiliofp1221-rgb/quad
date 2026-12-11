// Setup-day helper: talks to the databases with connection strings typed at a hidden prompt,
// so no password lands in shell history, argv or anyone's chat.
//   node scripts/setup-db.mjs notebook     load sql/schema.sql + sql/supabase.sql into quad-company (twice: proves it re-runs)
//   node scripts/setup-db.mjs quad-check   read-only facts about Quad's production database
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import postgres from 'postgres';

const here = dirname(fileURLToPath(import.meta.url));
const harness = join(here, '..');

function ask(question, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.startsWith(question)) process.stdout.write(question); };
    rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer.trim()); });
  });
}

function connect(url) {
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error('That is not a postgresql:// connection string.');
  return postgres(url, { ssl: 'require', max: 1, onnotice: () => {} });
}

async function notebook() {
  const url = process.env.NOTEBOOK_URL || (await ask('quad-company connection string (hidden): ', true));
  const email = await ask('Your email (the owner who signs in to the dashboard): ', false);
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('That does not look like an email.');
  const schema = readFileSync(join(harness, 'sql/schema.sql'), 'utf8');
  const supa = readFileSync(join(harness, 'sql/supabase.sql'), 'utf8')
    .replace(":'owner_email'", `'${email.replace(/'/g, "''")}'`);
  const sql = connect(url);
  try {
    for (const pass of [1, 2]) {
      await sql.begin(async (tx) => { await tx.unsafe(schema); await tx.unsafe(supa); });
      console.log(`pass ${pass}: schema.sql + supabase.sql applied in one transaction`);
    }
    const [s] = await sql`select count(*)::int as n from settings`;
    const [o] = await sql`select count(*)::int as n from private.owner`;
    console.log(`settings rows: ${s.n}, owner rows: ${o.n}`);
  } finally { await sql.end(); }
}

async function quadCheck() {
  const url = process.env.QUAD_DB_URL || (await ask('Quad production connection string (hidden): ', true));
  const sql = connect(url);
  try {
    const [v] = await sql`select current_setting('server_version_num')::int as v`;
    console.log(`server_version_num ${v.v} -> PROD_MAJOR_VERSION ${Math.floor(v.v / 10000)}`);
    const [u] = await sql`select count(*)::int as n from auth.users`;
    console.log(`auth.users: ${u.n}`);
    const names = await sql`select tablename from pg_tables where schemaname = 'public' order by tablename`;
    const counts = [];
    for (const { tablename } of names) {
      const [c] = await sql`select count(*)::int as n from ${sql('public.' + tablename)}`;
      if (c.n > 0) counts.push(`${tablename}=${c.n}`);
    }
    console.log(`public tables with rows (exact, ${names.length} tables): ` + (counts.join(', ') || 'none'));
    const local = readdirSync(join(harness, '../../supabase/migrations')).filter((f) => /^\d+_.*\.sql$/.test(f)).map((f) => f.split('_')[0]);
    const remote = (await sql`select version from supabase_migrations.schema_migrations`).map((r) => r.version);
    const missing = local.filter((x) => !remote.includes(x));
    const extra = remote.filter((x) => !local.includes(x));
    console.log(`migrations: ${local.length} local, ${remote.length} applied; not applied: ${missing.join(' ') || 'none'}; remote-only: ${extra.join(' ') || 'none'}`);
  } finally { await sql.end(); }
}

const cmd = process.argv[2];
const run = cmd === 'notebook' ? notebook : cmd === 'quad-check' ? quadCheck : null;
if (!run) { console.error('usage: node scripts/setup-db.mjs notebook|quad-check'); process.exit(2); }
run().catch((e) => { console.error('FAILED:', String(e.message).replace(/postgres(ql)?:\/\/[^\s]+/g, '[url]')); process.exit(1); });
