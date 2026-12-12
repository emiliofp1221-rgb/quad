/** Data shaping for the home page. Pure functions of the snapshot and the time; every one is tested. */
import type { EventRow, Job, Message, RoleMap, Shift, Snapshot, Stage, State, WorkItem } from './types';
import { boostActive, effectiveCap, liveWindows } from './usage';
import { checksFor, displayName, nameOf, sentence } from './derive';
import { decisionText, jobLabel, outcomeLabel, releaseRows, type ReleaseRow, type Tone } from './story';
import { ago, elapsed, span, utcDay } from './format';

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);

/* ---------- The status line ---------- */

export interface EngineStatus {
  state: 'running' | 'paused' | 'held';
  label: string; tone: Tone; detail: string;
  /** When the usage gate lets new shifts start again (held only). */
  heldUntil: Date | null;
  /** The dispatcher's last recorded run (settings.chores), and whether that is longer ago than it should be. */
  heartbeat: Date | null; heartbeatText: string; stale: boolean;
  billing: 'plan' | 'credits'; billingText: string; billingWarning: string | null;
  running: number; max: number;
  /** Weekly plan use and the cap, as fractions (null when unknown). */
  week: number | null; cap: number; boosted: boolean;
}

/** The dispatcher runs every 10 minutes; GitHub's scheduler often runs late. With only the hourly chores to go on, allow more. */
export const STALE_AFTER_MS = 30 * MIN, STALE_HOURLY_MS = 75 * MIN;

/** The newest time in settings.chores, preferring a per-run stamp ('dispatch') when the engine writes one. */
export function engineHeartbeat(chores: Record<string, unknown> | null | undefined): { at: Date | null; perRun: boolean } {
  const times = Object.entries(chores ?? {}).flatMap(([k, v]) => {
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    return Number.isFinite(t) ? [[k, t] as const] : [];
  });
  const run = times.find(([k]) => k === 'dispatch');
  if (run) return { at: new Date(run[1]), perRun: true };
  const top = times.reduce((m, [, t]) => Math.max(m, t), -Infinity);
  return { at: Number.isFinite(top) ? new Date(top) : null, perRun: false };
}

export function engineStatus(s: Snapshot, now: Date, when: (d: Date) => string): EngineStatus {
  const set = s.settings;
  const cap = effectiveCap(set, now);
  const windows = liveWindows(now, set, s.usage);
  const over = windows.filter(w => w.status === 'rejected' || (w.util ?? 0) >= cap);
  const heldUntil = over.length ? new Date(Math.max(...over.map(w => w.until.getTime()))) : null;
  const hb = engineHeartbeat(set.chores);
  const age = hb.at ? now.getTime() - hb.at.getTime() : Infinity;
  const stale = age > (hb.perRun ? STALE_AFTER_MS : STALE_HOURLY_MS);
  const credits = set.auth_mode === 'credits';
  const retry = credits && set.auth_retry_at && ms(set.auth_retry_at) > now.getTime() ? new Date(set.auth_retry_at) : null;
  const running = s.jobs.filter(j => j.state === 'running').length;
  let state: EngineStatus['state'] = 'running', label = 'Running', tone: Tone = 'ok', detail = 'New shifts start as jobs come up.';
  if (set.paused) {
    state = 'paused'; label = 'Paused'; tone = 'bad';
    detail = set.paused_reason ? `It paused itself: ${set.paused_reason}.` : 'You paused it. Running shifts finish; no new ones start.';
  } else if (heldUntil) {
    state = 'held'; label = 'Held by the usage cap'; tone = 'warn';
    detail = `No new shifts until ${when(heldUntil)}: plan use is at or over the ${Math.round(cap * 100)}% cap.`;
  }
  return {
    state, label, tone, detail, heldUntil,
    heartbeat: hb.at,
    heartbeatText: hb.at ? `${hb.perRun ? 'Dispatcher ran' : 'Engine last seen'} ${ago(hb.at, now)}` : 'No dispatcher run recorded yet',
    stale,
    billing: credits ? 'credits' : 'plan',
    billingText: credits ? 'Billing: API credits' : 'Billing: Claude plan',
    billingWarning: credits ? `Shifts are being paid from API credits, which cost real money${retry ? `, until ${when(retry)}, when the engine tries the plan again` : ''}.` : null,
    running, max: set.max_concurrent,
    week: windows.find(w => w.type === 'seven_day')?.util ?? null, cap, boosted: boostActive(set, now),
  };
}

/* ---------- Needs you ---------- */

export interface Need { key: string; tone: Tone; title: string; text: string; at?: string; href?: string; alertId?: number }

