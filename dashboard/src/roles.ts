import type { RoleInfo, RoleMap } from './types';

/** The fields the dashboard shows, from a role file's frontmatter (company/roles/<id>.md). */
export function parseRoleFront(text: string): ({ id: string } & RoleInfo) | null {
  const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'));
  if (!m) return null;
  const f: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = /^(\w+):\s*(.*?)\s*$/.exec(line);
    if (kv) f[kv[1]] = kv[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return f.id ? { id: f.id, title: f.title ?? f.id, team: f.team ?? '', model: f.model ?? '' } : null;
}

// Read when the dashboard builds. Role files live in this repository, so a role change on main redeploys the dashboard.
const files = import.meta.glob<string>('../../company/roles/*.md', { query: '?raw', import: 'default', eager: true });

export const ROLES: RoleMap = new Map(Object.values(files).flatMap(text => {
  const r = parseRoleFront(text);
  return r ? [[r.id, { title: r.title, team: r.team, model: r.model }] as [string, RoleInfo]] : [];
}));
