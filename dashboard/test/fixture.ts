import type { EventRow, Job, Message, RoleMap, Shift, Snapshot, WorkItem } from '../src/types';
import { parseCostReport } from '../src/cost';

export const NOW = new Date('2026-12-10T13:56:00Z');

export const ROLES: RoleMap = new Map([
  ['ceo', { title: 'CEO', team: 'leadership', model: 'opus', max_turns: 60, budget: 600_000, owns_checks: ['ceo-approval'],
    routines: [{ name: 'decide-pitches', every: 'daily 13:00' }, { name: 'weekly-plan', every: 'weekly mon 09:00' }] }],
  ['chief-of-staff', { title: 'Chief of staff', team: 'leadership', model: 'opus', max_turns: 40, budget: 300_000,
    routines: [{ name: 'daily-summary', every: 'daily 22:00' }, { name: 'weekly-retro', every: 'weekly fri 20:00' }] }],
  ['product-manager', { title: 'Product manager', team: 'product', model: 'opus', max_turns: 60, budget: 500_000 }],
  ['engineer', { title: 'Engineer', team: 'engineering', model: 'opus', headcount: 3, max_turns: 150, budget: 1_500_000, needs: ['browser', 'local-db'] }],
  ['code-reviewer', { title: 'Code reviewer', team: 'review-board', model: 'opus', max_turns: 60, budget: 600_000, owns_checks: ['code-review'] }],
  ['security-reviewer', { title: 'Security reviewer', team: 'review-board', model: 'fable', max_turns: 60, budget: 600_000, owns_checks: ['security'] }],
  ['qa-tester', { title: 'QA tester', team: 'quality', model: 'sonnet', max_turns: 100, budget: 800_000, owns_checks: ['tests'], needs: ['browser', 'local-db'] }],
  ['design-critic', { title: 'Design critic', team: 'design', model: 'opus', max_turns: 40, budget: 400_000, owns_checks: ['design'] }],
]);

const item = (id: number, title: string, stage: WorkItem['stage'], updated: string, extra: Partial<WorkItem> = {}): WorkItem =>
  ({ id, kind: 'idea', title, stage, author: 'ceo', owner: null, size: null, pr: null, created_at: '2026-12-01T09:00:00Z', updated_at: updated, ...extra });

const shiftRow = (id: number, employee: string, model: string, started_at: string, mins: number | null, kind: string, work_item: number | null,
  outcome: string | null, tokens: number, cost = 0): Shift => ({
  id, employee, model, started_at, ended_at: mins == null ? null : new Date(Date.parse(started_at) + mins * 60_000).toISOString(),
  turns: Math.round(tokens / 10_000), total_tokens: tokens, cost_usd: cost, outcome, summary: null, work: { kind, work_item },
});

const job = (id: number, role: string, employee: string | null, work_item: number | null, kind: string, state: Job['state'], priority: number,
  created_at: string, extra: Partial<Job> = {}): Job =>
  ({ id, role, employee, work_item, kind, state, priority, not_before: created_at, created_at, started_at: state === 'running' ? created_at : null, ...extra });

const message = (id: number, work_item: number | null, author: string, created_at: string, body: string, kind: Message['kind'] = 'note'): Message =>
  ({ id, work_item, author, kind, body, created_at });

const ALERT = message(904, null, 'engine', '2026-12-10T03:05:00Z', 'Job #212 (routine:watch for site-watcher) failed twice; last outcome infra. The chief of staff should look at it.', 'alert');

/** public.cost_report() as the notebook might return it: some numbers as strings, as bigint and numeric arrive. */
export function rawCost(): unknown {
  const days = ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05',
    '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'];
  const tokens = [900, 1100, 400, 300, 1500, 1700, 1600, 2000, 1400, 600, 900, 2200, 1800, 1240].map(k => k * 1000);
  return {
    by_day: days.map((day, i) => ({
      day, tokens: String(tokens[i]), cost_usd: i === 13 ? 4.12 : i % 5 === 0 ? 1.5 : 0, shifts: 10 + (i % 7),
      cache_read: tokens[i] * 6, cache_write: tokens[i] / 2,
    })),
    by_employee: [
      { employee: 'engineer-2', tokens: '2100000', cost_usd: 0, shifts: 9 },
      { employee: 'engineer-1', tokens: 1_500_000, cost_usd: 4.12, shifts: 7 },
      { employee: 'ceo', tokens: 900_000, cost_usd: 0, shifts: 4 },
    ],
    by_item: [
      { work_item: 16, title: 'Faster school search', tokens: 1_200_000, cost_usd: 0, shifts: 6 },
      { work_item: 15, title: 'Essay page on phones', tokens: 1_550_000, cost_usd: 4.12, shifts: 2 },
      { work_item: null, title: null, tokens: 400_000, cost_usd: 0, shifts: 5 },
    ],
  };
}

