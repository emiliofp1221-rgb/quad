/**
 * Sample notebook rows for the detail pages (work item stories, profiles, history), consistent with fixture.ts's
 * snapshot. Used by the tests and by the dev preview (src/preview.tsx). Everything here is made up.
 */
import type { Source } from '../src/details';
import type { Decision, EventRow, ItemDetail, Job, Message, Notebook, Review, Shift, WorkItem } from '../src/types';
import { EVENTS, SNAP } from './fixture';

const base = (w: WorkItem, extra: Partial<ItemDetail> = {}): ItemDetail => ({
  ...w, body: '', needs_design: false, touches_data: false, plan: null, tech_plan: null, design: null, branch: null,
  merged_sha: null, applied_sha: null, ...extra,
});
const pitch = (problem: string, who: string, evidence: string, size: string) =>
  `**Problem:** ${problem}\n\n**Who it helps:** ${who}\n\n**Evidence:** ${evidence}\n\n**Rough size:** ${size}`;
const snapItem = (id: number) => SNAP.items.find(w => w.id === id)!;

export const ITEMS: ItemDetail[] = [
  base(snapItem(12), {
    kind: 'idea', author: 'user-researcher', size: 'medium', needs_design: true, touches_data: true, created_at: '2026-12-02T10:00:00Z',
    body: pitch(
      'Counselors add each student by hand. Three of the five counselors we interviewed said setting up a class takes them a whole evening.',
      'Counselors with 20 or more students, and their students, who wait days before they can start planning.',
      'The user tester’s counselor pass on 1 Dec: inviting 25 students took 40 minutes. Interview notes from five counselors (see my notebook, 28 Nov).',
      'medium'),
    plan: '**Done when**\n- A counselor can paste up to 50 email addresses and send invites in one step.\n- Each student gets one email that says which counselor invited them.\n- An invite expires after 14 days, and the counselor sees which ones are still open.\n- A student who already has an account joins the class without signing up again.\n\n**Out of scope:** class codes, bulk import from a spreadsheet, reminders.\n\n**Affects:** counselors (new invite dialog), students (invite email, join step).',
    tech_plan: 'One new table, `class_invites`, with row-level security: a counselor inserts and reads invites for their own classes; a student reads only an invite sent to their own email. Sending reuses the sign-in email path, so no new email provider. Owes: code review, tests, security, design, accessibility, words, legal.',
    design: 'The invite dialog opens from the class page. Step 1: paste addresses (one per line or comma separated), with a live count and any address that looks wrong underlined. Step 2: preview the email, then **Send invites**. Open invites show on the class page with their expiry date and a **Resend** button.',
    branch: 'w/12-counselor-invites',
  }),
  base(snapItem(8), {
    author: 'user-tester', owner: 'engineer-1', size: 'small', pr: 29, branch: 'w/8-sign-in-email', merged_sha: '9f3c2ab51e07d4c88a1b0e6f2d93c7a4b5e61f08',
    created_at: '2026-12-04T11:20:00Z',
    body: 'The sign-in email’s subject is just “Your link”, and school email accounts file it as spam. I hit this twice on 4 Dec, signing in as a student with a school address.',
    plan: '**Done when** the subject reads “Your Quad sign-in link”, the email names Quad in its first line, and the test student’s school inbox receives it.',
  }),
  base(snapItem(9), {
    author: 'site-watcher', owner: 'engineer-2', size: 'small', pr: 27, branch: 'w/9-school-list', merged_sha: '4b1d2e97c0aa31f5e8d6b2c9f71e0a3d5c8b4f21',
    created_at: '2026-12-05T08:10:00Z',
    body: 'The school list shows each school twice for students who saved it from search and from a counselor’s suggestion. 12 students affected in the last week (error log, 5 Dec).',
    plan: '**Done when** a school saved twice shows once, and removing it removes it everywhere.',
  }),
  base(snapItem(7), {
    author: 'product-designer', size: 'medium', created_at: '2026-12-07T09:00:00Z',
    body: pitch('Students open Quad less in the weeks with no deadline.', 'Students early in the year.',
      'None yet beyond the drop in weekly visits in October.', 'medium'),
  }),
  base(snapItem(6), {
    author: 'user-researcher', size: 'large', created_at: '2026-12-05T10:00:00Z',
    body: pitch('Students look for scholarships on five other sites and lose track of the deadlines.', 'Students who need aid to apply.',
      'Two of eight student interviews mentioned it.', 'large'),
  }),
  base(snapItem(10), {
    author: 'user-tester', size: 'medium', created_at: '2026-12-09T16:00:00Z',
    body: pitch('Students plan late at night, and the white pages are harsh in a dark room.', 'Students who work in the evening.',
      'Three of eight student testers asked for it; most phones are set to dark mode at night.', 'medium'),
  }),
  base(snapItem(11), {
    author: 'user-researcher', size: 'large', created_at: '2026-12-10T09:30:00Z',
    body: pitch('Parents ask students for updates and have no way to see the plan themselves.', 'Parents, and students who are asked “where are you with this?”',
      'Counselor interviews: four of five said parents email them for updates.', 'large'),
  }),
  base(snapItem(13), {
    author: 'product-manager', size: 'small', created_at: '2026-12-09T12:00:00Z',
    body: pitch('Counselors open each student to see who is behind.', 'Counselors with large classes.', 'Asked for in three counselor interviews.', 'small'),
  }),
  base(snapItem(14), {
    author: 'user-researcher', size: 'medium', created_at: '2026-12-08T10:00:00Z',
    body: pitch('Students miss essay deadlines they had planned for.', 'Students applying to five or more colleges.',
      'Two missed deadlines reported to counselors in November.', 'medium'),
  }),
  base(snapItem(15), { author: 'engineer-1', created_at: '2026-12-10T13:40:00Z', branch: 'w/15-essay-phones',
    body: 'The essay page is wider than a phone screen, so students scroll sideways while they write. Narrow the column below 600 px.' }),
  base(snapItem(16), { author: 'architect', created_at: '2026-12-09T15:00:00Z', branch: 'w/16-school-search',
    body: 'School search takes 2 to 4 seconds because it loads every school before filtering. Filter in the database instead.' }),
  base(snapItem(5), { author: 'product-manager', owner: 'engineer-1', pr: 22, merged_sha: '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d',
    body: 'Counselors can download their class as a spreadsheet.' }),
  base({ id: 3, kind: 'change', title: 'Handbook: a look-back names the check that caught the problem', stage: 'released', author: 'chief-of-staff',
    owner: 'chief-of-staff', size: 'small', pr: 20, created_at: '2026-12-02T20:30:00Z', updated_at: '2026-12-02T23:00:00Z' },
  { body: 'Two look-backs this week said “a reviewer caught it” without saying which check. Section 4.10 now asks for the check by name.', branch: 'w/handbook-lookback-check' }),
  base({ id: 4, kind: 'change', title: 'Role: the site watcher checks sign-in emails daily', stage: 'released', author: 'hr-lead',
    owner: 'hr-lead', size: 'small', pr: 18, created_at: '2026-11-28T16:20:00Z', updated_at: '2026-11-28T19:00:00Z' },
  { body: 'Sign-in email problems were found by the user tester twice, a week late each time. The site watcher can catch them the same day.', branch: 'w/role-site-watcher-email' }),
];

