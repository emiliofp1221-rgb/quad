import type { RoleInfo, Routine } from './types';

const unquote = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, '$2');
const list = (s: string) => s.trim().replace(/^\[|\]$/g, '').split(',').map(unquote).filter(Boolean);
const int = (s: string | undefined) => (s && /^\d+$/.test(s) ? Number(s) : undefined);

/** "{ name: daily-summary, every: "daily 22:00", activity_days: 1 }" → its keys. */
function flowMap(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.replace(/^\s*\{|\}\s*$/g, '').matchAll(/(\w+):\s*("[^"]*"|'[^']*'|[^,]+)/g)) out[m[1]] = unquote(m[2]);
  return out;
}

/** A role file split into its frontmatter lines and the job description that follows. */
export function splitFront(text: string): { front: string | null; body: string } {
  const t = text.replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(t);
  return m ? { front: m[1], body: t.slice(m[0].length).trim() } : { front: null, body: t.trim() };
}

/**
 * The facts the dashboard shows, from a role file's frontmatter (company/roles/<id>.md): who the role is, its model and
 * limits, its routines and checks. The job description itself is never read here, so the build can't ship it.
 */
export function parseRoleFront(text: string): ({ id: string } & RoleInfo) | null {
  const { front } = splitFront(text);
  if (front == null) return null;
  const f: Record<string, string> = {};
  const routines: Routine[] = [];
  let key = '';
  for (const line of front.split('\n')) {
    const kv = /^(\w+):\s*(.*?)\s*$/.exec(line);
    if (kv) { key = kv[1]; f[key] = kv[2]; continue; }
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && key === 'routines') {
      const r = flowMap(item[1]);
      if (r.name) routines.push({ name: r.name, every: r.every ?? '' });
    }
  }
  if (!f.id) return null;
  return {
    id: unquote(f.id), title: unquote(f.title ?? f.id), team: unquote(f.team ?? ''), model: unquote(f.model ?? ''),
    headcount: int(f.headcount) ?? 1, max_turns: int(f.max_turns), budget: int(f.shift_token_budget), routines,
    owns_checks: f.owns_checks ? list(f.owns_checks) : [], needs: f.needs ? list(f.needs) : [], billing: f.billing ? unquote(f.billing) : 'subscription',
  };
}