export const SNAP: Snapshot = {
  settings: {
    paused: false, paused_reason: null, releases_paused: false, releases_paused_reason: null,
    usage_cap: 0.5, boost_cap: null, boost_until: null, auth_mode: 'subscription', auth_retry_at: null, max_concurrent: 6,
    chores: { daily: '2026-12-10T04:20:00Z', sweep: '2026-12-10T13:10:00Z', dispatch: '2026-12-10T13:52:00Z' },
    owner_focus: 'Counselors first. Nothing that needs data we must keep correct ourselves.',
  },
  employees: [
    { id: 'ceo', role: 'ceo', state: 'working', work_item: null, status_line: 'Choosing next week’s priorities', shift_started: '2026-12-10T13:14:00Z' },
    { id: 'chief-of-staff', role: 'chief-of-staff', state: 'off', work_item: null, status_line: '', shift_started: null },
    { id: 'product-manager', role: 'product-manager', state: 'working', work_item: 14, status_line: 'Writing the plan for essay reminders', shift_started: '2026-12-10T13:38:00Z' },
    { id: 'engineer-1', role: 'engineer', state: 'working', work_item: 15, status_line: 'Editing the essay page', shift_started: '2026-12-10T13:44:00Z' },
    { id: 'engineer-2', role: 'engineer', state: 'working', work_item: 16, status_line: 'Building Quad to check the change works', shift_started: '2026-12-10T12:36:00Z' },
    { id: 'code-reviewer', role: 'code-reviewer', state: 'working', work_item: 12, status_line: 'Reviewing change #12: counselor invites', shift_started: '2026-12-10T13:47:00Z' },
    { id: 'security-reviewer', role: 'security-reviewer', state: 'queued', work_item: 12, status_line: '', shift_started: null },
    { id: 'qa-tester', role: 'qa-tester', state: 'off', work_item: null, status_line: '', shift_started: null },
  ],
  usage: [
    { window_type: 'seven_day', status: 'allowed', utilization: 0.31, resets_at: '2026-12-17T18:00:00Z', updated_at: '2026-12-10T13:50:00Z' },
    { window_type: 'five_hour', status: 'allowed', utilization: 0.12, resets_at: '2026-12-10T16:00:00Z', updated_at: '2026-12-10T13:50:00Z' },
  ],
  items: [
    item(10, 'Dark mode', 'debate', '2026-12-10T11:00:00Z'),
    item(11, 'Parent view', 'debate', '2026-12-10T10:00:00Z', { author: 'user-researcher', created_at: '2026-12-10T09:30:00Z' }),
    item(13, 'Weekly summary for counselors', 'decided', '2026-12-10T13:00:00Z'),
    item(14, 'Essay deadline reminders', 'plan', '2026-12-10T12:00:00Z'),
    item(15, 'Essay page on phones', 'build', '2026-12-10T13:44:00Z', { kind: 'change', owner: 'engineer-1', author: 'engineer-1', created_at: '2026-12-10T13:40:00Z' }),
    item(16, 'Faster school search', 'build', '2026-12-10T12:36:00Z', { kind: 'change', owner: 'engineer-2' }),
    item(12, 'Counselor invites', 'checks', '2026-12-10T13:30:00Z', { kind: 'change', owner: 'engineer-2', pr: 31 }),
    item(8, 'Clearer sign-in email', 'released', '2026-12-09T15:00:00Z', { kind: 'bug' }),
    item(9, 'School list fix', 'released', '2026-12-08T15:00:00Z', { kind: 'bug' }),
    item(7, 'Study streaks with badges', 'rejected', '2026-12-07T15:00:00Z'),
    item(6, 'Scholarship finder', 'parked', '2026-12-06T13:00:00Z'),
    item(5, 'Export the student list', 'released', '2026-11-20T15:00:00Z', { kind: 'change' }),
  ],
  reviews: [
    { id: 1, work_item: 12, check_name: 'code-review', reviewer: 'code-reviewer', verdict: 'block',
      findings: [{ where: 'src/lib/invites.ts:40', why: 'Nothing limits how many invites one counselor sends, so one account could email thousands of addresses.', fix: 'Allow 10 invites a minute per counselor, and say so in the dialog.' }], commit_sha: 'a1', created_at: '2026-12-10T12:00:00Z' },
    { id: 2, work_item: 12, check_name: 'tests', reviewer: 'qa-tester', verdict: 'pass', findings: [], commit_sha: 'a1', created_at: '2026-12-10T12:10:00Z' },
    { id: 3, work_item: 12, check_name: 'design', reviewer: 'design-critic', verdict: 'block',
      findings: [{ where: 'Invite dialog', why: 'Too narrow for 50 addresses on a laptop.', fix: 'Make it as wide as the page content.', ruling: 'refuted' }], commit_sha: 'a1', created_at: '2026-12-10T12:20:00Z' },
  ],
  jobs: [
    job(40, 'code-reviewer', 'code-reviewer', 12, 'check:code-review', 'running', 20, '2026-12-10T13:40:00Z', { started_at: '2026-12-10T13:47:00Z' }),
    job(41, 'security-reviewer', 'security-reviewer', 12, 'check:security', 'queued', 20, '2026-12-10T13:40:00Z'),
    job(42, 'engineer', 'engineer-1', 15, 'build', 'running', 50, '2026-12-10T13:40:00Z', { started_at: '2026-12-10T13:44:00Z' }),
    job(43, 'engineer', 'engineer-2', 16, 'build', 'running', 50, '2026-12-10T12:30:00Z'),
    job(44, 'ceo', 'ceo', null, 'routine:weekly-plan', 'running', 60, '2026-12-10T13:10:00Z'),
    job(45, 'product-manager', 'product-manager', 14, 'plan', 'running', 50, '2026-12-10T13:35:00Z'),
    job(46, 'devils-advocate', null, 11, 'debate', 'queued', 40, '2026-12-10T09:31:00Z'),
    job(47, 'product-manager', null, 13, 'plan', 'queued', 50, '2026-12-10T13:01:00Z'),
    job(48, 'chief-of-staff', 'chief-of-staff', null, 'routine:daily-summary', 'queued', 60, '2026-12-10T13:00:00Z', { not_before: '2026-12-10T22:00:00Z' }),
  ],
  decisions: [
    { id: 3, work_item: 13, decided_by: 'ceo', what: 'approve #13', why: 'Counselors asked for it in three interviews.', created_at: '2026-12-10T13:00:00Z' },
    { id: 2, work_item: 7, decided_by: 'ceo', what: 'reject #7', why: 'Nobody asked for it, and badges pull students toward streaks instead of deadlines.', created_at: '2026-12-09T10:00:00Z' },
  ],
  report: {
    by_employee: [
      { employee: 'engineer-2', today: 530_000, week: 2_100_000, shifts: 9 },
      { employee: 'engineer-1', today: 410_000, week: 1_500_000, shifts: 7 },
      { employee: 'ceo', today: 300_000, week: 900_000, shifts: 4 },
    ],
    by_task: [
      { work_item: 16, title: 'Faster school search', tokens: 1_200_000, shifts: 6 },
      { work_item: null, title: null, tokens: 400_000, shifts: 5 },
    ],
    by_day: [
      { day: '2026-12-09', tokens: 1_800_000, shifts: 20 },
      { day: '2026-12-10', tokens: 1_240_000, shifts: 11 },
    ],
  },
  alerts: [ALERT],
  /** Newest first. */
  posts: [
    message(906, 12, 'devils-advocate', '2026-12-10T12:55:00Z', 'Ruling on review #3, finding 1: refuted. The dialog matches the rest of Quad.', 'summary'),
    ALERT,
    message(903, 8, 'engine', '2026-12-09T15:00:00Z', 'Released PR #29 as 9f3c2ab. The live site is up.', 'summary'),
    message(902, 9, 'release-manager', '2026-12-08T15:00:00Z', 'Released PR #27 as 4b1d2e9. The live site is up.', 'summary'),
  ],
  /** The last 26 hours, oldest first, consistent with the employees above. */
  shifts: [
    shiftRow(60, 'chief-of-staff', 'opus', '2026-12-09T22:00:00Z', 6, 'routine:daily-summary', null, 'done', 95_000),
    shiftRow(61, 'site-watcher', 'sonnet', '2026-12-10T02:50:00Z', 11, 'routine:watch', null, 'infra', 0),
    shiftRow(62, 'engineer-1', 'opus', '2026-12-10T05:00:00Z', 150, 'build', 15, 'max_turns', 1_380_000, 4.12),
    shiftRow(63, 'engineer-2', 'opus', '2026-12-10T09:30:00Z', 160, 'fix', 12, 'done', 1_100_000),
    shiftRow(64, 'qa-tester', 'sonnet', '2026-12-10T12:05:00Z', 30, 'check:tests', 12, 'done', 300_000),
    shiftRow(65, 'design-critic', 'opus', '2026-12-10T12:15:00Z', 9, 'check:design', 12, 'done', 80_000),
    shiftRow(80, 'engineer-2', 'opus', '2026-12-10T12:36:00Z', null, 'build', 16, null, 530_000),
    shiftRow(66, 'ceo', 'opus', '2026-12-10T13:00:00Z', 8, 'routine:decide-pitches', null, 'done', 70_000),
    shiftRow(78, 'ceo', 'opus', '2026-12-10T13:14:00Z', null, 'routine:weekly-plan', null, null, 230_000),
    shiftRow(79, 'product-manager', 'opus', '2026-12-10T13:38:00Z', null, 'plan', 14, null, 120_000),
    shiftRow(77, 'engineer-1', 'opus', '2026-12-10T13:44:00Z', null, 'build', 15, null, 170_000),
    shiftRow(81, 'code-reviewer', 'opus', '2026-12-10T13:47:00Z', null, 'check:code-review', 12, null, 60_000),
  ],
  cost: parseCostReport(rawCost()),
};