/** What the owner should look at, most serious first. Alerts at or below `seenAlert` were dismissed in this browser. */
export function needsYou(s: Snapshot, seenAlert: number, now: Date): Need[] {
  const out: Need[] = [];
  const set = s.settings;
  if (set.paused && set.paused_reason) out.push({ key: 'paused', tone: 'bad', title: 'The company paused itself', text: `${set.paused_reason}. Fix that, then resume it under Engine controls.` });
  if (set.releases_paused) out.push({ key: 'releases', tone: 'warn', title: 'Releases are paused', text: `${set.releases_paused_reason ? `${set.releases_paused_reason} ` : ''}Work goes on, but nothing ships until a deploy is seen working.` });
  if (set.auth_mode === 'credits') out.push({ key: 'credits', tone: 'warn', title: 'Paid from API credits', text: 'The plan could not be used, so shifts cost real money until it can.' });
  for (const w of s.items.filter(w => w.stage === 'broken').sort((a, b) => ms(b.updated_at) - ms(a.updated_at)))
    out.push({ key: `broken-${w.id}`, tone: 'bad', title: `Release failed: #${w.id}`, text: w.title, at: w.updated_at, href: `#/item/${w.id}` });
  const weekAgo = now.getTime() - 7 * DAY;
  for (const a of s.alerts.filter(a => a.id > seenAlert && ms(a.created_at) > weekAgo).sort((x, y) => y.id - x.id))
    out.push({ key: `alert-${a.id}`, tone: 'bad', title: 'Engine alert', text: a.body, at: a.created_at, href: a.work_item != null ? `#/item/${a.work_item}` : undefined, alertId: a.id });
  return out;
}

/* ---------- Since you last looked ---------- */

export interface Since {
  releases: ReleaseRow[];
  decisions: { id: number; text: string; why: string; by: string; at: string; item: number | null }[];
  items: WorkItem[];
  alerts: Message[];
  total: number;
}

export function sinceLastLook(s: Snapshot, since: Date): Since {
  const after = (at: string) => ms(at) > since.getTime();
  const title = (id: number | null) => (id == null ? undefined : s.items.find(w => w.id === id)?.title);
  const releases = releaseRows(s.posts.filter(m => after(m.created_at)).map(m => ({ ...m, item: m.item ?? { title: title(m.work_item) ?? '' } })));
  const decisions = s.decisions.filter(d => after(d.created_at)).sort((a, b) => b.id - a.id)
    .map(d => ({ id: d.id, text: decisionText(d, title(d.work_item)), why: d.why, by: d.decided_by, at: d.created_at, item: d.work_item }));
  const items = s.items.filter(w => after(w.created_at)).sort((a, b) => b.id - a.id);
  const alerts = s.alerts.filter(a => after(a.created_at));
  return { releases, decisions, items, alerts, total: releases.length + decisions.length + items.length + alerts.length };
}

/* ---------- Working now ---------- */

export interface OnShift {
  id: string; name: string; state: State; stateLabel: string; tone: Tone; doing: string; job: string | null;
  item: { id: number; title: string | null } | null; onShift: string; tokens: number | null; model: string;
}
const STATE_RANK: Record<State, number> = { working: 0, queued: 1, waiting: 2, off: 3 };
const STATE_LABEL: Record<State, string> = { working: 'Working', waiting: 'Waiting', queued: 'Setting up', off: 'Off shift' };
const STATE_TONE: Record<State, Tone> = { working: 'ok', queued: 'info', waiting: 'warn', off: 'off' };

/** The running shift of an employee, if any (the newest one with no end). */
const liveShift = (shifts: Shift[], id: string) => shifts.filter(x => x.employee === id && !x.ended_at).sort((a, b) => b.id - a.id)[0];

