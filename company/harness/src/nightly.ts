import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sql } from './db.js';

export const TABLES = ['settings', 'employees', 'work_items', 'messages', 'reviews', 'decisions', 'jobs', 'shifts',
  'events', 'usage', 'notebooks', 'roadmap', 'daily_summaries'];

export async function compactEvents(sql: Sql, now: Date): Promise<number> {
  // Whole UTC days only: a day is summarised and pruned once, after all of it is older than 30 days.
  const back = new Date(now.getTime() - 30 * 86_400_000);
  const cutoff = new Date(Date.UTC(back.getUTCFullYear(), back.getUTCMonth(), back.getUTCDate()));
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

export async function exportTables(sql: Sql, dir: string): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const files: string[] = [];
  for (const t of TABLES) {
    const rows = await sql.q(`select * from ${t} order by 1`);
    await writeFile(join(dir, `${t}.json`), JSON.stringify(rows, null, 1));
    files.push(`${t}.json`);
  }
  return files;
}