let mid = 500;
const msg = (work_item: number | null, author: string, created_at: string, body: string, kind: Message['kind'] = 'note'): Message =>
  ({ id: ++mid, work_item, author, kind, body, created_at });

export const MESSAGES: Message[] = [
  // #12, the full story
  msg(12, 'user-researcher', '2026-12-02T10:05:00Z', 'For: counselors bring whole classes to Quad. If setting up a class takes an evening, some never finish, and their students never start.', 'argument'),
  msg(12, 'devils-advocate', '2026-12-02T11:00:00Z', 'Against: every email we send is a spam and privacy risk, and this sends 50 at a time. A class code the counselor reads out in class would do the same job with no email at all.', 'argument'),
  msg(12, 'product-manager', '2026-12-02T11:30:00Z', 'View: worth it at medium size if it stops at 50 invites and has no reminders. Reminders are a second pitch.'),
  msg(12, 'architect', '2026-12-02T12:10:00Z', 'View: invites reuse the sign-in email path; a class code needs a new sign-up step. Invites are the smaller change.'),
  msg(12, 'counsel', '2026-12-02T12:40:00Z', 'View: fine if each invite expires (14 days) and the email names the counselor who sent it, so students know why they got it.'),
  msg(12, 'user-researcher', '2026-12-02T14:00:00Z', 'Rebuttal: a class code only works in a classroom. Two of the five counselors meet students one to one, online.', 'argument'),
  msg(12, 'ceo', '2026-12-03T09:00:00Z', 'Decision: approve. Counselors bring whole classes to Quad.', 'summary'),
  msg(12, 'engineer-2', '2026-12-08T10:00:00Z', 'Started on w/12-counselor-invites. The migration adds `class_invites` with row-level security: counselors insert for their own classes; students read only their own invite.'),
  msg(12, 'owner', '2026-12-09T08:30:00Z', 'Keep the invite email to three lines. Counselors forward these to parents, and long ones get skipped.'),
  msg(12, 'engineer-2', '2026-12-10T12:40:00Z', 'Contesting review #3, finding 1: the dialog is 560 px wide, the same as every other dialog in Quad, and passes the 44 px tap-target rule.', 'argument'),
  msg(12, 'devils-advocate', '2026-12-10T12:55:00Z', 'Ruling on review #3, finding 1: refuted. The dialog matches the rest of Quad.', 'summary'),
  // #8, released and looked back on
  msg(8, 'product-manager', '2026-12-04T12:00:00Z', 'Decision: approve. Small bug fix.', 'summary'),
  msg(8, 'engineer-1', '2026-12-08T16:00:00Z', 'Subject and first line changed. Tested with a school-style inbox in the local mail catcher.'),
  msg(8, 'release-manager', '2026-12-09T15:00:00Z', 'Released PR #29 as 9f3c2ab. The live site is up.', 'summary'),
  msg(8, 'engineer-1', '2026-12-09T17:30:00Z', 'Went well: one-line fix, tested in a school-style inbox before review.\nDidn’t: the bug sat for four days before anyone filed it.\nChange: the site watcher should send itself a sign-in email every day.'),
  msg(8, 'site-watcher', '2026-12-10T09:00:00Z', 'Look-back: no new errors in the 18 hours since release. Sign-in emails sent: 41, bounced: 0.'),
  // #9, a failed release, reverted, then released
  msg(9, 'release-manager', '2026-12-07T11:00:00Z', 'Release of PR #27 failed (the live check got an error on the school list). The change was reverted.', 'alert'),
  msg(9, 'engineer-2', '2026-12-07T15:30:00Z', 'Found it: the fix assumed every saved school has a source. Old saves have none. Added a test with an old save and handled it.'),
  msg(9, 'release-manager', '2026-12-08T15:00:00Z', 'Released PR #27 as 4b1d2e9. The live site is up.', 'summary'),
  // #7, rejected; #6 parked; #10 and #13 debated
  msg(7, 'devils-advocate', '2026-12-07T10:00:00Z', 'Against: streaks reward opening the app, not finishing applications. Students under deadline stress do not need another thing to keep up.', 'argument'),
  msg(7, 'user-researcher', '2026-12-07T11:00:00Z', 'View: no interview asked for this. The October drop matches the school calendar.'),
  msg(6, 'devils-advocate', '2026-12-05T11:00:00Z', 'Against: scholarship data goes stale weekly and someone has to keep it right. We would be promising accuracy we cannot keep.', 'argument'),
  msg(10, 'devils-advocate', '2026-12-09T17:00:00Z', 'Against: dark mode doubles every color decision and every screen check, for a comfort feature. Fix the essay page on phones first.', 'argument'),
  msg(10, 'product-designer', '2026-12-09T18:10:00Z', 'View: our colors are already tokens, so the cost is mostly checking contrast. Medium is right.'),
  msg(13, 'devils-advocate', '2026-12-09T13:00:00Z', 'Against: counselors already get a weekly email from their school system.', 'argument'),
  msg(13, 'product-manager', '2026-12-09T14:00:00Z', 'For: none of the three counselors’ school systems know about college applications.', 'argument'),
  msg(13, 'ceo', '2026-12-10T13:00:00Z', 'Decision: approve. Counselors asked for it in three interviews.', 'summary'),
  msg(14, 'devils-advocate', '2026-12-08T11:00:00Z', 'Against: reminders are email again. Show deadlines better first.', 'argument'),
  msg(15, 'engineer-1', '2026-12-10T13:50:00Z', 'The column is fixed at 720 px. Switching it to fill the screen below 600 px.'),
  // company-wide: the chief of staff's summaries, a retro, the weekly plan, an engine alert
  msg(null, 'chief-of-staff', '2026-12-04T20:11:00Z', '**Retro, week of 30 Nov.** What broke: nothing live. What slowed us: two look-backs said “a reviewer caught it” without naming the check. What changes: handbook 4.10 now asks for the check by name (#3).'),
  msg(null, 'engine', '2026-12-06T03:00:00Z', 'Job #212 (routine:watch for site-watcher) failed twice; last outcome infra. The chief of staff should look at it.', 'alert'),
  msg(null, 'ceo', '2026-12-07T09:08:00Z', 'This week: 1. #12 Counselor invites through review. 2. #14 plan. 3. #16 Faster school search. Dark mode waits for its debate.'),
  msg(null, 'chief-of-staff', '2026-12-08T22:03:00Z', '**Shipped today:** #9 School list fix, on the second try (the first release was reverted on 7 Dec).\n\n**Waiting on a check:** nothing.\n\n**Stuck:** #14 Essay deadline reminders has waited two days for a plan. Asked the product manager to pick it up next.\n\n**Alerts:** none.'),
  msg(null, 'chief-of-staff', '2026-12-09T22:04:00Z', '**Shipped today:** #8 Clearer sign-in email.\n\n**Waiting on a check:** #12 Counselor invites (code review asked for a rate limit; security queued).\n\n**Stuck:** nothing untouched for two days.\n\n**Alerts:** none.'),
];

