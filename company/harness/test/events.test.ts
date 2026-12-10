import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { eventsFrom, EventSink } from '../src/events.js';

const assistant = (content: unknown[]) => ({ type: 'assistant', message: { content }, parent_tool_use_id: null, uuid: 'u', session_id: 's' }) as never;

describe('events', () => {
  it('turns tool calls and text into short events', () => {
    const ev = eventsFrom(assistant([
      { type: 'text', text: '  Looking at the planner page. ' },
      { type: 'tool_use', id: '1', name: 'Read', input: { file_path: 'src/app/PlannerPage.tsx' } },
      { type: 'tool_use', id: '2', name: 'Bash', input: { command: 'npm   run\nbuild' } },
      { type: 'tool_use', id: '3', name: 'mcp__office__post', input: { work_item: 4, text: 'hi' } },
    ]));
    expect(ev).toEqual([
      { kind: 'say', text: 'Looking at the planner page.' },
      { kind: 'tool', tool: 'Read', target: 'src/app/PlannerPage.tsx' },
      { kind: 'tool', tool: 'Bash', target: 'npm run build' },
      { kind: 'tool', tool: 'office.post', target: '4' },
    ]);
    expect(eventsFrom({ type: 'result', subtype: 'success' } as never)).toEqual([{ kind: 'end', text: 'success' }]);
  });

  it('writes batches in order and beats the heartbeat', async () => {
    const sql = await freshNotebook();
    await sql.q("insert into jobs (role, kind, priority) values ('hello','x',1)");
    await sql.q("insert into shifts (job, employee, model, billing, heartbeat_at) values (1,'hello','sonnet','subscription', now() - interval '1 hour')");
    const sink = new EventSink(sql, 1, 'hello', 60_000);
    sink.push({ kind: 'tool', tool: 'Read', target: 'a' }, { kind: 'say', text: 'b' });
    await sink.close();
    const rows = await sql.q<{ kind: string; target: string | null }>('select kind, target from events order by id');
    expect(rows).toEqual([{ kind: 'tool', target: 'a' }, { kind: 'say', target: null }]);
    const [s] = await sql.q<{ fresh: boolean }>("select heartbeat_at > now() - interval '1 minute' as fresh from shifts");
    expect(s.fresh).toBe(true);
  });
});
