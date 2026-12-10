import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import type { ChecksConfig } from './checks.js';
import type { Role } from './roles.js';
import { roleIdOf } from './roles.js';
import { enqueue, PRIORITY } from './jobs.js';
import type { WorkItem } from './types.js';

export interface Ctx {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; roles: Map<string, Role>;
  employee: string; role: Role;
  release: (item: WorkItem, by: string) => Promise<string>;
}

export class Refusal extends Error {}
export const refuse = (msg: string): never => { throw new Refusal(msg); };
export const is = (ctx: Ctx, ...roles: string[]) => roles.includes(ctx.role.id);

export async function enqueueFor(ctx: Ctx, role: string, j: { kind: string; priority: number; work_item?: number | null; employee?: string | null; note?: string; not_before?: Date }) {
  if (!ctx.roles.has(role)) return null;
  return enqueue(ctx.sql, { role, ...j });
}

export async function getItem(ctx: Ctx, id: number): Promise<WorkItem> {
  const [w] = await ctx.sql.q<WorkItem>('select * from work_items where id = $1', [id]);
  return w ?? refuse(`There is no work item #${id}.`);
}

export async function setStage(ctx: Ctx, id: number, stage: WorkItem['stage'], extra: Record<string, unknown> = {}) {
  const cols = Object.keys(extra);
  const sets = cols.map((c, i) => `${c} = $${i + 3}`).join(', ');
  await ctx.sql.q(`update work_items set stage = $2, updated_at = now()${sets ? ', ' + sets : ''} where id = $1`, [id, stage, ...cols.map(c => extra[c])]);
}

export async function setStatus(ctx: Ctx, text: string) {
  await ctx.sql.q('update employees set status_line = $2 where id = $1', [ctx.employee, text.slice(0, 140)]);
  return 'Status updated.';
}

export async function post(ctx: Ctx, workItem: number | null, text: string, kind: 'note' | 'argument' | 'summary' | 'alert' = 'note') {
  if (workItem != null) await getItem(ctx, workItem);
  await ctx.sql.q('insert into messages (work_item, author, kind, body) values ($1,$2,$3,$4)', [workItem, ctx.employee, kind, text]);
  return 'Posted.';
}

export async function threadText(sql: Sql, workItem: number) {
  const rows = await sql.q<{ author: string; kind: string; body: string; created_at: Date }>(
    'select author, kind, body, created_at from (select * from messages where work_item = $1 order by id desc limit 40) m order by created_at', [workItem]);
  return rows.map(r => `[${r.created_at.toISOString().slice(0, 16)}] ${r.author} (${r.kind}): ${r.body}`).join('\n\n') || 'No messages yet.';
}
export const readThread = (ctx: Ctx, workItem: number) => threadText(ctx.sql, workItem);

export async function boardText(sql: Sql) {
  const rows = await sql.q<{ id: number; stage: string; kind: string; title: string; owner: string | null }>(
    "select id, stage, kind, title, owner from work_items where stage not in ('released','rejected') order by stage, id");
  return rows.map(r => `#${r.id} [${r.stage}] ${r.kind}: ${r.title}${r.owner ? ` (owner ${r.owner})` : ''}`).join('\n') || 'Nothing open.';
}
export const board = (ctx: Ctx) => boardText(ctx.sql);

export async function fileIdea(ctx: Ctx, a: { title: string; problem: string; who: string; evidence: string; size: 'small' | 'medium' | 'large'; touches_data: boolean }) {
  const body = `**Problem:** ${a.problem}\n\n**Who it helps:** ${a.who}\n\n**Evidence:** ${a.evidence}\n\n**Rough size:** ${a.size}`;
  const [w] = await ctx.sql.q<{ id: number }>(
    "insert into work_items (kind, title, body, stage, author, size, touches_data) values ('idea',$1,$2,'debate',$3,$4,$5) returning id",
    [a.title, body, ctx.employee, a.size, a.touches_data]);
  const panel = ['devils-advocate', 'product-manager', 'architect', 'product-designer', ...(a.touches_data ? ['counsel'] : [])];
  for (const r of panel.filter(r => r !== ctx.role.id)) await enqueueFor(ctx, r, { kind: 'debate', priority: PRIORITY.debate, work_item: w.id });
  return `Filed idea #${w.id}. The debate has started.`;
}

export async function fileBug(ctx: Ctx, a: { title: string; details: string }) {
  const [w] = await ctx.sql.q<{ id: number }>(
    "insert into work_items (kind, title, body, stage, author, size) values ('bug',$1,$2,'decided',$3,'small') returning id",
    [a.title, a.details, ctx.employee]);
  await enqueueFor(ctx, 'product-manager', { kind: 'triage', priority: PRIORITY.fix, work_item: w.id });
  return `Filed bug #${w.id}. The product manager will triage it.`;
}

