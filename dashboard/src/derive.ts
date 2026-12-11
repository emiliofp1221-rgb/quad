import type { EventRow, Job, Review, RoleMap, Snapshot, Stage, State, WorkItem } from './types';
import { boostActive, effectiveCap, liveWindows } from './usage';
import { elapsed, pct, tokens } from './format';

const DAY = 86_400_000;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** The viewer's own calendar day (the page shows local times). */
const localDay = (d: Date | string) => { const x = new Date(d); return `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`; };

/** "review-board" → "Review board" */
export const sentence = (s: string) => {
  const t = s.replace(/[-_]/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** The engine's roleIdOf (company/harness/src/roles.ts): engineer-2 → engineer. */
export const roleOf = (employee: string) => employee.replace(/-\d+$/, '');

export function displayName(employee: string, role: string, roles: RoleMap): string {
  const base = roles.get(role)?.title ?? sentence(role);
  const n = employee === role ? undefined : /-(\d+)$/.exec(employee)?.[1];
  return n ? `${base} ${n}` : base;
}

export const nameOf = (id: string, s: Snapshot, roles: RoleMap) =>
  displayName(id, s.employees.find(e => e.id === id)?.role ?? roleOf(id), roles);

const itemLabel = (items: WorkItem[], id: number | null) => {
  if (id == null) return null;
  const w = items.find(i => i.id === id);
  return w ? `#${id} ${w.title}` : `#${id}`;
};

export interface Kpi { label: string; value: string; note: string }

export function headline(s: Snapshot, roles: RoleMap, now: Date): Kpi[] {
  const count = (states: State[]) => s.employees.filter(e => states.includes(e.state)).length;
  const stage = (st: Stage) => s.items.filter(w => w.stage === st);
  const week = liveWindows(now, s.settings, s.usage).find(w => w.type === 'seven_day');
  const top = [...s.report.by_employee].sort((a, b) => b.today - a.today)[0];
  const today = s.report.by_employee.reduce((t, e) => t + e.today, 0);
  const shipped = stage('released').filter(w => Date.parse(w.updated_at) > now.getTime() - 7 * DAY).length;
  const broken = stage('broken').length;
  const review = stage('checks');
  return [
    // 'queued' employees have a shift that is setting up its machine (about 5 minutes on GitHub): active, not waiting.
    { label: 'Working now', value: `${count(['working'])} / ${s.employees.length}`,
      note: [count(['queued']) && `${count(['queued'])} setting up`, count(['waiting']) && `${count(['waiting'])} waiting`, `${count(['off'])} off shift`]
        .filter(Boolean).join(', ') },
    { label: 'Plan used this week', value: week?.util != null ? pct(week.util) : '–',
      note: `New shifts stop at ${pct(effectiveCap(s.settings, now))}${boostActive(s.settings, now) ? ' (boosted)' : ''}` },
    { label: 'Tokens today', value: tokens(today), note: top && top.today > 0 ? `Most: ${nameOf(top.employee, s, roles)}` : 'No shifts yet today' },
    { label: 'Ideas being debated', value: String(stage('debate').length),
      note: `${plural(s.decisions.filter(d => localDay(d.created_at) === localDay(now)).length, 'decision')} today` },
    { label: 'Changes in review', value: String(review.length), note: review.length ? review.map(w => `#${w.id}`).join(', ') : 'None' },
    { label: 'Shipped this week', value: String(shipped), note: broken ? `${plural(broken, 'release')} broken` : 'None broken' },
  ];
}

export interface PersonRow {
  id: string; name: string; team: string; model: string; state: State; stateLabel: string;
  doing: string; item: string | null; shiftFor: string; tokensToday: number;
}
const STATE_RANK: Record<State, number> = { working: 0, queued: 1, waiting: 2, off: 3 };
const STATE_LABEL: Record<State, string> = { working: 'Working', waiting: 'Waiting', queued: 'Setting up', off: 'Off shift' };

/** The "Everyone, right now" table: working first, then setting up, then waiting, then off shift; by name within each. */
export function everyone(s: Snapshot, roles: RoleMap, now: Date): PersonRow[] {
  const today = new Map(s.report.by_employee.map(e => [e.employee, e.today]));
  return s.employees.map(e => {
    const r = roles.get(e.role);
    const item = itemLabel(s.items, e.work_item);
    const doing = e.state === 'off' ? '' : e.state === 'queued' ? 'Getting its computer ready' : e.status_line || (item ? 'Working on it' : 'Starting');
    return {
      id: e.id, name: displayName(e.id, e.role, roles), team: r?.team ? sentence(r.team) : '–', model: r?.model ? sentence(r.model) : '–',
      state: e.state, stateLabel: STATE_LABEL[e.state], doing, item,
      shiftFor: e.state === 'working' ? elapsed(e.shift_started, now) : '–', tokensToday: today.get(e.id) ?? 0,
    };
  }).sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.name.localeCompare(b.name));
}

const COLUMNS: { name: string; stages: Stage[] }[] = [
  { name: 'Debating', stages: ['debate'] },
  { name: 'Approved', stages: ['decided', 'plan', 'design'] },
  { name: 'Building', stages: ['build', 'broken'] },
  { name: 'In review', stages: ['checks'] },
  { name: 'Shipped', stages: ['released'] },
];
const STAGE_NOTE: Partial<Record<Stage, string>> = { decided: 'Approved', plan: 'Planning', design: 'Designing', build: 'Building', broken: 'Release failed' };
export const CARDS_PER_COLUMN = 8;
export interface Column { name: string; cards: { id: number; title: string; note: string }[]; more: number }

/** The idea board: newest first in each column; shipped work from the last 7 days; rejected and parked work left off. */
export function ideaColumns(items: WorkItem[], now: Date): Column[] {
  const weekAgo = now.getTime() - 7 * DAY;
  return COLUMNS.map(c => {
    const all = items
      .filter(w => c.stages.includes(w.stage) && (w.stage !== 'released' || Date.parse(w.updated_at) > weekAgo))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
    const note = (w: WorkItem) => [`#${w.id}`, c.stages.length > 1 ? STAGE_NOTE[w.stage] : undefined, w.kind === 'bug' ? 'Bug' : undefined]
      .filter(Boolean).join(' · ');
    return { name: c.name, cards: all.slice(0, CARDS_PER_COLUMN).map(w => ({ id: w.id, title: w.title, note: note(w) })),
      more: Math.max(0, all.length - CARDS_PER_COLUMN) };
  });
}

export type CheckState = 'passed' | 'blocked' | 'running' | 'waiting';
export const CHECK_STATE_LABEL: Record<CheckState, string> = { passed: 'Passed', blocked: 'Changes asked', running: 'Reviewing now', waiting: 'Waiting' };
export interface CheckRow { check: string; label: string; by: string; state: CheckState }
const CHECK_ORDER = ['ceo-approval', 'design', 'accessibility', 'words', 'code-review', 'security', 'tests', 'legal', 'claims'];
const CHECK_LABEL: Record<string, string> = { 'ceo-approval': 'CEO approval' };

/**
 * The checks of one change: every check with a review or a pending check job. A pending job wins (a re-check after
 * a fix); otherwise the latest review decides, as the engine's checkStatus does: a block whose findings were all
 * refuted counts as passed.
 */
export function checksFor(item: number, reviews: Review[], jobs: Job[]): CheckRow[] {
  // Like the engine's checkStatus, only reviews of the newest reviewed commit count: a fix pushed since makes older ones stale.
  const all = reviews.filter(r => r.work_item === item);
  const sha = all.sort((a, b) => b.id - a.id)[0]?.commit_sha;
  const mine = all.filter(r => r.commit_sha === sha);
  const pending = jobs.filter(j => j.work_item === item && j.kind.startsWith('check:') && (j.state === 'queued' || j.state === 'running'));
  const names = new Set([...all.map(r => r.check_name), ...pending.map(j => j.kind.slice('check:'.length))]);
  const rank = (c: string) => (CHECK_ORDER.includes(c) ? CHECK_ORDER.indexOf(c) : CHECK_ORDER.length);
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((check): CheckRow => {
    const label = CHECK_LABEL[check] ?? sentence(check);
    const jobsFor = pending.filter(j => j.kind === `check:${check}`);
    const job = jobsFor.find(j => j.state === 'running') ?? jobsFor[0];
    if (job) return { check, label, by: job.employee ?? job.role, state: job.state === 'running' ? 'running' : 'waiting' };
    const last = mine.filter(r => r.check_name === check).sort((a, b) => b.id - a.id)[0];
    if (!last) return { check, label, by: all.filter(r => r.check_name === check).sort((a, b) => b.id - a.id)[0]!.reviewer, state: 'waiting' };
    const passed = last.verdict === 'pass' || (last.findings.length > 0 && last.findings.every(f => f.ruling === 'refuted'));
    return { check, label, by: last.reviewer, state: passed ? 'passed' : 'blocked' };
  });
}

/** One timeline line. Event kinds come from company/harness/src/events.ts. */
export function eventText(e: EventRow): string {
  const what = [e.tool, e.target].filter(Boolean).join(' ');
  if (e.kind === 'tool') return what;
  if (e.kind === 'deny') return `Blocked: ${[what, e.text].filter(Boolean).join(' — ')}`;
  if (e.kind === 'end') return e.text === 'success' ? 'Finished the shift' : `Shift ended (${e.text ?? 'no reason given'})`;
  return e.text ?? what;
}

const WINDOW_LABEL: Record<string, string> = {
  five_hour: '5-hour window', seven_day: 'This week', seven_day_opus: 'This week, Opus', seven_day_sonnet: 'This week, Sonnet',
};
export const windowLabel = (type: string) => WINDOW_LABEL[type] ?? sentence(type);
