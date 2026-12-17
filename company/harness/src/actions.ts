import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import type { ChecksConfig } from './checks.js';
import type { Role } from './roles.js';
import { roleIdOf, employeeIds } from './roles.js';
import { enqueue, PRIORITY } from './jobs.js';
import type { WorkItem } from './types.js';
import { owedChecks, checkStatus, allPassed, checkOwner, refusedFiles, type CheckState } from './checks.js';
import type { Review, Finding } from './types.js';

export interface Ctx {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; roles: Map<string, Role>;
  employee: string; role: Role;
  /** beat: call while a long release waits, so the shift's stall watchdog knows it is alive. */
  release: (item: WorkItem, by: string, beat?: () => void) => Promise<string>;
  /** The commit this shift checked out for the employee (shifts.checked_out_sha). A review is stamped with it. */
  checkedOutSha?: string | null;
  /** Marks the shift as making progress. */
  progress?: () => void;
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

/** Who builds an item: the mechanic for an engine item, otherwise an engineer. */
export const builderOf = (w: Pick<WorkItem, 'engine'>) => (w.engine ? 'mechanic' : 'engineer');

/**
 * The engine lane: send an item that needs the engine changed to the mechanic, instead of parking it for the owner.
 * The mechanic may change only the engine's non-core files; a fix that needs the core (guards, sandbox, secrets, release
 * rules, the owner's usage share, the schema, the workflows) can't be released, and stays the owner's.
 */
/**
 * #57: record which items must be released before this one, at any stage before release. The technical plan sets it
 * during planning; this covers items planned as small (no technical plan) and dependencies found during the build. The
 * dispatcher holds this item's build and fix jobs while one of them is still being worked on (dispatch.ts), and the
 * release refuses it until all are live (release.ts).
 */
export async function setDependsOn(ctx: Ctx, workItem: number, dependsOn: number[], reason: string) {
  if (!is(ctx, 'architect', 'product-manager', 'ceo')) refuse('Only the architect, the product manager or the CEO set what an item depends on.');
  const w = await getItem(ctx, workItem);
  if (!reason.trim()) refuse('Give a reason.');
  if (['released', 'rejected'].includes(w.stage)) refuse(`#${w.id} is ${w.stage}: its dependencies no longer matter.`);
  const deps = [...new Set(dependsOn)];
  for (const d of deps) {
    if (d === w.id) refuse(`#${w.id} can't depend on itself.`);
    await getItem(ctx, d);
  }
  // Refuse a loop: no dependency may (through its own) depend on this item.
  const seen = new Set<number>(), todo = [...deps];
  while (todo.length) {
    const id = todo.pop()!;
    if (id === w.id) refuse(`#${w.id} would depend on itself through ${deps.map(d => `#${d}`).join(', ')}: that loop could never be released.`);
    if (seen.has(id)) continue;
    seen.add(id);
    const [r] = await ctx.sql.q<{ depends_on: unknown }>('select depends_on from work_items where id = $1', [id]);
    todo.push(...((Array.isArray(r?.depends_on) ? r.depends_on : []) as unknown[]).map(Number).filter(Number.isInteger));
  }
  await ctx.sql.q('update work_items set depends_on = $2::jsonb, updated_at = now() where id = $1', [w.id, JSON.stringify(deps)]);
  const what = deps.length ? `depends on ${deps.map(d => `#${d}`).join(', ')}` : 'depends on nothing';
  await ctx.sql.q('insert into decisions (work_item, decided_by, what, why) values ($1,$2,$3,$4)', [w.id, ctx.employee, `#${w.id} ${what}`, reason]);
  await post(ctx, w.id, `#${w.id} now ${what}. ${reason}${deps.length ? ' Its build and fix shifts wait until those are released, and so does its release.' : ''}`, 'summary');
  // The next dispatch looks at a held job again at once: it runs, or is held again, by the new list.
  await ctx.sql.q("update jobs set not_before = now() where work_item = $1 and state = 'queued' and kind in ('build','fix') and not_before > now()", [w.id]);
  return `#${w.id} ${what}.${deps.length ? ' Its build and fix shifts are held while any of those is still being worked on.' : ''}`;
}

export async function routeToEngine(ctx: Ctx, workItem: number, reason: string) {
  if (!is(ctx, 'product-manager', 'architect', 'ceo', 'chief-of-staff')) refuse('Only the product manager, the architect, the CEO or the chief of staff route work to the engine.');
  const w = await getItem(ctx, workItem);
  if (!reason.trim()) refuse('Give a reason: what in the engine has to change.');
  if (w.engine) refuse(`#${w.id} is already an engine item.`);
  if (!['decided', 'plan', 'design', 'build', 'parked'].includes(w.stage)) refuse(`#${w.id} is ${w.stage}: only decided, planned, designed, building or parked work can go to the engine.`);
  if (w.pr) refuse(`#${w.id} already has PR #${w.pr} for Quad's code. Withdraw it and file the engine part as its own bug.`);
  await ctx.sql.q("update jobs set state = 'done', note = $2 where work_item = $1 and state = 'queued'", [w.id, `Routed to the engine by ${ctx.employee}.`]);
  await setStage(ctx, w.id, 'build', { engine: true, owner: null, branch: null, needs_design: false });
  await ctx.sql.q('insert into decisions (work_item, decided_by, what, why) values ($1,$2,$3,$4)', [w.id, ctx.employee, `route #${w.id} to the engine`, reason]);
  await post(ctx, w.id, `Routed to the engine lane: ${reason.trim()} The mechanic builds it; it may change only the engine's non-core files.`, 'summary');
  await enqueueFor(ctx, 'mechanic', { kind: 'build', priority: PRIORITY.work, work_item: w.id });
  return `#${w.id} goes to the mechanic.`;
}

export async function setStatus(ctx: Ctx, text: string) {
  await ctx.sql.q('update employees set status_line = $2 where id = $1', [ctx.employee, text.slice(0, 140)]);
  return 'Status updated.';
}

export async function post(ctx: Ctx, workItem: number | null, text: string, kind: 'note' | 'argument' | 'summary' | 'alert' = 'note') {
  if (workItem != null) await getItem(ctx, workItem);
  await ctx.sql.q('insert into messages (work_item, author, kind, body) values ($1,$2,$3,$4)', [workItem, ctx.employee, kind, text]);
  // A post by the builder on an item whose look-back it owes is that look-back.
  if (workItem != null)
    await ctx.sql.q('update work_items set lookback_owed = null, lookback_since = null where id = $1 and lookback_owed = $2', [workItem, ctx.employee]);
  return 'Posted.';
}

/** Every line of a body after its first, indented behind "  | ": only the engine's "[time] author (kind):" headers start a
 *  line, so a post can't pass for another author's message or for a heading of the briefing. */
const indentBody = (body: string) => body.replace(/\r\n?|[\n\u0085\u2028\u2029]/g, '\n  | ');

export async function threadText(sql: Sql, workItem: number) {
  const rows = await sql.q<{ author: string; kind: string; body: string; created_at: Date }>(
    'select author, kind, body, created_at from (select * from messages where work_item = $1 order by id desc limit 40) m order by created_at', [workItem]);
  return rows.map(r => `[${r.created_at.toISOString().slice(0, 16)}] ${r.author} (${r.kind}): ${indentBody(r.body)}`).join('\n\n') || 'No messages yet.';
}
export const readThread = (ctx: Ctx, workItem: number) => threadText(ctx.sql, workItem);

export async function boardText(sql: Sql) {
  const rows = await sql.q<{ id: number; stage: string; kind: string; title: string; owner: string | null }>(
    "select id, stage, kind, title, owner from work_items where stage not in ('released','rejected') order by stage, id");
  return rows.map(r => `#${r.id} [${r.stage}] ${r.kind}: ${r.title}${r.owner ? ` (owner ${r.owner})` : ''}`).join('\n') || 'Nothing open.';
}
export const board = (ctx: Ctx) => boardText(ctx.sql);

/** Who debates a pitch: the devil's advocate and the product manager always; the architect unless it is small; the
 *  designer when it changes something people see (true when unknown); counsel when it touches data. */
export function debatePanel(w: Pick<WorkItem, 'size' | 'touches_data'> & { changes_screens?: boolean | null }): string[] {
  return ['devils-advocate', 'product-manager', ...(w.size !== 'small' ? ['architect'] : []),
    ...(w.changes_screens !== false ? ['product-designer'] : []), ...(w.touches_data ? ['counsel'] : [])];
}

/** Start the debate for an idea already in work_items (the panel and priorities fileIdea uses). */
export async function startDebate(c: { sql: Sql; roles: Map<string, Role> }, w: WorkItem, authorRole: string | null): Promise<void> {
  for (const r of debatePanel(w).filter(r => r !== authorRole))
    if (c.roles.has(r)) await enqueue(c.sql, { role: r, kind: 'debate', priority: PRIORITY.debate, work_item: w.id });
}

/** Queue the product manager's triage for a bug already in work_items. */
export async function startTriage(c: { sql: Sql; roles: Map<string, Role> }, w: WorkItem): Promise<void> {
  if (c.roles.has('product-manager')) await enqueue(c.sql, { role: 'product-manager', kind: 'triage', priority: PRIORITY.fix, work_item: w.id });
}

/** A title compared without case, punctuation or spacing. */
export const sameTitle = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function refuseDuplicate(ctx: Ctx, title: string) {
  // One line: a title is shown on the board and in every briefing, where a line break could pass for a heading.
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(title) || !title.trim()) throw new Refusal('The title must be one line of plain text.');
  const open = await ctx.sql.q<{ id: number; title: string; stage: string }>(
    "select id, title, stage from work_items where stage not in ('released','rejected') order by id");
  const dup = open.find(r => sameTitle(r.title) === sameTitle(title));
  if (dup) refuse(`#${dup.id} "${dup.title}" (${dup.stage}) already has this title. Add what you know to it with post instead of filing it again.`);
}

export async function fileIdea(ctx: Ctx, a: { title: string; problem: string; who: string; evidence: string; size: 'small' | 'medium' | 'large'; touches_data: boolean; changes_screens?: boolean }) {
  await refuseDuplicate(ctx, a.title);
  const body = `**Problem:** ${a.problem}\n\n**Who it helps:** ${a.who}\n\n**Evidence:** ${a.evidence}\n\n**Rough size:** ${a.size}`;
  const [w] = await ctx.sql.q<WorkItem>(
    "insert into work_items (kind, title, body, stage, author, size, touches_data, changes_screens) values ('idea',$1,$2,'debate',$3,$4,$5,$6) returning *",
    [a.title, body, ctx.employee, a.size, a.touches_data, a.changes_screens ?? true]);
  await startDebate(ctx, w, ctx.role.id);
  return `Filed idea #${w.id}. The debate has started.`;
}

export async function fileBug(ctx: Ctx, a: { title: string; details: string }) {
  await refuseDuplicate(ctx, a.title);
  const [w] = await ctx.sql.q<WorkItem>(
    "insert into work_items (kind, title, body, stage, author, size) values ('bug',$1,$2,'decided',$3,'small') returning *",
    [a.title, a.details, ctx.employee]);
  await startTriage(ctx, w);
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

export async function decide(ctx: Ctx, workItem: number, verdict: 'approve' | 'reject' | 'park', reason: string, conditions: string[] = []) {
  const w = await getItem(ctx, workItem);
  // #57: the CEO may also park work already past the decision, before it has a PR, so it stops taking shifts.
  const ceoPark = is(ctx, 'ceo') && verdict === 'park' && ['plan', 'design', 'build'].includes(w.stage) && !w.pr;
  const ceo = (is(ctx, 'ceo') && ['debate', 'parked', 'decided'].includes(w.stage)) || ceoPark;
  const pmBug = is(ctx, 'product-manager') && w.kind === 'bug' && w.stage === 'decided';
  if (!ceo && !pmBug) refuse(is(ctx, 'product-manager') ? 'You decide bug fixes only. The CEO decides ideas.' : `You can't decide #${w.id} now.`);
  if (!reason.trim()) refuse('Give a reason.');
  const conds = verdict === 'approve' ? conditions.map(c => c.trim()).filter(Boolean) : [];
  await ctx.sql.q('insert into decisions (work_item, decided_by, what, why) values ($1,$2,$3,$4)', [w.id, ctx.employee, `${verdict} #${w.id}`, reason]);
  await post(ctx, w.id, `Decision: ${verdict}. ${reason}${conds.length ? `\nConditions: ${conds.map((c, i) => `${i + 1}) ${c}`).join(' ')}` : ''}`, 'summary');
  if (verdict === 'approve') {
    await setStage(ctx, w.id, 'plan', conds.length ? { conditions: JSON.stringify(conds) } : {});
    // A bug approved in its triage shift is planned in that same shift. If the shift ends without a plan, the
    // dispatcher's sweep queues the plan job for an item left in plan.
    const inTriage = pmBug && (await ctx.sql.q(
      "select 1 from jobs where work_item = $1 and kind = 'triage' and state = 'running' limit 1", [w.id])).length > 0;
    if (inTriage) return `#${w.id}: approve. Now write its plan in this shift with write_plan (part "product").`;
    await enqueueFor(ctx, 'product-manager', { kind: 'plan', priority: PRIORITY.work, work_item: w.id });
  } else {
    if (ceoPark) await ctx.sql.q("update jobs set state = 'done', note = $2 where work_item = $1 and state = 'queued'", [w.id, `Parked by ${ctx.employee}.`]);
    await setStage(ctx, w.id, verdict === 'reject' ? 'rejected' : 'parked');
  }
  return `#${w.id}: ${verdict}.`;
}

export async function advance(ctx: Ctx, w: WorkItem) {
  if (w.needs_design) {
    await setStage(ctx, w.id, 'design');
    await enqueueFor(ctx, 'product-designer', { kind: 'design', priority: PRIORITY.work, work_item: w.id });
    return 'Plan complete. It goes to design next.';
  }
  await setStage(ctx, w.id, 'build');
  await enqueueFor(ctx, builderOf(w), { kind: 'build', priority: PRIORITY.work, work_item: w.id });
  return 'Plan complete. It goes to an engineer next.';
}

export async function writePlan(ctx: Ctx, workItem: number,
  a: { part: 'product'; plan: string; size: 'small' | 'medium' | 'large'; needs_design: boolean } | { part: 'technical'; plan: string; depends_on?: number[] }) {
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
  const deps = [...new Set(a.depends_on ?? [])];
  for (const d of deps) {
    if (d === w.id) refuse(`#${w.id} can't depend on itself.`);
    await getItem(ctx, d);
  }
  await ctx.sql.q('update work_items set tech_plan = $2, depends_on = $3::jsonb, updated_at = now() where id = $1', [w.id, a.plan, JSON.stringify(deps)]);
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

const NOTEBOOK_WORDS = 2000;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Adds one dated entry to the end of the notebook, without rewriting the rest. */
export async function appendNotebook(ctx: Ctx, text: string, now = new Date()) {
  if (!text.trim()) refuse('Write the entry.');
  const [nb] = await ctx.sql.q<{ body: string }>('select body from notebooks where employee = $1', [ctx.employee]);
  const entry = `[${now.toISOString().slice(0, 10)}] ${text.trim()}`;
  const body = nb?.body.trim() ? `${nb.body.trimEnd()}\n${entry}` : entry;
  if (words(body) > NOTEBOOK_WORDS)
    refuse(`That would take your notebook past ${NOTEBOOK_WORDS.toLocaleString('en-US')} words. Tidy it first with write_notebook (drop or summarise older notes), then add this.`);
  await ctx.sql.q(
    'insert into notebooks (employee, body) values ($1,$2) on conflict (employee) do update set body = excluded.body, updated_at = now()',
    [ctx.employee, body]);
  return 'Added to your notebook.';
}

export async function writeNotebook(ctx: Ctx, text: string) {
  if (words(text) > NOTEBOOK_WORDS) refuse('Keep your notebook under 2,000 words. Summarise older notes.');
  await ctx.sql.q(
    'insert into notebooks (employee, body) values ($1,$2) on conflict (employee) do update set body = excluded.body, updated_at = now()',
    [ctx.employee, text]);
  return 'Notebook saved.';
}

const SECRET_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{10,}/, /sk_(live|test)_[A-Za-z0-9]{10,}/, /gh[pousr]_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/,
  /sb_secret_[A-Za-z0-9_-]{10,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /AIza[0-9A-Za-z_-]{30,}/,
  /eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, /postgres(ql)?:\/\/[^:\s/]+:[^@\s]+@/,
];

/** Added lines in a unified diff that look like secrets, as "file: pattern". */
export function findSecrets(diff: string): string[] {
  const hits: string[] = [];
  let file = '?';
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ b/')) { file = line.slice(6); continue; }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    for (const re of SECRET_PATTERNS) if (re.test(line)) { hits.push(`${file}: ${re.source.slice(0, 20)}…`); break; }
  }
  return hits;
}

/** Lines of free text (a PR title, a summary, commit messages) that look like secrets, as "label: pattern" (M2). */
export function findSecretsIn(text: string, label: string): string[] {
  const hits: string[] = [];
  for (const line of text.split('\n'))
    for (const re of SECRET_PATTERNS) if (re.test(line)) { hits.push(`${label}: ${re.source.slice(0, 20)}…`); break; }
  return hits;
}

export async function itemText(sql: Sql, id: number): Promise<string> {
  const [w] = await sql.q<WorkItem>('select * from work_items where id = $1', [id]);
  if (!w) return `There is no work item #${id}.`;
  const reviews = await sql.q<Review>('select * from reviews where work_item = $1 order by check_name, id desc', [id]);
  const deps = w.depends_on?.length
    ? await sql.q<{ id: number; stage: string }>('select id, stage from work_items where id = any($1::int[]) order by id', [`{${w.depends_on.join(',')}}`]) : [];
  const finding = (f: Finding, i: number, n: number) => {
    const clip = (s: string) => (s.length > n ? s.slice(0, n) + '…' : s);
    return `\n  ${i + 1}. ${f.where}: ${clip(f.why)} Fix: ${clip(f.fix)}${f.ruling ? ` [${f.ruling}: ${f.ruling_note ?? ''}]` : ''}`;
  };
  // The latest review of each check in full, then its earlier ones (oldest last), so a fix round and a re-review see
  // what was already asked and settled.
  const history = [...new Set(reviews.map(r => r.check_name))].map(check => {
    const [latest, ...earlier] = reviews.filter(r => r.check_name === check);
    return `- Review #${latest.id} ${check}: ${latest.verdict} by ${latest.reviewer} on ${latest.commit_sha.slice(0, 7)}${latest.findings.map((f, i) => finding(f, i, 2000)).join('')}`
      + earlier.map(r => `\n  Earlier: review #${r.id} ${r.verdict} by ${r.reviewer} on ${r.commit_sha.slice(0, 7)}${r.findings.map((f, i) => finding(f, i, 300)).join('')}`).join('');
  });
  const parts = [
    `#${w.id} ${w.title}`,
    `Kind: ${w.kind}. Stage: ${w.stage}. Size: ${w.size ?? 'unknown'}. Author: ${w.author}. Owner: ${w.owner ?? 'none'}.`,
    w.branch ? `Branch: ${w.branch}${w.pr ? `, PR #${w.pr}` : ''}.` : '',
    deps.length ? `Depends on: ${deps.map(d => `#${d.id} (${d.stage})`).join(', ')}. It is not released before these are.` : '',
    `## Pitch / details\n${w.body}`,
    w.conditions?.length ? `## Conditions of approval\n${w.conditions.map(c => `- ${c}`).join('\n')}` : '',
    w.plan ? `## Product plan\n${w.plan}` : '',
    w.tech_plan ? `## Technical plan\n${w.tech_plan}` : '',
    w.design ? `## Design\n${w.design}` : '',
    history.length ? `## Reviews per check (latest first, then earlier ones)\n${history.join('\n')}` : '',
  ];
  return parts.filter(Boolean).join('\n\n');
}
export const describeItem = (ctx: Ctx, id: number) => itemText(ctx.sql, id);

/** A queued or running job of this kind for the item. With `headSha`, a running job counts only if its shift has
 *  checked out that commit (or has not checked anything out yet, so it will get the latest): a review of an older
 *  commit will not cover the current head. */
async function openJob(ctx: Ctx, workItem: number, kind: string, headSha?: string) {
  return (await ctx.sql.q(
    `select 1 from jobs j
      where j.work_item = $1 and j.kind = $2
        and (j.state = 'queued' or (j.state = 'running' and ($3::text is null or coalesce(
          (select s.checked_out_sha from shifts s where s.job = j.id order by s.id desc limit 1), $3) = $3)))
      limit 1`,
    [workItem, kind, headSha ?? null])).length > 0;
}

export async function evaluate(ctx: Ctx, w: WorkItem): Promise<Record<string, CheckState>> {
  const info = await ctx.gh.prInfo(w.pr!);
  const reviews = await ctx.sql.q<Review>('select * from reviews where work_item = $1', [w.id]);
  const st = checkStatus(owedChecks(info.files, ctx.cfg), reviews, info.headSha);
  for (const [check, s] of Object.entries(st))
    if (s === 'waiting' && !(await openJob(ctx, w.id, `check:${check}`, info.headSha)))
      await enqueueFor(ctx, checkOwner(check, ctx.cfg), { kind: `check:${check}`, priority: PRIORITY.check, work_item: w.id });
  if (allPassed(st) && !(await openJob(ctx, w.id, 'release')))
    await enqueueFor(ctx, 'release-manager', { kind: 'release', priority: PRIORITY.release, work_item: w.id });
  return st;
}

export async function openChange(ctx: Ctx, a: { work_item?: number; title: string; summary: string }) {
  if (!is(ctx, 'engineer', 'hr-lead', 'chief-of-staff', 'mechanic')) refuse('Only builders open changes.');
  const branch = await ctx.gh.currentBranch();
  if (branch === 'main' || branch === 'HEAD') refuse('Work on a branch, not main.');
  const local = await ctx.gh.localChanges();
  if (local.dirty) refuse('Commit your work first (git add, then git commit).');
  if (!local.files.length) refuse('There are no committed changes to publish.');
  // The diff, and everything else that goes to the public repository with it.
  const secrets = [...findSecrets(local.diff), ...findSecretsIn(a.title, 'the title'), ...findSecretsIn(a.summary, 'the summary'),
    ...findSecretsIn(local.messages, 'a commit message')];
  if (secrets.length) refuse(`This looks like a secret: ${secrets.join('; ')}. Remove it and rewrite your commits so it never reaches GitHub.`);
  let w: WorkItem;
  if (a.work_item == null && is(ctx, 'mechanic')) refuse('The mechanic builds engine items only: give the work item.');
  if (a.work_item != null) {
    w = await getItem(ctx, a.work_item);
    if (w.engine && !is(ctx, 'mechanic')) refuse(`#${w.id} is an engine item: only the mechanic builds it.`);
    if (!w.engine && is(ctx, 'mechanic')) refuse(`#${w.id} is not an engine item. The mechanic builds engine items only.`);
    if (!['build', 'checks'].includes(w.stage)) refuse(`#${w.id} is not being built (stage: ${w.stage}).`);
    if (w.owner && w.owner !== ctx.employee) refuse(`#${w.id} belongs to ${w.owner}.`);
    if (w.branch && w.branch !== branch) refuse(`#${w.id} is built on ${w.branch}, but ${branch} is checked out.`);
  }
  // Checked before a new change item is recorded, so a refused change leaves nothing on the board.
  const engine = !!(a.work_item != null && w!.engine);
  const locked = refusedFiles(local.files, engine);
  if (locked.length) refuse(engine
    ? `An engine change may only touch the engine's non-core files (company/harness/src and test, outside the owner-only core). Undo: ${locked.join(', ')}.`
    : `These files are locked: ${locked.join(', ')}. Undo those changes.`);
  if (a.work_item == null) {
    [w] = await ctx.sql.q<WorkItem>(
      "insert into work_items (kind, title, body, stage, author, owner, size) values ('change',$1,$2,'build',$3,$3,'small') returning *",
      [a.title, a.summary, ctx.employee]);
  }
  // A fix round keeps what the pull request already says and adds a section for this round.
  w = w!;
  const before = w.pr ? (w.change_summary ?? '') : '';
  const rounds = (before.match(/^## Fix round \d+$/gm) ?? []).length;
  const summary = before.trim() ? `${before}\n\n## Fix round ${rounds + 1}\n${a.summary}` : a.summary;
  await ctx.gh.pushBranch(branch);
  const pr = await ctx.gh.openOrUpdatePr(branch, `#${w.id} ${a.title}`, `${summary}\n\nWork item #${w.id}, built by ${ctx.employee}. Opened by Quad Company.`);
  await setStage(ctx, w.id, 'checks', { owner: ctx.employee, branch, pr, change_summary: summary });
  const st = await evaluate(ctx, { ...w, owner: ctx.employee, branch, pr, stage: 'checks' });
  return `PR #${pr} is open for #${w.id}. Checks owed: ${Object.keys(st).join(', ') || 'none'}.`;
}

const ARBITER: Record<string, string> = { 'code-review': 'architect', security: 'architect', tests: 'architect' };

async function blockCount(ctx: Ctx, workItem: number, check: string) {
  const [{ n }] = await ctx.sql.q<{ n: number }>(
    "select count(*)::int as n from reviews where work_item = $1 and check_name = $2 and verdict = 'block'", [workItem, check]);
  return n;
}

async function arbitrate(ctx: Ctx, w: WorkItem, check: string, reviewId: number) {
  const who = ARBITER[check] ?? 'ceo';
  await enqueueFor(ctx, who, { kind: 'arbitrate', priority: PRIORITY.fix, work_item: w.id, note: `Three rounds on ${check}. Rule on every finding of review #${reviewId}.` });
  await post(ctx, w.id, `Three rounds on ${check} without agreement. The ${who} rules next.`, 'alert');
}

export async function submitReview(ctx: Ctx, workItem: number, check: string, verdict: 'pass' | 'block', findings: { where: string; why: string; fix: string }[]) {
  const w = await getItem(ctx, workItem);
  if (!ctx.role.owns_checks.includes(check)) refuse(`You don't own the ${check} check.`);
  if (w.owner && w.owner === ctx.employee) refuse(`You built #${w.id}, so you can't review it.`);
  if (verdict === 'block' && !findings.length) refuse('A block must list findings: where it is, why it is wrong, and what would fix it.');
  const clean = verdict === 'pass' ? [] : findings.map(({ where, why, fix }) => ({ where, why, fix }));
  const insert = async (sha: string) => (await ctx.sql.q<{ id: number }>(
    'insert into reviews (work_item, check_name, reviewer, verdict, findings, commit_sha) values ($1,$2,$3,$4,$5::jsonb,$6) returning id',
    [w.id, check, ctx.employee, verdict, JSON.stringify(clean), sha]))[0].id;

  if (w.stage === 'design' && check === 'design') {
    const id = await insert('design');
    if (verdict === 'pass') {
      await setStage(ctx, w.id, 'build');
      await enqueueFor(ctx, builderOf(w), { kind: 'build', priority: PRIORITY.work, work_item: w.id });
      return 'Design approved. It goes to an engineer.';
    }
    if ((await blockCount(ctx, w.id, check)) >= 3) { await arbitrate(ctx, w, check, id); return 'Third block on this design: it goes to the CEO.'; }
    await enqueueFor(ctx, 'product-designer', { kind: 'redesign', priority: PRIORITY.fix, work_item: w.id, note: `Review #${id} blocked the design.` });
    return `Design sent back to the designer (review #${id}).`;
  }

  if (w.stage !== 'checks' || !w.pr) refuse(`#${w.id} has no change waiting for review (stage: ${w.stage}).`);
  const info = await ctx.gh.prInfo(w.pr!);
  if (info.state !== 'open') refuse(`PR #${w.pr} is ${info.state}.`);
  const read = ctx.checkedOutSha;
  if (!read) refuse('This shift has no checked-out commit, so the review cannot be tied to what you read.');
  if (read !== info.headSha) {
    if (!(await openJob(ctx, w.id, `check:${check}`, info.headSha)))
      await enqueueFor(ctx, checkOwner(check, ctx.cfg), { kind: `check:${check}`, priority: PRIORITY.check, work_item: w.id,
        note: `PR #${w.pr} moved to ${info.headSha.slice(0, 7)}. Review that commit.` });
    refuse(`PR #${w.pr} moved from ${read!.slice(0, 7)}, the commit you read, to ${info.headSha.slice(0, 7)}. Your review was not recorded. `
      + `A new ${check} check is queued for the new commit. End your shift.`);
  }
  const id = await insert(read!);
  if (verdict === 'block') {
    if ((await blockCount(ctx, w.id, check)) >= 3) await arbitrate(ctx, w, check, id);
    else if (w.owner) await enqueueFor(ctx, roleIdOf(w.owner), { kind: 'fix', priority: PRIORITY.fix, work_item: w.id, employee: w.owner, note: `Review #${id} (${check}) blocked the change.` });
  }
  await evaluate(ctx, w);
  return verdict === 'pass' ? `Passed ${check} on ${info.headSha.slice(0, 7)}.` : `Blocked ${check} (review #${id}). The builder has been told.`;
}

async function getReview(ctx: Ctx, id: number): Promise<Review> {
  const [r] = await ctx.sql.q<Review>('select * from reviews where id = $1', [id]);
  return r ?? refuse(`There is no review #${id}.`);
}

export async function contest(ctx: Ctx, reviewId: number, finding: number, argument: string) {
  const r = await getReview(ctx, reviewId);
  const w = await getItem(ctx, r.work_item);
  const builder = w.owner === ctx.employee || (w.stage === 'design' && is(ctx, 'product-designer'));
  if (!builder) refuse('Only the builder can contest a finding.');
  if (r.verdict !== 'block' || !r.findings[finding]) refuse(`Review #${r.id} has no finding ${finding + 1}.`);
  await post(ctx, w.id, `Contesting review #${r.id}, finding ${finding + 1}: ${argument}`, 'argument');
  await enqueueFor(ctx, 'devils-advocate', { kind: 'contest', priority: PRIORITY.fix, work_item: w.id, note: `Review #${r.id}, finding ${finding + 1}.` });
  return "Sent to the devil's advocate.";
}

export async function ruleOnFinding(ctx: Ctx, reviewId: number, finding: number, ruling: 'upheld' | 'narrowed' | 'refuted', note: string) {
  if (!is(ctx, 'devils-advocate', 'architect', 'ceo')) refuse("Only the devil's advocate, the architect or the CEO rule on findings.");
  const r = await getReview(ctx, reviewId);
  if (!r.findings[finding]) refuse(`Review #${r.id} has no finding ${finding + 1}.`);
  r.findings[finding] = { ...r.findings[finding], ruling, ruling_note: note };
  await ctx.sql.q('update reviews set findings = $2::jsonb where id = $1', [r.id, JSON.stringify(r.findings)]);
  const w = await getItem(ctx, r.work_item);
  await post(ctx, w.id, `Ruling on review #${r.id}, finding ${finding + 1}: ${ruling}. ${note}`, 'summary');
  await ctx.sql.q('insert into decisions (work_item, decided_by, what, why) values ($1,$2,$3,$4)',
    [w.id, ctx.employee, `${ruling} finding ${finding + 1} of review #${r.id}`, note]);
  const allRefuted = r.findings.every(f => f.ruling === 'refuted');
  if (w.stage === 'design' && r.commit_sha === 'design') {
    if (allRefuted) { await setStage(ctx, w.id, 'build'); await enqueueFor(ctx, builderOf(w), { kind: 'build', priority: PRIORITY.work, work_item: w.id }); }
    else if (ruling !== 'refuted') await enqueueFor(ctx, 'product-designer', { kind: 'redesign', priority: PRIORITY.fix, work_item: w.id });
  } else if (w.stage === 'checks' && w.pr) {
    if (ruling !== 'refuted' && w.owner)
      await enqueueFor(ctx, roleIdOf(w.owner), { kind: 'fix', priority: PRIORITY.fix, work_item: w.id, employee: w.owner, note: `Finding ${finding + 1} of review #${r.id} was ${ruling}.` });
    await evaluate(ctx, w);
  }
  return 'Ruling recorded.';
}

/** How many hand-offs one item may get in a day: enough to route work, too few for two employees to bounce it forever. */
export const HANDOFFS_PER_DAY = 3;
export const HANDOFF_PREFIX = 'Handed off by ';

/** A post doesn't start anyone's shift: this does. It queues a job for a role (or one employee) on an open work item,
 *  with what they must do. The item's own builder gets a fix job, so its branch is checked out and its work is saved;
 *  anyone else gets a hand-off job. */
export async function handOff(ctx: Ctx, workItem: number, to: string, what: string) {
  const w = await getItem(ctx, workItem);
  if (['released', 'rejected'].includes(w.stage)) refuse(`#${w.id} is ${w.stage}: there is nothing to hand off.`);
  if (!what.trim()) refuse('Say what they must do.');
  const role = ctx.roles.get(roleIdOf(to)) ?? ctx.roles.get(to) ?? refuse(`There is no role or employee called ${to}.`);
  const employee = to !== role.id ? to : role.headcount === 1 ? role.id : null;
  if (employee && !employeeIds(role).includes(employee)) refuse(`There is no employee called ${to}.`);
  if (employee === ctx.employee || (!employee && role.id === ctx.role.id)) refuse("That's you: do it in this shift, or post why you can't.");
  const [open] = await ctx.sql.q<{ kind: string }>(
    "select kind from jobs where work_item = $1 and role = $2 and state in ('queued','running') and ($3::text is null or employee is null or employee = $3) limit 1",
    [w.id, role.id, employee]);
  if (open) refuse(`${to} already has a ${open.kind} job on #${w.id}. Post on the item instead: that job reads the thread.`);
  const [{ n }] = await ctx.sql.q<{ n: number }>(
    "select count(*)::int as n from jobs where work_item = $1 and note like $2 and created_at > now() - interval '1 day'", [w.id, `${HANDOFF_PREFIX}%`]);
  if (n >= HANDOFFS_PER_DAY) refuse(`#${w.id} was handed off ${n} times today. Post what is stuck on it; the sweep sends it to the chief of staff.`);
  const note = `${HANDOFF_PREFIX}${ctx.employee}: ${what.trim().slice(0, 1500)}`;
  const builder = w.owner != null && ['build', 'checks'].includes(w.stage)
    && (employee === w.owner || (!employee && role.id === roleIdOf(w.owner)));
  await enqueueFor(ctx, role.id, builder
    ? { kind: 'fix', priority: PRIORITY.fix, work_item: w.id, employee: w.owner, note }
    : { kind: 'hand-off', priority: PRIORITY.fix, work_item: w.id, employee, note });
  await post(ctx, w.id, `Handed to ${employee ?? role.id}: ${what.trim()}`);
  await ctx.sql.q('update work_items set updated_at = now() where id = $1', [w.id]);
  return `Queued a ${builder ? 'fix' : 'hand-off'} job for ${employee ?? role.id} on #${w.id}.`;
}

/** The product manager or the CEO takes work off the board that is no longer needed: already done by other work, or
 *  not worth finishing. Its queued jobs are dropped and its pull request closed. */
export async function withdraw(ctx: Ctx, workItem: number, reason: string) {
  if (!is(ctx, 'product-manager', 'ceo')) refuse('Only the product manager or the CEO withdraws work.');
  const w = await getItem(ctx, workItem);
  if (!['decided', 'plan', 'design', 'build', 'checks'].includes(w.stage)) refuse(`#${w.id} is ${w.stage}: only work not yet released can be withdrawn.`);
  if (!reason.trim()) refuse('Give a reason.');
  await setStage(ctx, w.id, 'rejected');
  await ctx.sql.q("update jobs set state = 'done', note = $2 where work_item = $1 and state = 'queued'", [w.id, `Withdrawn by ${ctx.employee}.`]);
  await ctx.sql.q('insert into decisions (work_item, decided_by, what, why) values ($1,$2,$3,$4)', [w.id, ctx.employee, `withdraw #${w.id}`, reason]);
  let closed = '';
  if (w.pr) {
    closed = await ctx.gh.closePr(w.pr, `Withdrawn by ${ctx.employee}: ${reason.trim()}\n\nQuad Company.`)
      .then(() => ` PR #${w.pr} is closed.`, e => ` PR #${w.pr} could not be closed (${String(e).slice(0, 120)}): close it by hand.`);
  }
  await post(ctx, w.id, `Withdrawn: ${reason.trim()}${closed}`, 'summary');
  return `#${w.id} is withdrawn.${closed}`;
}

/** I4: the chief of staff restarts stranded work. A broken item goes back to its builder; a parked item that already
 *  has a plan goes to build. A broken item whose migrations are applied but not merged is the release manager's. */
export async function reopen(ctx: Ctx, workItem: number, reason: string) {
  if (!is(ctx, 'chief-of-staff')) refuse('Only the chief of staff reopens work.');
  const w = await getItem(ctx, workItem);
  if (!reason.trim()) refuse('Give a reason.');
  if (w.stage === 'broken') {
    if (w.applied_sha) refuse(`#${w.id}'s migrations are applied but its merge failed. The release manager retries the merge; reopening would lose that.`);
  } else if (w.stage === 'parked') {
    if (!w.plan) refuse(`#${w.id} has no plan. A parked pitch is the CEO's to decide.`);
  } else refuse(`Only broken or parked work can be reopened (#${w.id} is ${w.stage}).`);
  await setStage(ctx, w.id, 'build');
  await post(ctx, w.id, `Reopened for building: ${reason}`, 'summary');
  if (w.owner) await enqueueFor(ctx, roleIdOf(w.owner), { kind: 'fix', priority: PRIORITY.fix, work_item: w.id, employee: w.owner, note: `Reopened: ${reason}` });
  else await enqueueFor(ctx, builderOf(w), { kind: 'build', priority: PRIORITY.work, work_item: w.id, note: `Reopened: ${reason}` });
  return `#${w.id} is back in build.`;
}

/** I4: the release manager undoes a broken release whose automatic revert failed. */
export async function revert(ctx: Ctx, workItem: number) {
  if (!is(ctx, 'release-manager')) refuse('Only the release manager reverts.');
  const w = await getItem(ctx, workItem);
  if (w.stage !== 'broken' || !w.merged_sha) refuse(`#${w.id} has no failed release to revert (stage: ${w.stage}).`);
  try {
    await ctx.gh.revert(w.merged_sha!);
  } catch (e) {
    refuse(`The revert of ${w.merged_sha!.slice(0, 7)} failed again: ${String(e).slice(0, 300)}. Post this on the item; the owner must revert it on main by hand.`);
  }
  await setStage(ctx, w.id, 'build', { merged_sha: null });
  await post(ctx, w.id, `Reverted ${w.merged_sha!.slice(0, 7)}. The live site should be back to the previous version.`, 'alert');
  if (w.owner) await enqueueFor(ctx, roleIdOf(w.owner), { kind: 'fix', priority: PRIORITY.fix, work_item: w.id, employee: w.owner,
    note: 'The release failed and was reverted. Find out why, fix it, and open the change again.' });
  return `Reverted ${w.merged_sha!.slice(0, 7)}. #${w.id} is back in build. Check the live site.`;
}

export async function release(ctx: Ctx, workItem: number) {
  if (!is(ctx, 'release-manager')) refuse('Only the release manager releases.');
  return ctx.release(await getItem(ctx, workItem), ctx.employee, ctx.progress);
}
