import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshNotebook, signalsNotebook, beforeSignals } from './helpers.js';
import { MODEL, type ParseApi } from '../src/credits/client.js';
import { compactEvents, exportTables, compactAfterBackup, nightlySignals, PAGE } from '../src/nightly.js';

describe('nightly', () => {
  it('summarises and deletes old events, keeping recent ones', async () => {
    const sql = await freshNotebook();
    await sql.q("insert into jobs (role, kind, priority) values ('hello','x',1)");
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'hello','sonnet','subscription',500,'2026-11-01'),(1,'hello','sonnet','subscription',70, now())");
    await sql.q("insert into events (shift, employee, kind, tool, at) values (1,'hello','tool','Read','2026-11-01'),(1,'hello','say',null,'2026-11-01'),(2,'hello','tool','Bash', now())");
    expect(await compactEvents(sql, new Date())).toBe(2);
    expect(await sql.q('select day::text, employee, shifts, tokens::int, tools from daily_summaries'))
      .toEqual([{ day: '2026-11-01', employee: 'hello', shifts: 1, tokens: 500, tools: 1 }]);
    expect(await sql.q('select 1 from events')).toHaveLength(1);
  });

  it('counts a whole day even when nightly runs on two consecutive nights', async () => {
    const sql = await freshNotebook();
    await sql.q("insert into jobs (role, kind, priority) values ('hello','x',1)");
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'hello','sonnet','subscription',100,'2026-11-01T02:00:00Z'),(1,'hello','sonnet','subscription',250,'2026-11-01T20:00:00Z')");
    await sql.q("insert into events (shift, employee, kind, tool, at) values (1,'hello','tool','Read','2026-11-01T02:00:00Z'),(2,'hello','tool','Bash','2026-11-01T20:00:00Z')");
    await compactEvents(sql, new Date('2026-12-01T04:17:00Z'));
    await compactEvents(sql, new Date('2026-12-02T04:17:00Z'));
    expect(await sql.q('select day::text, shifts, tokens::int, tools from daily_summaries'))
      .toEqual([{ day: '2026-11-01', shifts: 2, tokens: 350, tools: 2 }]);
    expect(await sql.q('select 1 from events')).toHaveLength(0);
  });

  it('groups days in UTC whatever the session time zone', async () => {
    const sql = await freshNotebook();
    await sql.q("set time zone 'America/Los_Angeles'");
    await sql.q("insert into jobs (role, kind, priority) values ('hello','x',1)");
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'hello','sonnet','subscription',100,'2026-11-01T02:00:00Z'),(1,'hello','sonnet','subscription',250,'2026-11-01T20:00:00Z')");
    await compactEvents(sql, new Date('2026-12-02T04:17:00Z'));
    expect(await sql.q('select day::text, shifts, tokens::int from daily_summaries'))
      .toEqual([{ day: '2026-11-01', shifts: 2, tokens: 350 }]);
  });

  it('exports every table as NDJSON: small tables whole, growing ones by month, events by day for the days pruned tonight', async () => {
    const sql = await freshNotebook();
    const dir = await mkdtemp(join(tmpdir(), 'bk-'));
    await writeFile(join(dir, 'messages.json'), '[]'); // the old format goes
    await sql.q("insert into jobs (role, kind, priority, created_at) values ('hello','x',1,'2026-10-03'),('hello','x',1,'2026-11-20')");
    await sql.q("insert into shifts (job, employee, model, billing, started_at) values (1,'hello','sonnet','subscription','2026-10-03')");
    await sql.q("insert into events (shift, employee, kind, at) values (1,'hello','tool','2026-10-03T05:00:00Z'),(1,'hello','say','2026-10-03T06:00:00Z'),(1,'hello','tool','2026-11-29T05:00:00Z')");
    const now = new Date('2026-12-01T04:17:00Z');
    const files = await exportTables(sql, dir, now);
    expect(files).toEqual(expect.arrayContaining(['settings.ndjson', 'usage.ndjson', 'jobs/2026-10.ndjson', 'jobs/2026-11.ndjson',
      'shifts/2026-10.ndjson', 'events/2026-10-03.ndjson']));
    expect(files.some(f => f.startsWith('events/2026-11'))).toBe(false); // recent events stay in the notebook, not yet in a backup
    expect(JSON.parse((await readFile(join(dir, 'settings.ndjson'), 'utf8')).trim()).usage_cap).toBe(0.5);
    expect((await readFile(join(dir, 'events/2026-10-03.ndjson'), 'utf8')).trim().split('\n')).toHaveLength(2);
    expect(await readdir(dir)).not.toContain('messages.json');
    // A second night rewrites the same files with the same bytes, never appending duplicates.
    const before = await readFile(join(dir, 'jobs/2026-10.ndjson'), 'utf8');
    await exportTables(sql, dir, now);
    expect(await readFile(join(dir, 'jobs/2026-10.ndjson'), 'utf8')).toBe(before);
  });

  it('pages through a large table instead of reading it whole', async () => {
    const sql = await freshNotebook();
    const dir = await mkdtemp(join(tmpdir(), 'bk-'));
    await sql.q(`insert into messages (author, body, created_at) select 'x', 'm' || g, '2026-11-01'::timestamptz + (g || ' minutes')::interval from generate_series(1, ${PAGE * 2 + 5}) g`);
    const seen: string[] = [];
    const spy = { ...sql, q: (t: string, p?: unknown[]) => { if (t.includes('from messages')) seen.push(t); return sql.q(t, p); } };
    await exportTables(spy as typeof sql, dir, new Date('2026-12-01'));
    expect(seen).toHaveLength(3);
    expect(seen.every(t => t.includes(`limit ${PAGE}`))).toBe(true);
    expect((await readFile(join(dir, 'messages/2026-11.ndjson'), 'utf8')).trim().split('\n')).toHaveLength(PAGE * 2 + 5);
  });

  it('after a failed backup, keeps old events unless the notebook is getting full', async () => {
    const sql = await freshNotebook();
    await sql.q("insert into jobs (role, kind, priority) values ('hello','x',1)");
    await sql.q("insert into shifts (job, employee, model, billing, started_at) values (1,'hello','sonnet','subscription','2026-10-01')");
    await sql.q("insert into events (shift, employee, kind, at) values (1,'hello','tool','2026-10-01')");
    const now = new Date('2026-12-01T04:17:00Z');
    expect(await compactAfterBackup(sql, now, false)).toBeNull();
    expect(await sql.q('select 1 from events')).toHaveLength(1);
    expect(await compactAfterBackup(sql, now, false, 1)).toBe(1); // over the size limit: prune anyway
    await sql.q("insert into events (shift, employee, kind, at) values (1,'hello','tool','2026-10-01')");
    expect(await compactAfterBackup(sql, now, true)).toBe(1);
  });
});

