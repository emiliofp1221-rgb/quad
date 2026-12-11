import type { EventRow, RoleMap, Snapshot, WorkItem } from '../src/types';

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

export const SNAP: Snapshot = {
  settings: {
    paused: false, paused_reason: null, releases_paused: false, releases_paused_reason: null,
    usage_cap: 0.5, boost_cap: null, boost_until: null, auth_mode: 'subscription', auth_retry_at: null, max_concurrent: 6,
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
    item(11, 'Parent view', 'debate', '2026-12-10T10:00:00Z'),
    item(13, 'Weekly summary for counselors', 'decided', '2026-12-10T13:00:00Z'),
    item(14, 'Essay deadline reminders', 'plan', '2026-12-10T12:00:00Z'),
    item(15, 'Essay page on phones', 'build', '2026-12-10T13:44:00Z', { kind: 'change', owner: 'engineer-1' }),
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
    { id: 40, role: 'code-reviewer', employee: 'code-reviewer', work_item: 12, kind: 'check:code-review', state: 'running', created_at: '2026-12-10T13:40:00Z', started_at: '2026-12-10T13:47:00Z' },
    { id: 41, role: 'security-reviewer', employee: 'security-reviewer', work_item: 12, kind: 'check:security', state: 'queued', created_at: '2026-12-10T13:40:00Z', started_at: null },
    { id: 42, role: 'engineer', employee: 'engineer-1', work_item: 15, kind: 'build', state: 'running', created_at: '2026-12-10T13:40:00Z', started_at: '2026-12-10T13:44:00Z' },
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
};

/** Newest first, as loadTimeline returns them. */
export const EVENTS: EventRow[] = [
  { id: 103, shift: 77, at: '2026-12-10T13:55:00Z', kind: 'tool', tool: 'Edit', target: 'src/app/EssayPage.tsx', text: null },
  { id: 102, shift: 77, at: '2026-12-10T13:50:00Z', kind: 'say', tool: null, target: null, text: 'The essay page needs a narrower column on phones.' },
  { id: 101, shift: 77, at: '2026-12-10T13:45:00Z', kind: 'deny', tool: 'Bash', target: 'printenv', text: 'Reading the environment is not allowed.' },
  { id: 90, shift: 70, at: '2026-12-10T09:00:00Z', kind: 'end', tool: null, target: null, text: 'success' },
];
