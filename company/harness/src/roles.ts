import { z } from 'zod';
import { parse as parseYaml } from 'yaml';
import { readdir, readFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import type { ModelAlias } from './types.js';

export const FABLE_ROLES = ['security-reviewer', 'architect'];
/** Roles that hold the release tool (office.ts gives `release` to these; roles don't declare tools themselves). Such a
 *  role may not have a local database: from it, a worker could reach the migration sandbox the release vets on. */
export const RELEASE_ROLES = ['release-manager'];
/** Every role the engine names in code: it enqueues jobs for them or grants them office tools. A roster that lacks one
 *  leaves work queued for nobody, so roleProblems reports it. */
export const ENGINE_ROLES = ['ceo', 'chief-of-staff', 'product-manager', 'architect', 'product-designer', 'engineer', 'hr-lead',
  'devils-advocate', 'counsel', 'release-manager', 'site-watcher', 'security-reviewer', 'mechanic'];

/** I10: what is wrong between the roster, the engine and checks.json. Empty while the roster has no engine role at all
 *  (a test roster, or a company not hired yet). */
export function roleProblems(roles: Map<string, Role>, checks: Record<string, { owner: string }>): string[] {
  if (!ENGINE_ROLES.some(id => roles.has(id))) return [];
  const out: string[] = [];
  for (const id of new Set([...ENGINE_ROLES, ...RELEASE_ROLES])) if (!roles.has(id)) out.push(`the engine needs a role file for ${id}`);
  for (const [check, c] of Object.entries(checks)) {
    const r = roles.get(c.owner);
    if (!r) out.push(`check ${check} is owned by ${c.owner}, which has no role file`);
    else if (!r.owns_checks.includes(check)) out.push(`check ${check} is owned by ${c.owner}, whose role file does not list it in owns_checks`);
  }
  for (const r of roles.values()) for (const c of r.owns_checks)
    if (checks[c]?.owner !== r.id) out.push(`${r.id} lists ${c} in owns_checks, but checks.json gives it to ${checks[c]?.owner ?? 'nobody'}`);
  return out;
}
/** What each role's `model` runs on. Opus and Sonnet are pinned to the previous generation (Opus 5, Sonnet 5) at the
 *  owner's ask, instead of the aliases, which follow the newest model. Fable and Haiku keep their aliases. */
export const MODEL_IDS: Record<ModelAlias, string> = { fable: 'fable', opus: 'claude-opus-5', sonnet: 'claude-sonnet-5', haiku: 'haiku' };
export const modelId = (a: ModelAlias) => MODEL_IDS[a];

const CADENCE = /^(daily \d{2}:\d{2}|weekly (mon|tue|wed|thu|fri|sat|sun) \d{2}:\d{2}|monthly ([1-9]|1\d|2[0-8]) \d{2}:\d{2})$/;

/** Authors the engine writes as: the owner (from the dashboard) and the engine itself. No role or employee may have
 *  these ids, so no employee's message, review or item can pass for theirs. (Employee ids are the role id, or the role id
 *  and a number, so reserving the role ids is enough.) */
export const RESERVED_AUTHORS = ['owner', 'engine'];

const Front = z.object({
  id: z.string().regex(/^[a-z][a-z-]*[a-z]$/).refine(id => !RESERVED_AUTHORS.includes(id), { message: 'this id is reserved (owner and engine are not roles)' }),
  title: z.string().min(1),
  team: z.string().min(1),
  model: z.enum(['fable', 'opus', 'sonnet', 'haiku']),
  headcount: z.number().int().min(1).max(3).default(1),
  max_concurrent: z.number().int().min(1).max(3).optional(),
  max_turns: z.number().int().min(5).max(300),
  shift_token_budget: z.number().int().min(10_000).max(3_000_000),
  billing: z.enum(['subscription', 'credits']).default('subscription'),
  owns_checks: z.array(z.string()).default([]),
  needs: z.array(z.enum(['browser', 'local-db'])).default([]),
  routines: z.array(z.object({
    name: z.string().regex(/^[a-z-]+$/),
    every: z.string().regex(CADENCE),
    /** Days of company activity (shifts per employee, company-wide messages) this routine's briefing shows. */
    activity_days: z.number().int().min(1).max(31).optional(),
  }).strict()).default([]),
}).strict();

export type Role = z.infer<typeof Front> & { prompt: string; file: string };

export function parseRole(file: string, text: string): Role {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file}: missing --- frontmatter ---`);
  const front = Front.parse(parseYaml(m[1]));
  if (front.model === 'fable' && !FABLE_ROLES.includes(front.id))
    throw new Error(`${file}: only ${FABLE_ROLES.join(' and ')} may use fable`);
  if (basename(file, '.md') !== front.id) throw new Error(`${file}: file name must be ${front.id}.md`);
  if (RELEASE_ROLES.includes(front.id) && front.needs.includes('local-db'))
    throw new Error(`${file}: a role that releases may not need local-db (its local database could reach the migration sandbox)`);
  const prompt = m[2].trim();
  if (!prompt) throw new Error(`${file}: empty job description`);
  return { ...front, prompt, file };
}

export async function loadRoles(dir: string) {
  const roles = new Map<string, Role>();
  const errors: { file: string; error: string }[] = [];
  for (const f of (await readdir(dir)).filter(f => f.endsWith('.md')).sort()) {
    try {
      const r = parseRole(f, await readFile(join(dir, f), 'utf8'));
      roles.set(r.id, r);
    } catch (e) {
      errors.push({ file: f, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { roles, errors };
}

export function employeeIds(r: Role): string[] {
  return r.headcount === 1 ? [r.id] : Array.from({ length: r.headcount }, (_, i) => `${r.id}-${i + 1}`);
}

export function roleIdOf(employee: string): string {
  return employee.replace(/-\d+$/, '');
}
