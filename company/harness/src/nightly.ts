import { mkdir, writeFile, appendFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sql } from './db.js';
import { parseAudit, recordAdvisories } from './signals/advisories.js';
import { creditsReady, type ParseApi } from './credits/client.js';
import { findDuplicates } from './credits/dedupe.js';
import { weeklyDigest } from './credits/digest.js';

export const TABLES = ['settings', 'employees', 'work_items', 'messages', 'reviews', 'decisions', 'jobs', 'shifts',
  'events', 'usage', 'notebooks', 'roadmap', 'daily_summaries'];
/** Tables that only grow: exported a page at a time, one NDJSON file per month of this column. */
const MONTHLY: Record<string, string> = { work_items: 'created_at', messages: 'created_at', reviews: 'created_at',
  decisions: 'created_at', jobs: 'created_at', shifts: 'started_at' };
/** Small tables: one NDJSON file each. */
const WHOLE = ['settings', 'employees', 'usage', 'notebooks', 'roadmap', 'daily_summaries'];
/** Rows per query: memory stays bounded however large a table grows. */
export const PAGE = 2000;
/** With no fresh backup, old events are pruned only past this size: losing old raw events beats the notebook filling up. */
export const FORCE_COMPACT_BYTES = 300 * 1024 * 1024;

/** Whole UTC days only: a day is summarised and pruned once, after all of it is older than 30 days. */
export function compactCutoff(now: Date): Date {
  const back = new Date(now.getTime() - 30 * 86_400_000);
  return new Date(Date.UTC(back.getUTCFullYear(), back.getUTCMonth(), back.getUTCDate()));
}

export async function compactEvents(sql: Sql, now: Date): Promise<number> {
  const cutoff = compactCutoff(now);
  await sql.q(
    `insert into daily_summaries (day, employee, shifts, tokens, tools)
     select (s.started_at at time zone 'UTC')::date, s.employee, count(*)::int, coalesce(sum(s.total_tokens),0), coalesce(sum(e.tools),0)::int
       from shifts s
       left join (select shift, count(*) filter (where kind = 'tool') as tools from events group by shift) e on e.shift = s.id
      where s.started_at < $1
      group by 1, 2
     on conflict (day, employee) do nothing`, [cutoff]);
  const gone = await sql.q<{ id: number }>('delete from events where at < $1 returning id', [cutoff]);
  try {
    await sql.q('update settings set db_bytes = pg_database_size(current_database()) where id = 1');
  } catch { /* not available everywhere */ }
  return gone.length;
}

/** The notebook's size in bytes, or null where the database can't say. */
async function dbBytes(sql: Sql): Promise<number | null> {
  try { return Number((await sql.q<{ b: string }>('select pg_database_size(current_database())::text as b'))[0].b); } catch { return null; }
}

/**
 * Compaction after the nightly backup. When the backup was pushed, old events are summarised and pruned as always.
 * When it failed, they are kept (they are in no backup yet) unless the notebook has grown past `forceBytes`: then the
 * company keeps running at the cost of raw events over 30 days old. Returns the events pruned, or null if none were.
 */
