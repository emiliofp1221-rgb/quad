import { tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import * as A from './actions.js';
import type { Role } from './roles.js';

type CallToolResult = Awaited<ReturnType<SdkMcpToolDefinition['handler']>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OfficeTool = Omit<SdkMcpToolDefinition, 'handler'> & { handler: (args: any, extra: unknown) => Promise<CallToolResult> };
type Hooks = { progress(): void; end(summary: string, next: string): void };

const EVERYONE = '*';
const WHO: Record<string, string[] | typeof EVERYONE> = {
  set_status: EVERYONE, post: EVERYONE, read_thread: EVERYONE, board: EVERYONE, get_item: EVERYONE,
  file_idea: EVERYONE, file_bug: EVERYONE, argue: EVERYONE, hand_off: EVERYONE, write_notebook: EVERYONE, append_notebook: EVERYONE, end_shift: EVERYONE,
  decide: ['ceo', 'product-manager'],
  write_plan: ['product-manager', 'architect'],
  write_design: ['product-designer'],
  open_change: ['engineer', 'hr-lead', 'chief-of-staff', 'mechanic'],
  contest: ['engineer', 'hr-lead', 'chief-of-staff', 'product-designer', 'mechanic'],
  route_to_engine: ['product-manager', 'architect', 'ceo', 'chief-of-staff'],
  set_depends_on: ['architect', 'product-manager', 'ceo'],
  rule_on_finding: ['devils-advocate', 'architect', 'ceo'],
  release: ['release-manager'],
  revert: ['release-manager'],
  reopen: ['chief-of-staff'],
  withdraw: ['product-manager', 'ceo'],
  set_roadmap: ['ceo'],
};
const NOT_PROGRESS = new Set(['set_status', 'read_thread', 'board', 'get_item', 'end_shift']);

function allowed(name: string, role: Role) {
  if (name === 'submit_review') return role.owns_checks.length > 0;
  const w = WHO[name];
  return w === EVERYONE || (w ?? []).includes(role.id);
}

export function officeTools(ctx: A.Ctx, h: Hooks): OfficeTool[] {
  const run = async (name: string, fn: () => Promise<string>) => {
    try {
      const text = await fn();
      if (!NOT_PROGRESS.has(name)) h.progress();
      return { content: [{ type: 'text' as const, text }] };
    } catch (e) {
      if (e instanceof A.Refusal) return { content: [{ type: 'text' as const, text: `Refused: ${e.message}` }], isError: true };
      throw e;
    }
  };
  const item = z.number().int().positive().describe('Work item number, e.g. 12 for #12');
  const size = z.enum(['small', 'medium', 'large']);

  const t = ((...a: Parameters<typeof tool>) => tool(...a)) as unknown as (name: string, desc: string, shape: Record<string, z.ZodType>, fn: (a: any) => Promise<CallToolResult>) => OfficeTool;
  const all: OfficeTool[] = [
    t('set_status', "Set the one line the owner's dashboard shows as what you are doing right now. Update it whenever you start something new, in the same turn as your next tool call.",
      { text: z.string().min(1).max(140) }, a => run('set_status', () => A.setStatus(ctx, a.text))),
    t('post', 'Post a message on a work item thread. Leave out work_item to post company-wide.',
      { work_item: item.optional(), text: z.string().min(1) }, a => run('post', () => A.post(ctx, a.work_item ?? null, a.text))),
    t('read_thread', 'Read the latest 40 messages on a work item.', { work_item: item }, a => run('read_thread', () => A.readThread(ctx, a.work_item))),
    t('board', 'List every open work item with its stage and owner.', {}, () => run('board', () => A.board(ctx))),
    t('get_item', 'Read a work item in full: pitch, conditions, plans, design, branch, PR, dependencies, and every review of each check (latest first).',
      { work_item: item }, a => run('get_item', () => A.describeItem(ctx, a.work_item))),
    t('file_idea', 'Pitch an idea. It opens a debate. Give real evidence. Search the board first: an idea with the same title as an open item is refused.',
      { title: z.string().min(3).max(120), problem: z.string(), who: z.string(), evidence: z.string(), size,
        touches_data: z.boolean().describe('True if it touches personal data, email, privacy or the public website'),
        changes_screens: z.boolean().describe('True if it changes something people see in Quad or on its website (then the product designer debates it)') },
      a => run('file_idea', () => A.fileIdea(ctx, a))),
    t('file_bug', 'Report a bug. The product manager triages it. Search the board first: a bug with the same title as an open item is refused.',
      { title: z.string().min(3).max(120), details: z.string() },
      a => run('file_bug', () => A.fileBug(ctx, a))),
    t('hand_off', 'Ask someone to act on a work item: it queues a job for them with what you write. A post never starts anyone\'s shift; this does. Name a role (qa-tester, architect, product-manager) or one employee (engineer-1). The item\'s own builder gets a fix job.',
      { work_item: item, to: z.string().min(2).max(40).describe('A role id or an employee id'), what: z.string().min(1).max(1500).describe('Exactly what they must do, and why') },
      a => run('hand_off', () => A.handOff(ctx, a.work_item, a.to, a.what))),
    t('withdraw', 'Take work off the board that is not needed: already done by other work, or not worth finishing. Its queued jobs are dropped and its pull request closed. Give the reason.',
      { work_item: item, reason: z.string().min(1) }, a => run('withdraw', () => A.withdraw(ctx, a.work_item, a.reason))),
    t('set_depends_on', 'Set the work items that must be released before this one, at any stage before release (replaces the list; an empty list clears it). Use it when an item planned as small, or one already in build, turns out to need other work live first. Its build and fix shifts wait until those are released, and so does its release. Give the reason.',
      { work_item: item, depends_on: z.array(item).max(10), reason: z.string().min(1) },
      a => run('set_depends_on', () => A.setDependsOn(ctx, a.work_item, a.depends_on, a.reason))),
    t('route_to_engine', "Send an item that needs the company's engine changed to the mechanic, instead of parking it for the owner. The mechanic may change only the briefings, the event log, the signals and the credits code (and their tests); if the fix needs anything else (dispatch, office tools, jobs, roles, guards, sandbox, secrets, release rules, usage caps, the schema, workflows), that is the owner's core: say so and park it instead. Give the reason: what in the engine has to change.",
      { work_item: item, reason: z.string().min(1) }, a => run('route_to_engine', () => A.routeToEngine(ctx, a.work_item, a.reason))),
    t('argue', 'Add your position to a pitch being debated. At most twice per pitch.', { work_item: item, position: z.string().min(1) },
      a => run('argue', () => A.argue(ctx, a.work_item, a.position))),
    t('decide', 'Approve, reject or park a pitch (CEO) or a bug (product manager), with a reason. The CEO may also park work in planning, design or build that has no PR yet. An approval may set conditions the plan must meet.',
      { work_item: item, verdict: z.enum(['approve', 'reject', 'park']), reason: z.string().min(1),
        conditions: z.array(z.string().min(1).max(300)).max(10).optional().describe('Approval only: short conditions the plan must meet, one per entry') },
      a => run('decide', () => A.decide(ctx, a.work_item, a.verdict, a.reason, a.conditions ?? []))),
    t('write_plan', 'Write the product plan (product manager: include size and needs_design) or the technical plan (architect: include depends_on if other items must be released first).',
      { work_item: item, part: z.enum(['product', 'technical']), plan: z.string().min(1), size: size.optional(), needs_design: z.boolean().optional(),
        depends_on: z.array(item).max(10).optional().describe('Technical plan only: work items that must be released before this one') },
      a => run('write_plan', () => A.writePlan(ctx, a.work_item, a.part === 'product'
        ? { part: 'product', plan: a.plan, size: a.size ?? A.refuse('A product plan needs a size.'), needs_design: a.needs_design ?? false }
        : { part: 'technical', plan: a.plan, depends_on: a.depends_on }))),
    t('write_design', 'Save the design for a work item in design.', { work_item: item, design: z.string().min(1) },
      a => run('write_design', () => A.writeDesign(ctx, a.work_item, a.design))),
    t('open_change', 'Publish your committed branch and open or update its pull request. The engine works out which checks it owes.',
      { work_item: item.optional().describe('Leave out only for a change with no work item yet'), title: z.string().min(3).max(100), summary: z.string().min(1) },
      a => run('open_change', () => A.openChange(ctx, a))),
    t('submit_review', 'Submit your check: pass, or block with findings (where, why, fix).',
      { work_item: item, check: z.string(), verdict: z.enum(['pass', 'block']),
        findings: z.array(z.object({ where: z.string(), why: z.string(), fix: z.string() })).default([]) },
      a => run('submit_review', () => A.submitReview(ctx, a.work_item, a.check, a.verdict, a.findings))),
    t('contest', "Ask the devil's advocate to test a blocking finding you believe is wrong.",
      { review: z.number().int().positive(), finding: z.number().int().min(1), argument: z.string().min(1) },
      a => run('contest', () => A.contest(ctx, a.review, a.finding - 1, a.argument))),
    t('rule_on_finding', 'Rule on a finding: upheld, narrowed or refuted, with a reason. A refuted finding stops blocking.',
      { review: z.number().int().positive(), finding: z.number().int().min(1), ruling: z.enum(['upheld', 'narrowed', 'refuted']), note: z.string().min(1) },
      a => run('rule_on_finding', () => A.ruleOnFinding(ctx, a.review, a.finding - 1, a.ruling, a.note))),
    t('release', 'Release a change whose checks have all passed: migrations, merge, live check, revert if broken.',
      { work_item: item }, a => run('release', () => A.release(ctx, a.work_item))),
    t('revert', 'Undo a broken release whose automatic revert failed: reverts its merge commit on main and sends the work back to its builder.',
      { work_item: item }, a => run('revert', () => A.revert(ctx, a.work_item))),
    t('reopen', 'Send stranded work back to build: a broken item, or a parked item that already has a plan. Give the reason.',
      { work_item: item, reason: z.string().min(1) }, a => run('reopen', () => A.reopen(ctx, a.work_item, a.reason))),
    t('set_roadmap', "Replace the company's roadmap.", { text: z.string().min(1) }, a => run('set_roadmap', () => A.setRoadmap(ctx, a.text))),
    t('write_notebook', 'Replace your private notebook: short notes your next shift needs. Under 2,000 words.',
      { text: z.string() }, a => run('write_notebook', () => A.writeNotebook(ctx, a.text))),
    t('append_notebook', 'Add one short dated entry to the end of your notebook without rewriting it. Refused if the notebook would pass 2,000 words: tidy it with write_notebook first.',
      { text: z.string().min(1).max(1000) }, a => run('append_notebook', () => A.appendNotebook(ctx, a.text))),
    t('end_shift', 'End your shift. Call it last, once, with what you did and what should happen next.',
      { summary: z.string().min(1), next_steps: z.string().min(1) },
      async a => { h.end(a.summary, a.next_steps); return { content: [{ type: 'text' as const, text: 'Shift over. Stop now.' }] }; }),
  ];
  return all.filter(t => allowed(t.name, ctx.role));
}
