import type { Sql } from './db.js';
import type { Job } from './types.js';

/** Lower runs first. Order from the design, section 4.2. */
export const PRIORITY = { release: 10, check: 20, fix: 30, debate: 40, work: 50, routine: 60 } as const;

export async function enqueue(sql: Sql, j: {
  role: string; kind: string; priority: number;
  work_item?: number | null; employee?: string | null; note?: string; not_before?: Date;
}): Promise<number | null> {
  const open = await sql.q(
    `select 1 from jobs where role = $1 and kind = $2 and work_item is not distinct from $3
       and employee is not distinct from $4 and state = 'queued' limit 1`,
    [j.role, j.kind, j.work_item ?? null, j.employee ?? null]);
  if (open.length) return null;
  const [row] = await sql.q<{ id: number }>(
    `insert into jobs (role, kind, priority, work_item, employee, note, not_before)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [j.role, j.kind, j.priority, j.work_item ?? null, j.employee ?? null, j.note ?? '', j.not_before ?? new Date()]);
  return row.id;
}

export async function getJob(sql: Sql, id: number): Promise<Job> {
  const [j] = await sql.q<Job>('select * from jobs where id = $1', [id]);
  if (!j) throw new Error(`job ${id} not found`);
  return j;
}

/** An engine alert, unless the same text was already posted in the last 7 days: an outage must not post one per job. */
export async function alertOnce(sql: Sql, body: string, workItem: number | null = null): Promise<boolean> {
  const seen = await sql.q("select 1 from messages where kind = 'alert' and body = $1 and created_at > now() - interval '7 days' limit 1", [body]);
  if (seen.length) return false;
  await sql.q("insert into messages (work_item, author, kind, body) values ($1,'engine','alert',$2)", [workItem, body]);
  return true;
}