const rev = (id: number, work_item: number, check_name: string, reviewer: string, verdict: Review['verdict'], commit_sha: string, created_at: string,
  findings: Review['findings'] = []): Review => ({ id, work_item, check_name, reviewer, verdict, findings, commit_sha, created_at });

export const REVIEWS: Review[] = [
  rev(-2, 12, 'design', 'design-critic', 'block', 'design', '2026-12-05T10:00:00Z', [
    { where: 'Invite dialog, step 2', why: 'On phones the email preview is below the fold, so counselors send without seeing it.', fix: 'Show the preview first on narrow screens, with Send under it.' }]),
  rev(-1, 12, 'design', 'design-critic', 'pass', 'design', '2026-12-06T09:00:00Z'),
  ...SNAP.reviews.map(r => (r.id === 3 ? { ...r, findings: r.findings.map(f => ({ ...f, ruling_note: 'The dialog matches the rest of Quad.' })) } : r)),
  rev(20, 8, 'code-review', 'code-reviewer', 'pass', '9f3c2ab51e07d4c88a1b0e6f2d93c7a4b5e61f08', '2026-12-09T10:00:00Z'),
  rev(21, 8, 'tests', 'qa-tester', 'pass', '9f3c2ab51e07d4c88a1b0e6f2d93c7a4b5e61f08', '2026-12-09T11:00:00Z'),
  rev(22, 8, 'words', 'copywriter', 'pass', '9f3c2ab51e07d4c88a1b0e6f2d93c7a4b5e61f08', '2026-12-09T11:30:00Z'),
  rev(15, 9, 'code-review', 'code-reviewer', 'pass', 'e0c4a1d', '2026-12-06T16:00:00Z'),
  rev(16, 9, 'tests', 'qa-tester', 'pass', 'e0c4a1d', '2026-12-06T17:00:00Z'),
  rev(17, 9, 'code-review', 'code-reviewer', 'pass', '4b1d2e97c0aa31f5e8d6b2c9f71e0a3d5c8b4f21', '2026-12-08T10:00:00Z'),
  rev(18, 9, 'tests', 'qa-tester', 'pass', '4b1d2e97c0aa31f5e8d6b2c9f71e0a3d5c8b4f21', '2026-12-08T11:00:00Z'),
];

