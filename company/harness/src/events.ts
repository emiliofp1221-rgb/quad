import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';

export interface EventIn { kind: 'tool' | 'say' | 'status' | 'end' | 'deny'; tool?: string; target?: string; text?: string }

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
export function scrub(s: string): string {
  const R = '[redacted]';
  return s
    .replace(/\/\/[^\s@]{1,200}:[^\s@]{1,200}@/g, '//[redacted]@')
    .replace(/Authorization:\s*\S+(?:\s+\S+)?/gi, `Authorization: ${R}`)
    .replace(/\bBasic\s+[A-Za-z0-9+/=]{8,}/g, R)
    .replace(/Bearer:?\s+\S+/g, R)
    .replace(/(^|\s)(-u|--user)\s+\S+:\S+/g, `$1$2 ${R}`)
    .replace(/(\bmysql(?:dump)?\b[^\n]*?\s)-p\S+/g, `$1-p${R}`)
    .replace(/(-{0,2}[\w-]{0,64}(?:token|key|secret|password|passwd|pwd|auth|cookie|session|passphrase|credential)[\w-]{0,64})(["']?\s*[:=]\s*|\s+)("[^"]*"|'[^']*'|\S+)/gi,
      (m, name: string, sep: string, _v: string) => {
        if (/^\s+$/.test(sep) && !name.startsWith('-')) return m;
        return `${name}${sep}${R}`;
      })
    .replace(/sk-[\w-]{16,}/g, R)
    .replace(/sk_(?:live|test)_\w+/g, R)
    .replace(/xox[abprs]-[\w-]+/g, R)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, R)
    .replace(/glpat-[\w-]{10,}/g, R)
    .replace(/npm_[A-Za-z0-9]{30,}/g, R)
    .replace(/github_pat_\w+/g, R)
    .replace(/gh[pousr]_\w+/g, R)
    .replace(/eyJ[\w-]{1,2000}\.[\w-]{1,2000}(?:\.[\w-]{1,2000})?/g, R)
    .replace(/[A-Fa-f0-9]{40,}/g, R)
    .replace(/[A-Za-z0-9+/=]{40,}/g, R);
}
const MAX_BUF = 2000;
const MAX_IN = 4000;
const shortTool = (n: string) => n.replace(/^mcp__office__/, 'office.');

export function describeTarget(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const i = input as Record<string, unknown>;
  const v = i.file_path ?? i.notebook_path ?? i.command ?? i.pattern ?? i.url ?? i.query ?? i.work_item ?? i.title ?? i.text ?? i.description;
  return v == null ? '' : clip(scrub(String(v).slice(0, MAX_IN).replace(/\s+/g, ' ').trim()), 160);
}

export function eventsFrom(m: SDKMessage): EventIn[] {
  if (m.type === 'assistant') {
    const out: EventIn[] = [];
    for (const b of m.message.content as Array<{ type: string; text?: string; name?: string; input?: unknown }>) {
      if (b.type === 'tool_use') out.push({ kind: 'tool', tool: shortTool(b.name!), target: describeTarget(b.input) });
      else if (b.type === 'text' && b.text?.trim()) out.push({ kind: 'say', text: clip(scrub(b.text.slice(0, MAX_IN).trim()), 300) });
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
      } catch (e) {
        this.buf.unshift(...batch); err = e;
        const over = this.buf.length - MAX_BUF;
        if (over > 0) {
          let n = 0;
          for (const d of this.buf.splice(0, over + 1)) n += Number(/^dropped (\d+) events/.exec(d.text ?? '')?.[1] ?? 1);
          this.buf.unshift({ kind: 'say', text: `dropped ${n} events (database unavailable)` });
        }
      }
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
