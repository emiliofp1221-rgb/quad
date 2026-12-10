import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { enqueue, getJob, PRIORITY } from '../src/jobs.js';

describe('jobs', () => {
  it('enqueues and dedupes open jobs', async () => {
    const sql = await freshNotebook();
    const a = await enqueue(sql, { role: 'code-reviewer', kind: 'check:code-review', priority: PRIORITY.check });
    const b = await enqueue(sql, { role: 'code-reviewer', kind: 'check:code-review', priority: PRIORITY.check });
    expect(a).toBe(1);
    expect(b).toBeNull();
    await sql.q("update jobs set state = 'running' where id = 1");
    expect(await enqueue(sql, { role: 'code-reviewer', kind: 'check:code-review', priority: PRIORITY.check })).toBe(2);
    const j = await getJob(sql, 2);
    expect(j).toMatchObject({ role: 'code-reviewer', state: 'queued', employee: null, work_item: null, note: '' });
  });
});