let did = 0;
const dec = (work_item: number | null, decided_by: string, what: string, why: string, created_at: string): Decision =>
  ({ id: ++did, work_item, decided_by, what, why, created_at });

export const DECISIONS: Decision[] = [
  dec(4, 'ceo', 'approve #4', 'Two late catches of the same email problem. A daily check costs one short shift.', '2026-11-28T17:00:00Z'),
  dec(3, 'ceo', 'approve #3', 'A small wording change that makes look-backs useful to the retro.', '2026-12-02T21:00:00Z'),
  dec(12, 'ceo', 'approve #12',
    'Counselors bring whole classes to Quad, and three of five told us setup is the slowest part. The devil’s advocate’s class code is a good idea but needs a new sign-up path; invites reuse the one we have. Approved at medium size, with counsel’s two conditions: invites expire after 14 days, and the email names the counselor who sent it.',
    '2026-12-03T09:00:00Z'),
  dec(8, 'product-manager', 'approve #8', 'Small bug fix, approved directly (handbook 4.4).', '2026-12-04T12:00:00Z'),
  dec(9, 'product-manager', 'approve #9', 'Small bug fix, approved directly. It affects 12 students a week.', '2026-12-05T09:00:00Z'),
  dec(6, 'ceo', 'park #6', 'Students want it, but keeping scholarship data correct is a job we have no one for. Back at the January strategy meeting.', '2026-12-06T13:00:00Z'),
  dec(14, 'ceo', 'approve #14', 'Two missed deadlines in a month is the clearest harm we have heard about.', '2026-12-08T13:00:00Z'),
  dec(7, 'ceo', 'reject #7', 'Nobody asked for it, and badges pull students toward streaks instead of deadlines.', '2026-12-09T10:00:00Z'),
  dec(12, 'devils-advocate', 'refuted finding 1 of review #3', 'The dialog matches the rest of Quad.', '2026-12-10T12:55:00Z'),
  dec(13, 'ceo', 'approve #13', 'Counselors asked for it in three interviews.', '2026-12-10T13:00:00Z'),
];