describe('nightly signals', { timeout: 60_000 }, () => {
  const AUDIT = JSON.stringify({ auditReportVersion: 2, vulnerabilities: { ws: { name: 'ws', severity: 'high',
    via: [{ name: 'ws', title: 'DoS', url: 'https://github.com/advisories/GHSA-1', severity: 'high' }], fixAvailable: true } } });
  const ok = vi.fn<ParseApi>(async () => ({ model: MODEL, stop_reason: 'end_turn', parsed_output: { duplicates: [], text: 'Quiet week.' },
    usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }) as never);
  const now = new Date('2026-12-11T04:17:00Z');

  it('skips each job cleanly when its table or secret is missing, one line each', async () => {
    const sql = await beforeSignals(await freshNotebook()); // a notebook from before the signals tables
    const log: string[] = [];
    const audit = vi.fn(async () => AUDIT);
    await nightlySignals({ sql, env: { ANTHROPIC_API_KEY: 'k' }, now, audit, api: ok, log: s => log.push(s) });
    expect(audit).not.toHaveBeenCalled();
    expect(ok).not.toHaveBeenCalled();
    expect(log).toEqual([
      'advisories: skipped, the advisories table is missing',
      'duplicates: skipped, the credits_ledger table is missing',
      'digest: skipped, the credits_ledger table is missing',
    ]);
    const log2: string[] = [];
    await nightlySignals({ sql: await signalsNotebook(), env: {}, now, audit, api: ok, log: s => log2.push(s) });
    expect(log2.slice(1)).toEqual(['duplicates: skipped, ANTHROPIC_API_KEY is not set', 'digest: skipped, ANTHROPIC_API_KEY is not set']);
  });

  it('runs all three, and one failing never stops the others', async () => {
    const sql = await beforeSignals(await signalsNotebook(), { digest: true }); // the tables, but not yet the 'digest' kind
    await sql.q("insert into work_items (kind, title, stage, author, created_at) values ('bug','New bug','decided','qa-1',$1)", [new Date(now.getTime() - 3_600_000)]);
    const log: string[] = [];
    const api = vi.fn<ParseApi>(async () => { throw new Error('boom'); });
    await nightlySignals({ sql, env: { ANTHROPIC_API_KEY: 'k' }, now, audit: async () => { throw new Error('npm is down'); }, api, log: s => log.push(s) });
    expect(log).toHaveLength(3);
    expect(log[0]).toMatch(/^advisories: failed: npm is down/);
    expect(log[1]).toMatch(/^duplicates: failed: /);
    expect(log[2]).toBe("digest: skipped, the notebook does not allow 'digest' messages yet");
    const log2: string[] = [];
    await nightlySignals({ sql, env: { ANTHROPIC_API_KEY: 'k' }, now, audit: async () => AUDIT, api: ok, log: s => log2.push(s) });
    expect(log2[0]).toBe('advisories: 1 open');
    expect(log2[1]).toBe('duplicates: checked 1 new items, posted 0 notes');
    expect(await sql.q('select package from advisories')).toEqual([{ package: 'ws' }]);
  });
});