/** Newest first, as loadTimeline returns them. */
export const EVENTS: EventRow[] = [
  { id: 103, shift: 77, employee: 'engineer-1', at: '2026-12-10T13:55:00Z', kind: 'tool', tool: 'Edit', target: 'src/app/EssayPage.tsx', text: null },
  { id: 102, shift: 77, employee: 'engineer-1', at: '2026-12-10T13:50:00Z', kind: 'say', tool: null, target: null, text: 'The essay page needs a narrower column on phones.' },
  { id: 101, shift: 77, employee: 'engineer-1', at: '2026-12-10T13:45:00Z', kind: 'deny', tool: 'Bash', target: 'printenv', text: 'Reading the environment is not allowed.' },
  { id: 90, shift: 70, employee: 'engineer-1', at: '2026-12-10T09:00:00Z', kind: 'end', tool: null, target: null, text: 'success' },
];

/** The company-wide live log, newest first, as loadLog returns it. */
export const LOG: EventRow[] = [
  { id: 210, shift: 81, employee: 'code-reviewer', at: '2026-12-10T13:55:40Z', kind: 'tool', tool: 'Read', target: 'src/lib/invites.ts', text: null },
  { id: 209, shift: 80, employee: 'engineer-2', at: '2026-12-10T13:55:12Z', kind: 'tool', tool: 'Bash', target: 'npm run build', text: null },
  EVENTS[0],
  { id: 208, shift: 79, employee: 'product-manager', at: '2026-12-10T13:53:05Z', kind: 'status', tool: null, target: null, text: 'Writing the plan for essay reminders' },
  { id: 207, shift: 81, employee: 'code-reviewer', at: '2026-12-10T13:51:30Z', kind: 'say', tool: null, target: null, text: 'The rate limit is in place; checking the dialog copy next.' },
  EVENTS[1],
  { id: 206, shift: 78, at: '2026-12-10T13:49:00Z', kind: 'tool', tool: 'mcp__office__read_roadmap', target: null, text: null },
  EVENTS[2],
];
