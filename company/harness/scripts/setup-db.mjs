// Setup-day helper: talks to the databases with connection strings typed at a hidden prompt,
// so no password lands in shell history, argv or anyone's chat.
//   node scripts/setup-db.mjs notebook     load sql/schema.sql + sql/supabase.sql into quad-company (twice: proves it re-runs)
//   node scripts/setup-db.mjs quad-check   read-only facts about Quad's production database
//   node scripts/setup-db.mjs quad-wipe    delete every account and all user data; keeps the college list
//   node scripts/setup-db.mjs owner-link   sign the owner in to the dashboard without an email (opens the link)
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

// Tables whose rows are not anyone's data: the college list and the billing settings.
const KEEP = ['schools_catalog', 'billing_config'];

async function quadWipe() {
  const url = process.env.QUAD_DB_URL || (await ask('Quad production connection string (hidden): ', true));
  const sql = connect(url);
  try {
    const all = (await sql`select tablename from pg_tables where schemaname = 'public' order by tablename`).map((r) => r.tablename);
    const wipe = all.filter((t) => !KEEP.includes(t));
    const count = async (q, t) => (await q`select count(*)::int as n from ${q('public.' + t)}`)[0].n;
    const [u] = await sql`select count(*)::int as n from auth.users`;
    const kept = {}; for (const t of KEEP) kept[t] = await count(sql, t);
    let rows = 0; for (const t of wipe) rows += await count(sql, t);
    console.log(`Will delete: ${u.n} accounts, and ${rows} rows across ${wipe.length} tables.`);
    console.log(`Will keep:   ${KEEP.map((t) => `${t}=${kept[t]}`).join(', ')}.`);
    const answer = await ask('This cannot be undone. Type  wipe quad  to go ahead (anything else stops): ', false);
    if (answer !== 'wipe quad') { console.log('Stopped. Nothing was deleted.'); return; }
    await sql.begin(async (tx) => {
      // Empty user data first, so no public row can block deleting the accounts; then empty again
      // in case a trigger on account deletion wrote a row.
      const truncate = `truncate ${wipe.map((t) => `public.${t}`).join(', ')} restrict`;
      await tx.unsafe(truncate);
      await tx`delete from auth.users`;
      await tx.unsafe(truncate);
      for (const t of KEEP) if ((await count(tx, t)) !== kept[t]) throw new Error(`${t} changed; rolled back, nothing deleted`);
      const [left] = await tx`select count(*)::int as n from auth.users`;
      if (left.n !== 0) throw new Error('accounts remain; rolled back, nothing deleted');
    });
    let after = 0; for (const t of wipe) after += await count(sql, t);
    const [ua] = await sql`select count(*)::int as n from auth.users`;
    console.log(`Done. accounts: ${ua.n}, rows left in wiped tables: ${after}, kept: ${KEEP.map((t) => `${t}=${kept[t]}`).join(', ')}.`);
    const files = await sql`select bucket_id, count(*)::int as n from storage.objects group by bucket_id order by bucket_id`;
    console.log('Uploaded files still in storage: ' + (files.map((f) => `${f.bucket_id}=${f.n}`).join(', ') || 'none'));
  } finally { await sql.end(); }
}

// Supabase's built-in mailer sends about two emails an hour. This asks Auth's admin API for the owner's
// sign-in link instead and opens it in the browser; the link is never printed.
async function ownerLink() {
  const ref = 'cdfwdoldqyhejhnobhsa';
  const site = 'https://quad-control-room.vercel.app';
  const key = await ask("quad-company secret key (service_role or sb_secret_…, hidden): ", true);
  const email = await ask('Your email (the owner): ', false);
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('That does not look like an email.');
  // A legacy service_role key is a JWT and also goes in Authorization; a new sb_secret_ key goes in apikey only.
  const h = { apikey: key, 'content-type': 'application/json', ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}) };
  const base = `https://${ref}.supabase.co/auth/v1/admin`;
  const made = await fetch(`${base}/users`, { method: 'POST', headers: h, body: JSON.stringify({ email, email_confirm: true }) });
  if (!made.ok && made.status !== 422) throw new Error(`creating the owner's account failed: HTTP ${made.status}`);
  const r = await fetch(`${base}/generate_link`, { method: 'POST', headers: h, body: JSON.stringify({ type: 'magiclink', email, redirect_to: site }) });
  if (!r.ok) throw new Error(`making the link failed: HTTP ${r.status}`);
  const body = await r.json();
  const link = body.action_link ?? body.properties?.action_link;
  if (!link || !link.startsWith(`https://${ref}.supabase.co/`)) throw new Error('Supabase did not return a sign-in link.');
  const { execFileSync } = await import('node:child_process');
  execFileSync('open', [link]);
  console.log('Opened your sign-in link in the browser. It works once, for one hour.');
}

const cmd = process.argv[2];
const run = { notebook, 'quad-check': quadCheck, 'quad-wipe': quadWipe, 'owner-link': ownerLink }[cmd];
if (!run) { console.error('usage: node scripts/setup-db.mjs notebook|quad-check|quad-wipe|owner-link'); process.exit(2); }
run().catch((e) => { console.error('FAILED:', String(e.message).replace(/postgres(ql)?:\/\/[^\s]+/g, '[url]').replace(/https:\/\/\S*token\S*/g, '[link]')); process.exit(1); });