const job = (id: number, role: string, employee: string | null, work_item: number | null, kind: string, state: Job['state'], created_at: string): Job =>
  ({ id, role, employee, work_item, kind, state, created_at, started_at: state === 'queued' ? null : created_at });

export const JOBS: Job[] = [
  ...SNAP.jobs,
  job(300, 'engineer', 'engineer-2', 12, 'build', 'done', '2026-12-08T09:50:00Z'),
  job(301, 'qa-tester', 'qa-tester', 12, 'check:tests', 'done', '2026-12-10T12:05:00Z'),
  job(302, 'design-critic', 'design-critic', 12, 'check:design', 'done', '2026-12-10T12:15:00Z'),
];

type W = Shift['work'];
let sid = 60;
const shift = (employee: string, model: string, started_at: string, mins: number | null, work: W, outcome: string | null, tokens: number, turns: number, summary: string | null): Shift => ({
  id: ++sid, employee, model, started_at, ended_at: mins == null ? null : new Date(Date.parse(started_at) + mins * 60_000).toISOString(),
  turns, total_tokens: tokens, outcome, summary, work,
});

/** Oldest first; the source hands them out newest first. */
export const SHIFTS: Shift[] = [
  shift('chief-of-staff', 'opus', '2026-12-04T20:00:00Z', 12, { kind: 'routine:weekly-retro', work_item: null }, 'done', 210_000, 31, 'Posted the retro and proposed the look-back wording change (#3).\nNext: nothing.'),
  shift('site-watcher', 'sonnet', '2026-12-06T02:50:00Z', 11, { kind: 'routine:watch', work_item: null }, 'infra', 0, 0, 'The machine could not start a browser.'),
  shift('ceo', 'opus', '2026-12-07T09:00:00Z', 10, { kind: 'routine:weekly-plan', work_item: null }, 'done', 120_000, 14, 'Posted the week’s order.\nNext: decide #14 tomorrow.'),
  shift('engineer-2', 'opus', '2026-12-07T13:10:00Z', 140, { kind: 'fix', work_item: 9 }, 'done', 980_000, 96, 'Old saves have no source; handled it and added a test.\nNext: release.'),
  shift('chief-of-staff', 'opus', '2026-12-08T22:00:00Z', 5, { kind: 'routine:daily-summary', work_item: null }, 'done', 90_000, 12, 'Daily summary posted. Flagged #14 as stuck.\nNext: nothing.'),
  shift('engineer-2', 'opus', '2026-12-08T09:55:00Z', 190, { kind: 'build', work_item: 12 }, 'max_turns', 1_420_000, 150, 'Migration and invite dialog done; the email preview step is half built.\nNext: finish the preview, then open the change.'),
  shift('engineer-1', 'opus', '2026-12-08T14:20:00Z', 75, { kind: 'build', work_item: 8 }, 'done', 410_000, 48, 'Subject and first line fixed, tested in a school-style inbox.\nNext: open the change.'),
  shift('release-manager', 'opus', '2026-12-09T14:40:00Z', 22, { kind: 'release', work_item: 8 }, 'done', 160_000, 25, 'Released PR #29; live site checked.\nNext: nothing.'),
  shift('engineer-1', 'opus', '2026-12-09T17:20:00Z', 6, { kind: 'look-back', work_item: 8 }, 'done', 40_000, 5, 'Look-back posted.\nNext: nothing.'),
  shift('chief-of-staff', 'opus', '2026-12-09T22:00:00Z', 6, { kind: 'routine:daily-summary', work_item: null }, 'done', 95_000, 13, 'Daily summary posted.\nNext: nothing.'),
  shift('engineer-2', 'opus', '2026-12-10T09:30:00Z', 160, { kind: 'fix', work_item: 12 }, 'done', 1_100_000, 104, 'Opened PR #31 and contested the design finding.\nNext: wait for the checks.'),
  shift('qa-tester', 'sonnet', '2026-12-10T12:05:00Z', 30, { kind: 'check:tests', work_item: 12 }, 'done', 300_000, 41, 'All 14 invite tests pass on a1.\nNext: nothing.'),
  shift('design-critic', 'opus', '2026-12-10T12:15:00Z', 9, { kind: 'check:design', work_item: 12 }, 'done', 80_000, 11, 'Blocked: invite dialog too small.\nNext: nothing.'),
  shift('engineer-2', 'opus', '2026-12-10T12:36:00Z', null, { kind: 'build', work_item: 16 }, null, 530_000, 44, null),
  shift('ceo', 'opus', '2026-12-10T13:00:00Z', 8, { kind: 'routine:decide-pitches', work_item: null }, 'done', 70_000, 9, 'Approved #13.\nNext: nothing.'),
  shift('ceo', 'opus', '2026-12-10T13:14:00Z', null, { kind: 'routine:weekly-plan', work_item: null }, null, 230_000, 18, null),
  shift('engineer-1', 'opus', '2026-12-10T13:44:00Z', null, { kind: 'build', work_item: 15 }, null, 170_000, 21, null),
  shift('code-reviewer', 'opus', '2026-12-10T13:47:00Z', null, { kind: 'check:code-review', work_item: 12 }, null, 60_000, 8, null),
];

