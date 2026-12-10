import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';

export interface EventIn { kind: 'tool' | 'say' | 'status' | 'end' | 'deny'; tool?: string; target?: string; text?: string }

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
export function scrub(s: string): string {
  const R = '[redacted]';
  return s
    .replace(/\/\/[^\s/@:]+:[^\s/@]+@/g, '//[redacted]@')
    .replace(/Bearer\s+\S+/g, R)
    .replace(/\b(token|key|secret|password|passwd|pwd)=\S+/gi, (_m, k) => `${k}=${R}`)
    .replace(/sk-ant-[\w-]+/g, R)
    .replace(/github_pat_\w+/g, R)
    .replace(/gh[pousr]_\w+/g, R)
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, R)
    .replace(/[A-Fa-f0-9]{40,}/g, R)
    .replace(/[A-Za-z0-9+/=]{40,}/g, R);
}
const shortTool = (n: string) => n.replace(/^mcp__office__/, 'office.');

export function describeTarget(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const i = input as Record<string, unknown>;
  const v = i.file_path ?? i.notebook_path ?? i.command ?? i.pattern ?? i.url ?? i.query ?? i.work_item ?? i.title ?? i.text ?? i.description;
  return v == null ? '' : clip(scrub(String(v).replace(/\s+/g, ' ').trim()), 160);
}

export function eventsFrom(m: SDKMessage): EventIn[] {
  if (m.type === 'assistant') {
    const out: EventIn[] = [];
    for (const b of m.message.content as Array<{ type: string; text?: string; name?: string; input?: unknown }>) {
      if (b.type === 'tool_use') out.push({ kind: 'tool', tool: shortTool(b.name!), target: describeTarget(b.input) });
      else if (b.type === 'text' && b.text?.trim()) out.push({ kind: 'say', text: clip(scrub(b.text.trim()), 300) });
    }
    return out;
  }
  if (m.type === 'result') return [{ kind: 'end', text: scrub(m.subtype) }];
  return [];
}

export class EventSink {
  private buf: EventIn[] = [];
  private lastBeat = 0;
  private timer: NodeJS.Timeout;
  constructor(private sql: Sql, private shift: number, private employee: string, flushMs = 2000) {
    this.timer = setInterval(() => void this.flush().catch(() => {}), flushMs);
  }
  push(...e: EventIn[]) { this.buf.push(...e); }
  private chain: Promise<void> = Promise.resolve();
  flush(): Promise<void> {
    const p = this.chain.then(() => this.doFlush());
    this.chain = p.catch(() => {});
    return p;
  }
  private async doFlush() {
    const batch = this.buf.splice(0);
    let err: unknown;
    if (batch.length) {
      try {
        await this.sql.q(
          `insert into events (shift, employee, kind, tool, target, text)
           select $1, $2, e->>'kind', e->>'tool', e->>'target', e->>'text'
             from jsonb_array_elements($3::jsonb) with ordinality as t(e, n) order by n`,
          [this.shift, this.employee, JSON.stringify(batch)]);
      } catch (e) { this.buf.unshift(...batch); err = e; }
    }
    if (batch.length || Date.now() - this.lastBeat > 60_000) {
      try {
        await this.sql.q('update shifts set heartbeat_at = now() where id = $1', [this.shift]);
        this.lastBeat = Date.now();
      } catch (e) { err ??= e; }
    }
    if (err) throw err;
  }
  async close() { clearInterval(this.timer); await this.chain; await this.flush(); }
}