/** People on shift (working, setting up or waiting), working first; everyone else as names. */
export function workingNow(s: Snapshot, roles: RoleMap, now: Date): { on: OnShift[]; off: { id: string; name: string }[] } {
  const on = s.employees.filter(e => e.state !== 'off').map((e): OnShift => {
    const shift = liveShift(s.shifts, e.id);
    const job = s.jobs.find(j => j.state === 'running' && j.employee === e.id);
    const w = e.work_item != null ? s.items.find(i => i.id === e.work_item) : undefined;
    return {
      id: e.id, name: displayName(e.id, e.role, roles), state: e.state, stateLabel: STATE_LABEL[e.state], tone: STATE_TONE[e.state],
      doing: e.state === 'queued' ? 'Getting its computer ready' : e.status_line || (e.work_item != null ? 'Working on it' : 'Starting'),
      job: job ? jobLabel(job.kind) : shift?.work ? jobLabel(shift.work.kind) : null,
      item: e.work_item != null ? { id: e.work_item, title: w?.title ?? null } : null,
      onShift: e.state === 'working' ? elapsed(e.shift_started, now) : '–',
      tokens: shift ? shift.total_tokens : null,
      model: sentence(shift?.model || roles.get(e.role)?.model || '–'),
    };
  }).sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.name.localeCompare(b.name));
  const off = s.employees.filter(e => e.state === 'off').map(e => ({ id: e.id, name: displayName(e.id, e.role, roles) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { on, off };
}

/* ---------- Shift timeline ---------- */

export interface Bar {
  id: number; left: number; width: number; tone: Tone; outcome: string; live: boolean;
  job: string; item: number | null; start: string; end: string | null; duration: string; tokens: number; cost: number | null;
}
export interface TimelineRow { employee: string; name: string; bars: Bar[]; shifts: number; tokens: number }

/** One row per employee who worked in the 24 hours before `now`, a bar per shift, by name; positions are percents. */
export function shiftTimeline(shifts: Shift[], now: Date, name: (id: string) => string, hours = 24): TimelineRow[] {
  const end = now.getTime(), start = end - hours * HOUR, width = end - start;
  const rows = new Map<string, TimelineRow>();
  for (const x of [...shifts].sort((a, b) => ms(a.started_at) - ms(b.started_at) || a.id - b.id)) {
    const from = ms(x.started_at), to = x.ended_at ? ms(x.ended_at) : end;
    if (!Number.isFinite(from) || to < start || from > end) continue;
    const l = Math.max(from, start), r = Math.min(to, end);
    const o = outcomeLabel(x);
    let row = rows.get(x.employee);
    if (!row) rows.set(x.employee, row = { employee: x.employee, name: name(x.employee), bars: [], shifts: 0, tokens: 0 });
    row.bars.push({
      id: x.id, left: ((l - start) / width) * 100, width: Math.max(0.25, ((r - l) / width) * 100), tone: o.tone, outcome: o.label, live: !x.ended_at,
      job: jobLabel(x.work?.kind), item: x.work?.work_item ?? null, start: x.started_at, end: x.ended_at,
      duration: span(to - from), tokens: x.total_tokens, cost: x.cost_usd ?? null,
    });
    row.shifts++;
    row.tokens += x.total_tokens;
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Tick marks for the timeline: every `step` hours back from now, as percents with their times. */
export function timelineTicks(now: Date, hours = 24, step = 6): { left: number; at: Date }[] {
  return Array.from({ length: hours / step + 1 }, (_, i) => ({ left: (i * step / hours) * 100, at: new Date(now.getTime() - (hours - i * step) * HOUR) }));
}

/* ---------- Pipeline ---------- */

export interface PipelineStage { stage: Stage; label: string; tone: Tone; items: (WorkItem & { note: string | null })[] }
const PIPE: [Stage, string, Tone][] = [
  ['debate', 'Debate', 'info'], ['decided', 'Approved', 'info'], ['plan', 'Planning', 'info'], ['design', 'Design', 'info'],
  ['build', 'Build', 'info'], ['checks', 'Review', 'info'], ['broken', 'Release failed', 'bad'], ['released', 'Shipped, 7 days', 'ok'],
];

/** Work by stage, newest first in each; shipped work from the last 7 days only. Items in review carry their checks. */
export function pipeline(s: Snapshot, now: Date): PipelineStage[] {
  const weekAgo = now.getTime() - 7 * DAY;
  return PIPE.map(([stage, label, tone]) => ({
    stage, label, tone,
    items: s.items.filter(w => w.stage === stage && (stage !== 'released' || ms(w.updated_at) > weekAgo))
      .sort((a, b) => ms(b.updated_at) - ms(a.updated_at))
      .map(w => {
        if (stage !== 'checks') return { ...w, note: w.kind === 'bug' ? 'bug' : null };
        const c = checksFor(w.id, s.reviews, s.jobs);
        return { ...w, note: c.length ? `${c.filter(x => x.state === 'passed').length}/${c.length} checks passed` : 'no check started' };
      }),
  }));
}

/* ---------- Up next ---------- */

const BANDS: [number, string][] = [[10, 'Release'], [20, 'Check'], [30, 'Fix'], [40, 'Debate'], [50, 'Work'], [Infinity, 'Routine']];
export const priorityBand = (p: number | undefined) => (p == null ? '–' : BANDS.find(([max]) => p <= max)![1]);

export interface QueuedJob {
  id: number; kind: string; label: string; role: string; employee: string | null; item: number | null; title: string | null;
  priority: number | null; band: string; ready: boolean; wait: string;
}

/** The queue in the order the dispatcher picks it: priority, then not-before, then age. */
export function upNext(s: Snapshot, now: Date): QueuedJob[] {
  const t = (j: Job) => ms(j.not_before ?? j.created_at);
  return s.jobs.filter(j => j.state === 'queued')
    .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99) || t(a) - t(b) || a.id - b.id)
    .map(j => {
      const nb = ms(j.not_before);
      const ready = !Number.isFinite(nb) || nb <= now.getTime();
      return {
        id: j.id, kind: j.kind, label: jobLabel(j.kind), role: j.role, employee: j.employee, item: j.work_item,
        title: j.work_item != null ? s.items.find(w => w.id === j.work_item)?.title ?? null : null,
        priority: j.priority ?? null, band: priorityBand(j.priority), ready, wait: ready ? 'Ready' : ago(j.not_before!, now),
      };
    });
}

/* ---------- Cost ---------- */

export interface CostSummary {
  /** Whether money figures are known (cost_report is installed). */
  money: boolean;
  tokensToday: number; tokensWeek: number; costToday: number | null; costWeek: number | null;
  shippedWeek: number; perShipped: number | null;
  /** Cache reads as a share of cached-prompt traffic over 7 days (or of all input, when the report has input). */
  cacheShare: number | null; cacheBasis: 'input' | 'cache' | null;
  /** The last 14 UTC days, oldest first, missing days as 0. */
  series: { day: string; tokens: number; cost: number }[];
  top: { employee: string; tokens: number; cost: number | null; shifts: number }[];
}

export function costSummary(s: Snapshot, now: Date): CostSummary {
  const today = utcDay(now);
  const days = Array.from({ length: 14 }, (_, i) => utcDay(new Date(now.getTime() - (13 - i) * DAY)));
  const week = new Set(days.slice(-7));
  const c = s.cost;
  const byDay = new Map<string, { tokens: number; cost: number }>();
  if (c) for (const d of c.days) byDay.set(d.day, { tokens: d.tokens, cost: d.cost });
  else for (const d of s.report.by_day) byDay.set(d.day.slice(0, 10), { tokens: d.tokens, cost: 0 });
  const series = days.map(day => ({ day, ...(byDay.get(day) ?? { tokens: 0, cost: 0 }) }));
  const sum = (f: (x: { day: string; tokens: number; cost: number }) => number, only: Set<string>) => series.filter(x => only.has(x.day)).reduce((n, x) => n + f(x), 0);
  const shippedWeek = s.items.filter(w => w.stage === 'released' && ms(w.updated_at) > now.getTime() - 7 * DAY).length;
  const costWeek = c ? sum(x => x.cost, week) : null;
  let cacheShare: number | null = null, cacheBasis: CostSummary['cacheBasis'] = null;
  if (c) {
    const wk = c.days.filter(d => week.has(d.day));
    const read = wk.reduce((n, d) => n + d.cacheRead, 0), write = wk.reduce((n, d) => n + d.cacheWrite, 0);
    const input = wk.some(d => d.input != null) ? wk.reduce((n, d) => n + (d.input ?? 0), 0) : null;
    const base = read + write + (input ?? 0);
    if (base > 0) { cacheShare = read / base; cacheBasis = input != null ? 'input' : 'cache'; }
  }
  return {
    money: !!c,
    tokensToday: series.find(x => x.day === today)?.tokens ?? 0, tokensWeek: sum(x => x.tokens, week),
    costToday: c ? series.find(x => x.day === today)?.cost ?? 0 : null, costWeek,
    shippedWeek, perShipped: costWeek != null && shippedWeek > 0 ? costWeek / shippedWeek : null,
    cacheShare, cacheBasis, series,
    top: (c ? c.employees.map(e => ({ ...e, cost: e.cost as number | null }))
      : s.report.by_employee.map(e => ({ employee: e.employee, tokens: e.week, cost: null, shifts: e.shifts }))).slice(0, 6),
  };
}

/* ---------- Live log ---------- */

/** Who appears in the log, by name, for its filter. */
export function logPeople(events: EventRow[], s: Snapshot, roles: RoleMap): { id: string; name: string }[] {
  const ids = new Set([...s.employees.map(e => e.id), ...events.flatMap(e => (e.employee ? [e.employee] : []))]);
  return [...ids].map(id => ({ id, name: nameOf(id, s, roles) })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The employee an event belongs to: its own column, or the shift's employee from the snapshot. */
export const eventWho = (e: EventRow, shifts: Shift[]) => e.employee ?? shifts.find(x => x.id === e.shift)?.employee ?? null;