const SHIFT_EVENTS: Record<number, EventRow[]> = {
  [SHIFTS.find(s => s.employee === 'engineer-1' && s.work?.work_item === 8 && s.work.kind === 'build')!.id]: [
    { id: 1, shift: 0, at: '2026-12-08T14:21:00Z', kind: 'tool', tool: 'Read', target: 'src/lib/email/signIn.ts', text: null },
    { id: 2, shift: 0, at: '2026-12-08T14:25:00Z', kind: 'say', tool: null, target: null, text: 'The subject is hard-coded as “Your link”. Writing a test that checks the subject first.' },
    { id: 3, shift: 0, at: '2026-12-08T14:40:00Z', kind: 'tool', tool: 'Bash', target: 'npx playwright test tests/sign-in-email.spec.ts', text: null },
    { id: 4, shift: 0, at: '2026-12-08T15:10:00Z', kind: 'tool', tool: 'Edit', target: 'src/lib/email/signIn.ts', text: null },
    { id: 5, shift: 0, at: '2026-12-08T15:30:00Z', kind: 'end', tool: null, target: null, text: 'success' },
  ],
};

export const NOTEBOOKS: Record<string, Notebook> = {
  'engineer-1': { updated_at: '2026-12-10T13:52:00Z', body: '## Working on\n- #15 essay page on phones: the column is fixed at 720 px in `EssayPage.tsx`.\n\n## Lessons\n- Run the sign-in spec with the local mail catcher, or it passes without sending.\n- **Never** touch `.env.local`.' },
  'engineer-2': { updated_at: '2026-12-10T12:35:00Z', body: '- #12: PR 31 open. Code review wants a rate limit on invites (10 a minute per counselor).\n- #16: filter in SQL, not in the page. See `schools_search` view idea in the tech plan.' },
  ceo: { updated_at: '2026-12-10T13:02:00Z', body: 'Quarter focus: counselors. Approve counselor work first; park anything that needs new data we must keep correct.' },
  'chief-of-staff': { updated_at: '2026-12-09T22:05:00Z', body: 'Watch #14 (plan waited two days). Retro Friday: check whether look-backs now name the check.' },
};

