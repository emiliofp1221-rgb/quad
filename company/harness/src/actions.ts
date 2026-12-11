import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import type { ChecksConfig } from './checks.js';
import type { Role } from './roles.js';
import { roleIdOf } from './roles.js';
import { enqueue, PRIORITY } from './jobs.js';
import type { WorkItem } from './types.js';
import { owedChecks, checkStatus, allPassed, checkOwner, touchesLocked, type CheckState } from './checks.js';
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
  const reviews = await sql.q<Review>(
    'select distinct on (check_name) * from reviews where work_item = $1 order by check_name, id desc', [id]);
  const parts = [
    `#${w.id} ${w.title}`,
    `Kind: ${w.kind}. Stage: ${w.stage}. Size: ${w.size ?? 'unknown'}. Author: ${w.author}. Owner: ${w.owner ?? 'none'}.`,
    w.branch ? `Branch: ${w.branch}${w.pr ? `, PR #${w.pr}` : ''}.` : '',
    `## Pitch / details\n${w.body}`,
    w.plan ? `## Product plan\n${w.plan}` : '',
    w.tech_plan ? `## Technical plan\n${w.tech_plan}` : '',
    w.design ? `## Design\n${w.design}` : '',
    reviews.length ? `## Latest review per check\n${reviews.map(r =>
      `- Review #${r.id} ${r.check_name}: ${r.verdict} by ${r.reviewer} on ${r.commit_sha.slice(0, 7)}${r.findings.map((f: Finding, i: number) =>
        `\n  ${i + 1}. ${f.where}: ${f.why} Fix: ${f.fix}${f.ruling ? ` [${f.ruling}: ${f.ruling_note ?? ''}]` : ''}`).join('')}`).join('\n')}` : '',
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
  if (!is(ctx, 'engineer', 'hr-lead', 'chief-of-staff')) refuse('Only builders open changes.');
  const branch = await ctx.gh.currentBranch();
  if (branch === 'main' || branch === 'HEAD') refuse('Work on a branch, not main.');
  const local = await ctx.gh.localChanges();
  if (local.dirty) refuse('Commit your work first (git add, then git commit).');
  if (!local.files.length) refuse('There are no committed changes to publish.');
  const locked = touchesLocked(local.files);
  if (locked.length) refuse(`These files are locked: ${locked.join(', ')}. Undo those changes.`);
  // The diff, and everything else that goes to the public repository with it.
  const secrets = [...findSecrets(local.diff), ...findSecretsIn(a.title, 'the title'), ...findSecretsIn(a.summary, 'the summary'),
    ...findSecretsIn(local.messages, 'a commit message')];
  if (secrets.length) refuse(`This looks like a secret: ${secrets.join('; ')}. Remove it and rewrite your commits so it never reaches GitHub.`);
  let w: WorkItem;
  if (a.work_item != null) {
    w = await getItem(ctx, a.work_item);
    if (!['build', 'checks'].includes(w.stage)) refuse(`#${w.id} is not being built (stage: ${w.stage}).`);
    if (w.owner && w.owner !== ctx.employee) refuse(`#${w.id} belongs to ${w.owner}.`);
    if (w.branch && w.branch !== branch) refuse(`#${w.id} is built on ${w.branch}, but ${branch} is checked out.`);
  } else {
    [w] = await ctx.sql.q<WorkItem>(
      "insert into work_items (kind, title, body, stage, author, owner, size) values ('change',$1,$2,'build',$3,$3,'small') returning *",
      [a.title, a.summary, ctx.employee]);
  }
  await ctx.gh.pushBranch(branch);
  const pr = await ctx.gh.openOrUpdatePr(branch, `#${w.id} ${a.title}`, `${a.summary}\n\nWork item #${w.id}, built by ${ctx.employee}. Opened by Quad Company.`);
  await setStage(ctx, w.id, 'checks', { owner: ctx.employee, branch, pr });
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
      await enqueueFor(ctx, 'engineer', { kind: 'build', priority: PRIORITY.work, work_item: w.id });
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
    if (allRefuted) { await setStage(ctx, w.id, 'build'); await enqueueFor(ctx, 'engineer', { kind: 'build', priority: PRIORITY.work, work_item: w.id }); }
    else if (ruling !== 'refuted') await enqueueFor(ctx, 'product-designer', { kind: 'redesign', priority: PRIORITY.fix, work_item: w.id });
  } else if (w.stage === 'checks' && w.pr) {
    if (ruling !== 'refuted' && w.owner)
      await enqueueFor(ctx, roleIdOf(w.owner), { kind: 'fix', priority: PRIORITY.fix, work_item: w.id, employee: w.owner, note: `Finding ${finding + 1} of review #${r.id} was ${ruling}.` });
    await evaluate(ctx, w);
  }
  return 'Ruling recorded.';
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
  else await enqueueFor(ctx, 'engineer', { kind: 'build', priority: PRIORITY.work, work_item: w.id, note: `Reopened: ${reason}` });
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
