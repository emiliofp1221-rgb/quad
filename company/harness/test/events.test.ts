import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { eventsFrom, EventSink, scrub } from '../src/events.js';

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

  it('scrubs secrets but leaves ordinary text alone', () => {
    const secrets = ['sk-ant-api03-abcDEF_123', 'ghp_abc123XYZ', 'github_pat_11AAAB', 'eyJhbGci.eyJzdWIi.sig_na-ture',
      'hunter2pass', 'a'.repeat(40), 'AbCd0123+/'.repeat(5), 'supersecretvalue'];
    const cmd = `curl -H "Authorization: Bearer ${secrets[0]}" https://bob:${secrets[4]}@x.com/a?token=${secrets[7]} ${secrets[1]} ${secrets[2]} ${secrets[3]} ${secrets[5]} ${secrets[6]}`;
    const ev = eventsFrom(assistant([
      { type: 'tool_use', id: '1', name: 'Bash', input: { command: cmd } },
      { type: 'text', text: `key is ${secrets[0]} and password=${secrets[4]}` },
    ]));
    const all = JSON.stringify(ev);
    for (const s of secrets) expect(all).not.toContain(s);
    expect(all).toContain('token=[redacted]');
    expect(scrub('npm test')).toBe('npm test');
    expect(scrub('cat vercel.json')).toBe('cat vercel.json');
  });

  it('keeps events when a flush fails and retries them', async () => {
    const calls: unknown[][] = [];
    let n = 0;
    const stub = { q: async (...a: unknown[]) => { calls.push(a); if (n++ === 0) throw new Error('boom'); return []; } } as never;
    const sink = new EventSink(stub, 1, 'hello', 60_000);
    sink.push({ kind: 'say', text: 'a' });
    await expect(sink.flush()).rejects.toThrow('boom');
    await sink.close();
    const inserts = calls.filter((c) => String(c[0]).includes('insert into events'));
    expect(inserts).toHaveLength(2);
    expect(JSON.parse((inserts[1][1] as string[])[2])).toEqual([{ kind: 'say', text: 'a' }]);
  });

  it.each([
    ['export GH_TOKEN=abc123secretvalue', 'abc123secretvalue'],
    ['GITHUB_TOKEN=abc123xyz npm run x', 'abc123xyz'],
    ['export API_KEY=abc123secretvalue', 'abc123secretvalue'],
    ['export ANTHROPIC_API_KEY=abc', '=abc'],
    ['secret_key=abc', '=abc'],
    ['client_secret=abc', '=abc'],
    ['curl "https://x.com/?api_key=abc123"', 'abc123'],
    ['curl https://x.com?access_token=abc123', 'abc123'],
    ['{"token":"abc123secret"}', 'abc123secret'],
    ['{"password": "hunter2"}', 'hunter2'],
    ['token: abc123secret', 'abc123secret'],
    ['password: hunter2', 'hunter2'],
    ['--token abc123secret', 'abc123secret'],
    ['--password hunter2', 'hunter2'],
    ['API_KEY = abc123secret', 'abc123secret'],
    ["-H 'X-Api-Key: abc123secret'", 'abc123secret'],
    ['Authorization: token abc123secret', 'abc123secret'],
    ['Authorization: Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
    ['Bearer: abc123', 'abc123'],
    ['curl -u bob:hunter2 https://x.com', 'hunter2'],
    ['token="abc 123 def"', '123'],
    ["password='my pass'", 'my pass'],
    ['https://user:pa/ss@host', 'pa/ss'],
    ['sk-proj-abc123def456ghi789', 'abc123def456'],
    ['sk_live_abc123def456', 'abc123def456'],
    ['xoxb-123-456-abc', '123-456'],
    ['AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'],
    ['glpat-abcdefghij1234567890', 'abcdefghij'],
    ['npm_abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefghij'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIx', 'eyJzdWIi'],
    ['curl --user bob:hunter2 x', 'hunter2'],
    ['curl -H "Cookie: session=abc123sess" x', 'abc123sess'],
    ['mysql -pSuperSecret1 -u root', 'SuperSecret1'],
    ['Passphrase: correct horse', 'correct'],
    ['credentials: abc123', 'abc123'],
  ])('scrubs %s', (input, secret) => {
    expect(scrub(input)).not.toContain(secret);
  });

  it.each(['npm test', 'cat vercel.json', 'git push origin feature/key-dates', 'the key thing is', 'grep -r token src/'])(
    'leaves %s unchanged', (s) => { expect(scrub(s)).toBe(s); });

  it('caps the buffer when inserts keep failing', async () => {
    const stub = { q: async () => { throw new Error('down'); } } as never;
    const sink = new EventSink(stub, 1, 'hello', 60_000);
    for (let i = 0; i < 2500; i++) sink.push({ kind: 'say', text: String(i) });
    await expect(sink.flush()).rejects.toThrow();
    const buf = (sink as unknown as { buf: { text?: string }[] }).buf;
    expect(buf.length).toBeLessThanOrEqual(2000);
    expect(buf[0].text).toMatch(/^dropped \d+ events/);
    expect(buf.at(-1)!.text).toBe('2499');
    clearInterval((sink as unknown as { timer: NodeJS.Timeout }).timer);
  });

  it('scrub is fast on pathological input', () => {
    // 1000 ms: 200 ms flaked under parallel load (259 ms), while an unbounded regex takes minutes.
    for (const input of ['key'.repeat(7000), 'a'.repeat(50000), 'eyJ'.repeat(16000)]) {
      const t0 = performance.now();
      scrub(input);
      expect(performance.now() - t0).toBeLessThan(1000);
    }
  });

  it('adds up earlier dropped counts', async () => {
    const stub = { q: async () => { throw new Error('down'); } } as never;
    const sink = new EventSink(stub, 1, 'hello', 60_000);
    for (let i = 0; i < 2500; i++) sink.push({ kind: 'say', text: String(i) });
    await expect(sink.flush()).rejects.toThrow();
    for (let i = 0; i < 1000; i++) sink.push({ kind: 'say', text: 'x' });
    await expect(sink.flush()).rejects.toThrow();
    const buf = (sink as unknown as { buf: { text?: string }[] }).buf;
    expect(buf.length).toBeLessThanOrEqual(2000);
    expect(buf[0].text).toBe('dropped 1501 events (database unavailable)');
    clearInterval((sink as unknown as { timer: NodeJS.Timeout }).timer);
  });
});
