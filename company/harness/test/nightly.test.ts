import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshNotebook } from './helpers.js';
import { compactEvents, exportTables } from '../src/nightly.js';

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

  it('exports every table as JSON', async () => {
    const sql = await freshNotebook();
    const dir = await mkdtemp(join(tmpdir(), 'bk-'));
    const files = await exportTables(sql, dir);
    expect(files).toContain('settings.json');
    expect(JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))[0].usage_cap).toBe(0.5);
  });
});