export async function argue(ctx: Ctx, workItem: number, position: string) {
  const w = await getItem(ctx, workItem);
  if (w.stage !== 'debate') refuse(`#${w.id} is not being debated (stage: ${w.stage}).`);
  const [{ n }] = await ctx.sql.q<{ n: number }>(
    "select count(*)::int as n from messages where work_item = $1 and author = $2 and kind = 'argument'", [workItem, ctx.employee]);
  if (n >= 2) refuse('You have already argued twice on this pitch. The CEO decides next.');
  await post(ctx, workItem, position, 'argument');
  if (is(ctx, 'devils-advocate') && n === 0 && w.author !== ctx.employee && ctx.roles.has(roleIdOf(w.author)))
    await enqueueFor(ctx, roleIdOf(w.author), { kind: 'rebuttal', priority: PRIORITY.debate, work_item: w.id, employee: w.author });
  return 'Argument recorded.';
}

export async function decide(ctx: Ctx, workItem: number, verdict: 'approve' | 'reject' | 'park', reason: string) {
  const w = await getItem(ctx, workItem);
  const ceo = is(ctx, 'ceo') && ['debate', 'parked', 'decided'].includes(w.stage);
  const pmBug = is(ctx, 'product-manager') && w.kind === 'bug' && w.stage === 'decided';
  if (!ceo && !pmBug) refuse(is(ctx, 'product-manager') ? 'You decide bug fixes only. The CEO decides ideas.' : `You can't decide #${w.id} now.`);
  if (!reason.trim()) refuse('Give a reason.');
  await ctx.sql.q('insert into decisions (work_item, decided_by, what, why) values ($1,$2,$3,$4)', [w.id, ctx.employee, `${verdict} #${w.id}`, reason]);
  await post(ctx, w.id, `Decision: ${verdict}. ${reason}`, 'summary');
  if (verdict === 'approve') {
    await setStage(ctx, w.id, 'plan');
    await enqueueFor(ctx, 'product-manager', { kind: 'plan', priority: PRIORITY.work, work_item: w.id });
  } else await setStage(ctx, w.id, verdict === 'reject' ? 'rejected' : 'parked');
  return `#${w.id}: ${verdict}.`;
}

export async function advance(ctx: Ctx, w: WorkItem) {
  if (w.needs_design) {
    await setStage(ctx, w.id, 'design');
    await enqueueFor(ctx, 'product-designer', { kind: 'design', priority: PRIORITY.work, work_item: w.id });
    return 'Plan complete. It goes to design next.';
  }
  await setStage(ctx, w.id, 'build');
  await enqueueFor(ctx, 'engineer', { kind: 'build', priority: PRIORITY.work, work_item: w.id });
  return 'Plan complete. It goes to an engineer next.';
}

export async function writePlan(ctx: Ctx, workItem: number,
  a: { part: 'product'; plan: string; size: 'small' | 'medium' | 'large'; needs_design: boolean } | { part: 'technical'; plan: string }) {
  const w = await getItem(ctx, workItem);
  if (w.stage !== 'plan') refuse(`#${w.id} is not in planning (stage: ${w.stage}).`);
  if (a.part === 'product') {
    if (!is(ctx, 'product-manager')) refuse('Only the product manager writes the product plan.');
    await ctx.sql.q('update work_items set plan = $2, size = $3, needs_design = $4, updated_at = now() where id = $1', [w.id, a.plan, a.size, a.needs_design]);
    if (a.size !== 'small' && ctx.roles.has('architect')) {
      await enqueueFor(ctx, 'architect', { kind: 'tech-plan', priority: PRIORITY.work, work_item: w.id });
      return 'Product plan saved. The architect plans how to build it next.';
    }
    return advance(ctx, { ...w, needs_design: a.needs_design });
  }
  if (!is(ctx, 'architect')) refuse('Only the architect writes the technical plan.');
  await ctx.sql.q('update work_items set tech_plan = $2, updated_at = now() where id = $1', [w.id, a.plan]);
  return advance(ctx, w);
}

export async function writeDesign(ctx: Ctx, workItem: number, design: string) {
  const w = await getItem(ctx, workItem);
  if (!is(ctx, 'product-designer')) refuse('Only the product designer writes designs.');
  if (w.stage !== 'design') refuse(`#${w.id} is not in design (stage: ${w.stage}).`);
  await ctx.sql.q('update work_items set design = $2, updated_at = now() where id = $1', [w.id, design]);
  await enqueueFor(ctx, 'design-critic', { kind: 'check:design', priority: PRIORITY.check, work_item: w.id, note: 'Critique the design draft (not code).' });
  return 'Design saved. The design critic reviews it next.';
}

export async function setRoadmap(ctx: Ctx, text: string) {
  if (!is(ctx, 'ceo')) refuse('Only the CEO sets the roadmap.');
  await ctx.sql.q('update roadmap set body = $1, updated_at = now() where id = 1', [text]);
  return 'Roadmap updated.';
}

export async function writeNotebook(ctx: Ctx, text: string) {
  if (text.split(/\s+/).filter(Boolean).length > 2000) refuse('Keep your notebook under 2,000 words. Summarise older notes.');
  await ctx.sql.q(
    'insert into notebooks (employee, body) values ($1,$2) on conflict (employee) do update set body = excluded.body, updated_at = now()',
    [ctx.employee, text]);
  return 'Notebook saved.';
}