export const ROADMAP: Notebook = {
  updated_at: '2026-12-01T09:00:00Z',
  body: '## This quarter: counselors\n1. Counselors set up a class in minutes (#12).\n2. Counselors see who is behind without opening every student (#13).\n3. Students miss fewer essay deadlines (#14).\n\nNot this quarter: anything that needs data we must keep correct ourselves (scholarships, rankings).',
};

export const HANDBOOK_SAMPLE = '# The Quad Company handbook\n\nThis is sample text for the preview.\n\n## 1. Mission\n\nKeep making Quad the best place to plan college applications.\n\n| Team | Role |\n|---|---|\n| Leadership | **CEO** |\n';

const later = <T>(v: T, ms = 120): Promise<T> => new Promise(r => setTimeout(() => r(v), ms));

/**
 * The detail pages' Source on these rows. `texts` maps a URL to what GitHub would return; a URL it lacks fails,
 * as an unreachable or private repository does.
 */
export function fixtureSource(texts: Record<string, string> = {}, delayMs = 0, live: { messages: Message[] } = { messages: [] }): Source {
  const wait = <T>(v: T) => (delayMs ? later(v, delayMs) : Promise.resolve(v));
  const newest = [...SHIFTS].sort((a, b) => b.id - a.id);
  return {
    item: id => wait({
      item: ITEMS.find(w => w.id === id) ?? null,
      messages: [...MESSAGES, ...live.messages].filter(m => m.work_item === id), reviews: REVIEWS.filter(r => r.work_item === id),
      decisions: DECISIONS.filter(d => d.work_item === id), jobs: JOBS.filter(j => j.work_item === id),
      shifts: SHIFTS.filter(s => s.work?.work_item === id),
    }),
    employee: id => wait({ shifts: newest.filter(s => s.employee === id), notebook: NOTEBOOKS[id] ?? null }),
    shiftEvents: id => wait(SHIFT_EVENTS[id] ?? (id === 77 ? EVENTS.filter(e => e.shift === 77).reverse() : [])),
    summaries: () => wait({ posts: MESSAGES.filter(m => m.work_item == null).sort((a, b) => b.id - a.id), shifts: newest }),
    decisions: () => wait({ decisions: [...DECISIONS].reverse(), items: [...ITEMS].sort((a, b) => b.id - a.id) }),
    releases: () => wait({
      messages: MESSAGES.filter(m => /^(Released PR|Release of PR|Reverted )/.test(m.body))
        .map(m => ({ ...m, item: { title: ITEMS.find(w => w.id === m.work_item)?.title ?? '' } })).reverse(),
    }),
    changes: () => wait({ items: ITEMS.filter(w => w.kind === 'change' && ['hr-lead', 'chief-of-staff'].includes(w.author)) }),
    shifts: (page, employee) => wait(newest.filter(s => !employee || s.employee === employee).slice(page * 40, page * 40 + 40)),
    text: url => (url in texts ? wait(texts[url]) : later(null, delayMs).then(() => { throw new Error('GitHub answered 404'); })),
    roadmap: () => wait(ROADMAP),
  };
}
