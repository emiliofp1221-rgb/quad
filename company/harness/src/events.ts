import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';

export interface EventIn { kind: 'tool' | 'say' | 'status' | 'end' | 'deny'; tool?: string; target?: string; text?: string }

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const shortTool = (n: string) => n.replace(/^mcp__office__/, 'office.');

export function describeTarget(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const i = input as Record<string, unknown>;
  const v = i.file_path ?? i.notebook_path ?? i.command ?? i.pattern ?? i.url ?? i.query ?? i.work_item ?? i.title ?? i.text ?? i.description;
  return v == null ? '' : clip(String(v).replace(/\s+/g, ' ').trim(), 160);
}

export function eventsFrom(m: SDKMessage): EventIn[] {
  if (m.type === 'assistant') {
    const out: EventIn[] = [];
    for (const b of m.message.content as Array<{ type: string; text?: string; name?: string; input?: unknown }>) {
      if (b.type === 'tool_use') out.push({ kind: 'tool', tool: shortTool(b.name!), target: describeTarget(b.input) });
      else if (b.type === 'text' && b.text?.trim()) out.push({ kind: 'say', text: clip(b.text.trim(), 300) });
    }
    return out;
  }
  if (m.type === 'result') return [{ kind: 'end', text: m.subtype }];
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
  async flush() {
    const batch = this.buf.splice(0);
    if (batch.length) {
      await this.sql.q(
        `insert into events (shift, employee, kind, tool, target, text)
         select $1, $2, e->>'kind', e->>'tool', e->>'target', e->>'text'
           from jsonb_array_elements($3::jsonb) with ordinality as t(e, n) order by n`,
        [this.shift, this.employee, JSON.stringify(batch)]);
    }
    if (batch.length || Date.now() - this.lastBeat > 60_000) {
      await this.sql.q('update shifts set heartbeat_at = now() where id = $1', [this.shift]);
      this.lastBeat = Date.now();
    }
  }
  async close() { clearInterval(this.timer); await this.flush(); }
}