export async function compactAfterBackup(sql: Sql, now: Date, backupOk: boolean, forceBytes = FORCE_COMPACT_BYTES): Promise<number | null> {
  if (!backupOk) {
    const size = await dbBytes(sql);
    if (size == null || size < forceBytes) return null;
  }
  return compactEvents(sql, now);
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const month = (d: Date) => d.toISOString().slice(0, 7);

/**
 * The nightly backup, as NDJSON a page at a time (no file or query grows with the whole table):
 * - events/YYYY-MM-DD.ndjson for each day compaction will prune tonight (older days were backed up before they went);
 * - work_items, messages, reviews, decisions, jobs and shifts as <table>/YYYY-MM.ndjson (unchanged months rewrite the
 *   same bytes, so git stores nothing new for them);
 * - the small tables as <table>.ndjson.
 * GitHub refuses files over 100 MB; a month of one table stays far below that.
 */
export async function exportTables(sql: Sql, dir: string, now: Date = new Date()): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  // The old one-file-per-table format: whole tables in memory, and a push GitHub refuses once a file passes 100 MB.
  for (const f of await readdir(dir)) if (/^[a-z_]+\.json$/.test(f)) await rm(join(dir, f), { force: true });
  const written = new Set<string>();
  const put = async (rel: string, lines: string[]) => {
    await mkdir(join(dir, rel, '..'), { recursive: true });
    const text = lines.map(l => l + '\n').join('');
    if (written.has(rel)) await appendFile(join(dir, rel), text);
    else { written.add(rel); await writeFile(join(dir, rel), text); }
  };
  const paged = async (table: string, where: string, params: unknown[], file: (row: Record<string, unknown>) => string) => {
    for (let last = 0; ;) {
      const rows = await sql.q<Record<string, unknown> & { id: number }>(
        `select * from ${table} where id > $1${where ? ` and ${where}` : ''} order by id limit ${PAGE}`, [last, ...params]);
      const byFile = new Map<string, string[]>();
      for (const r of rows) {
        const f = file(r);
        byFile.set(f, [...(byFile.get(f) ?? []), JSON.stringify(r)]);
      }
      for (const [f, lines] of byFile) await put(f, lines);
      if (rows.length < PAGE) break;
      last = Number(rows[rows.length - 1].id);
    }
  };
  for (const t of WHOLE) {
    const rows = await sql.q(`select * from ${t} order by 1`);
    await put(`${t}.ndjson`, rows.map(r => JSON.stringify(r)));
  }
  for (const [t, col] of Object.entries(MONTHLY)) await paged(t, '', [], r => `${t}/${month(new Date(r[col] as Date))}.ndjson`);
  await paged('events', 'at < $2', [compactCutoff(now)], r => `events/${day(new Date(r.at as Date))}.ndjson`);
  return [...written].sort();
}

async function tableExists(sql: Sql, name: string): Promise<boolean> {
  const [r] = await sql.q<{ t: string | null }>('select to_regclass($1)::text as t', [name]);
  return r.t != null;
}

export interface SignalsDeps {
  sql: Sql; env: NodeJS.ProcessEnv; now?: Date;
  /** The app's `npm audit --json` output (runAudit on the repository root in production). */
  audit: () => Promise<string>;
  api?: ParseApi;
  log?: (line: string) => void;
}

/**
 * The nightly signal jobs, after the backup: dependency advisories, duplicate detection and the weekly digest. Each is
 * skipped when its table or secret is missing, logs one line, and can fail without stopping the others. Never throws.
 */
export async function nightlySignals(d: SignalsDeps): Promise<void> {
  const log = d.log ?? (s => console.log(s));
  const now = d.now ?? new Date();
  const step = async (name: string, needs: { table: string; key?: boolean }, run: () => Promise<string>) => {
    try {
      if (!(await tableExists(d.sql, needs.table))) return log(`${name}: skipped, the ${needs.table} table is missing`);
      if (needs.key && !creditsReady(d.env)) return log(`${name}: skipped, ANTHROPIC_API_KEY is not set`);
      log(`${name}: ${await run()}`);
    } catch (e) {
      log(`${name}: failed: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 300)}`);
    }
  };
  const credits = { sql: d.sql, env: d.env, now, api: d.api };
  await step('advisories', { table: 'advisories' }, async () => {
    const rows = parseAudit(await d.audit());
    await recordAdvisories(d.sql, rows, now);
    return `${rows.length} open`;
  });
  await step('duplicates', { table: 'credits_ledger', key: true }, async () => {
    const r = await findDuplicates(credits);
    return r.checked ? `checked ${r.checked} new items, posted ${r.posted} notes` : 'skipped, nothing new was filed';
  });
  await step('digest', { table: 'credits_ledger', key: true }, async () => {
    const r = await weeklyDigest(credits);
    return r === 'posted' ? 'posted' : r === 'not due' ? 'not due yet (weekly)' : "skipped, the notebook does not allow 'digest' messages yet";
  });
}
