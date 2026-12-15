/** Data shaping for the detail pages: work item stories, shifts, history and plain-language labels. Pure functions. */
import type { Decision, ItemDetail, ItemRecord, Job, Message, Review, Shift, Stage, WorkItem } from './types';
import { checksFor, sentence, type CheckRow } from './derive';

export const REPO = 'https://github.com/emiliofp1221-rgb/quad';
const RAW = 'https://raw.githubusercontent.com/emiliofp1221-rgb/quad/main';
export const links = {
  pr: (n: number) => `${REPO}/pull/${n}`,
  commit: (sha: string) => `${REPO}/commit/${sha}`,
  branch: (b: string) => `${REPO}/tree/${b.split('/').map(encodeURIComponent).join('/')}`,
  roleFile: (id: string) => `${REPO}/blob/main/company/roles/${encodeURIComponent(id)}.md`,
  roleRaw: (id: string) => `${RAW}/company/roles/${encodeURIComponent(id)}.md`,
  handbook: `${REPO}/blob/main/company/HANDBOOK.md`,
  handbookRaw: `${RAW}/company/HANDBOOK.md`,
  handbookHistory: `${REPO}/commits/main/company/HANDBOOK.md`,
  rolesHistory: `${REPO}/commits/main/company/roles`,
};
export const short = (sha: string) => sha.slice(0, 7);

/* ---------- Plain-language labels ---------- */

export type Tone = 'ok' | 'warn' | 'bad' | 'off' | 'info';

export const STAGE_LABEL: Record<Stage, string> = {
  debate: 'Being debated', decided: 'Approved', plan: 'Being planned', design: 'Being designed', build: 'Being built',
  checks: 'In review', released: 'Live', rejected: 'Rejected', parked: 'Parked', broken: 'Release failed',
};
export const stageTone = (s: Stage): Tone =>
  s === 'released' ? 'ok' : s === 'broken' ? 'bad' : s === 'rejected' || s === 'parked' ? 'off' : 'info';
export const KIND_LABEL: Record<WorkItem['kind'], string> = { idea: 'Idea', bug: 'Bug fix', change: 'Change' };
export const SIZE_LABEL = { small: 'Small (under a day)', medium: 'Medium (a few days)', large: 'Large (to be split up)' } as const;

const OUTCOMES: Record<string, [string, Tone]> = {
  done: ['Finished', 'ok'], max_turns: ['Ran out of steps', 'warn'], budget: ['Used its token budget', 'warn'],
  stalled: ['Stalled', 'bad'], timeout: ['Ran out of time', 'bad'], error: ['Error', 'bad'], rate_limited: ['Hit the usage limit', 'warn'],
  auth: ['Sign-in problem', 'bad'], gated: ['Held back by the cap', 'warn'], no_role: ['No job description', 'bad'], infra: ['Machine problem', 'bad'],
};
/** A shift's outcome in plain words; a shift with no end is still running. */
export function outcomeLabel(s: Pick<Shift, 'outcome' | 'ended_at'>): { label: string; tone: Tone } {
  if (!s.ended_at && !s.outcome) return { label: 'Working now', tone: 'info' };
  const o = OUTCOMES[s.outcome ?? ''];
  return o ? { label: o[0], tone: o[1] } : { label: sentence(s.outcome ?? 'Ended'), tone: 'off' };
}

const JOBS: Record<string, string> = {
  debate: 'Joining a debate', rebuttal: 'Answering the debate', plan: 'Writing the plan', 'tech-plan': 'Planning how to build it',
  design: 'Designing', redesign: 'Revising the design', build: 'Building', fix: 'Fixing what reviewers found', release: 'Putting it live',
  revert: 'Undoing a failed release', 'look-back': 'Looking back', triage: 'Sorting a bug', arbitrate: 'Settling a disagreement',
  contest: 'Testing a disputed finding', 'hand-off': 'Picking up a hand-off', unstick: 'Unsticking stalled work',
};
const ROUTINES: Record<string, string> = { 'daily-summary': 'Daily summary', 'weekly-retro': 'Weekly retro', 'decide-pitches': 'Deciding pitches' };
const CHECKS: Record<string, string> = { 'ceo-approval': 'CEO approval', 'code-review': 'Code review' };
export const checkLabel = (c: string) => CHECKS[c] ?? sentence(c);
/** "check:security" → "Checking: Security"; "routine:daily-summary" → "Daily summary". */
export function jobLabel(kind: string | undefined): string {
  if (!kind) return 'Work';
  if (kind.startsWith('check:')) return `Checking: ${checkLabel(kind.slice(6))}`;
  if (kind.startsWith('routine:')) return ROUTINES[kind.slice(8)] ?? sentence(kind.slice(8));
  return JOBS[kind] ?? sentence(kind);
}

const DAYS: Record<string, string> = { mon: 'Mondays', tue: 'Tuesdays', wed: 'Wednesdays', thu: 'Thursdays', fri: 'Fridays', sat: 'Saturdays', sun: 'Sundays' };
const nth = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
/** A routine's cadence (the engine's, in UTC): "weekly fri 20:00" → "Fridays at 20:00 UTC". */
export function cadence(every: string): string {
  const m = /^(daily|weekly (\w{3})|monthly (\d+)) (\d{2}:\d{2})$/.exec(every.trim());
  if (!m) return every;
  const when = m[2] ? DAYS[m[2]] ?? m[2] : m[3] ? `The ${nth(Number(m[3]))} of each month` : 'Every day';
  return `${when} at ${m[4]} UTC`;
}

/** How long, from two ISO times: "45 min", "2 h 5 min". */
export function duration(from: string, to: string | null, now: Date): string {
  const mins = Math.max(0, Math.round(((to ? Date.parse(to) : now.getTime()) - Date.parse(from)) / 60_000));
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`;
}

/* ---------- Decisions ---------- */

const VERDICT = /^(approve|reject|park) #(\d+)$/i;
const RULING = /^(upheld|narrowed|refuted) finding (\d+) of review #(\d+)$/i;
const VERDICT_WORD = { approve: 'Approved', reject: 'Rejected', park: 'Parked' } as const;
const RULING_WORD = { upheld: "Kept a reviewer's finding", narrowed: "Narrowed a reviewer's finding", refuted: "Overruled a reviewer's finding" } as const;

export const isVerdict = (d: Decision) => VERDICT.test(d.what.trim());
export function verdictOf(d: Decision): 'Approved' | 'Rejected' | 'Parked' | null {
  const m = VERDICT.exec(d.what.trim());
  return m ? VERDICT_WORD[m[1].toLowerCase() as keyof typeof VERDICT_WORD] : null;
}
export const verdictTone = (v: string | null): Tone => (v === 'Approved' ? 'ok' : v === 'Rejected' ? 'bad' : v === 'Parked' ? 'off' : 'info');

/** What a decision says, in words: the engine writes "approve #13" and "refuted finding 2 of review #5". */
export function decisionText(d: Decision, title?: string): string {
  const what = d.what.trim();
  const v = VERDICT.exec(what);
  if (v) return `${VERDICT_WORD[v[1].toLowerCase() as keyof typeof VERDICT_WORD]}${title ? `: ${title}` : ''}`;
  const r = RULING.exec(what);
  if (r) return `${RULING_WORD[r[1].toLowerCase() as keyof typeof RULING_WORD]} (review #${r[3]}, finding ${r[2]})`;
  return what;
}

/* ---------- One work item's story ---------- */

export const STEPS = ['pitch', 'debate', 'decision', 'plan', 'design', 'build', 'checks', 'release', 'lookback'] as const;
export type Step = (typeof STEPS)[number];
export const STEP_LABEL: Record<Step, string> = {
  pitch: 'Pitch', debate: 'Debate', decision: 'Decision', plan: 'Plan', design: 'Design', build: 'Build', checks: 'Checks',
  release: 'Release', lookback: 'Look back',
};
export type StepState = 'done' | 'now' | 'skipped' | 'todo' | 'stopped';
/** The step each stage is at. Rejected and parked work stops at the decision. */
const AT: Record<Stage, Step> = {
  debate: 'debate', decided: 'plan', plan: 'plan', design: 'design', build: 'build', checks: 'checks',
  released: 'lookback', broken: 'release', rejected: 'decision', parked: 'decision',
};

export interface Pitch { fields: [string, string][] | null; body: string }
const PITCH_LABELS = ['Problem', 'Who it helps', 'Evidence', 'Rough size'];
/** fileIdea writes "**Problem:** …\n\n**Who it helps:** …\n\n**Evidence:** …\n\n**Rough size:** …". */
export function parsePitch(body: string): Pitch {
  const marks = [...body.matchAll(/\*\*(Problem|Who it helps|Evidence|Rough size):\*\*\s*/g)];
  if (!marks.length || marks[0].index! > 0 && body.slice(0, marks[0].index).trim()) return { fields: null, body };
  const fields = marks.map((m, i): [string, string] =>
    [m[1], body.slice(m.index! + m[0].length, i + 1 < marks.length ? marks[i + 1].index : undefined).trim()]);
  fields.sort((a, b) => PITCH_LABELS.indexOf(a[0]) - PITCH_LABELS.indexOf(b[0]));
  return { fields, body };
}

const RELEASE_MSG = /^(Released PR|Release of PR|Reverted [0-9a-f]{7}|CI (on|failed on) PR|The migration sandbox)/;
const DECISION_MSG = /^Decision: (approve|reject|park)\b/;
const RULING_MSG = /^Ruling on review #/;

export interface Story {
  item: ItemDetail;
  steps: { key: Step; label: string; state: StepState }[];
  pitch: Pitch;
  debate: Message[];
  verdicts: Decision[];
  /** Rulings on reviewers' findings (decisions that are not a pitch's verdict), oldest first. */
  rulings: Decision[];
  /** Every job on the item (queued ones can be moved up). */
  jobs: Job[];
  designRounds: Review[];
  reviews: Review[];
  commits: string[];
  checks: CheckRow[];
  notes: Message[];
  release: Message[];
  lookback: Message[];
  released: boolean;
}

/** A work item's whole record, sorted into the steps of the handbook's pipeline (section 4), oldest first in each. */
export function itemStory(rec: ItemRecord): Story | null {
  const w = rec.item;
  if (!w) return null;
  const byId = <T extends { id: number }>(a: T[]) => [...a].sort((x, y) => x.id - y.id);
  const messages = byId(rec.messages);
  const verdicts = byId(rec.decisions).filter(isVerdict);
  // With no verdict, everything is debate while the item is debated, and work notes otherwise (a change opened directly).
  const decidedAt = verdicts[0] ? Date.parse(verdicts[0].created_at) : w.stage === 'debate' ? Infinity : -Infinity;
  const releases = messages.filter(m => m.body.startsWith('Released PR'));
  const releasedAt = releases.length ? Date.parse(releases[releases.length - 1].created_at) : Infinity;

  const debate: Message[] = [], notes: Message[] = [], release: Message[] = [], lookback: Message[] = [];
  for (const m of messages) {
    const at = Date.parse(m.created_at);
    if (DECISION_MSG.test(m.body) || RULING_MSG.test(m.body)) continue; // shown with the decision and the findings
    if (RELEASE_MSG.test(m.body)) release.push(m);
    else if (at > releasedAt) lookback.push(m);
    else if (at < decidedAt) debate.push(m);
    else notes.push(m);
  }
  const reviews = byId(rec.reviews);
  const designRounds = reviews.filter(r => r.commit_sha === 'design');
  const code = reviews.filter(r => r.commit_sha !== 'design');
  const commits = [...new Set(code.map(r => r.commit_sha))];
  const released = w.stage === 'released';

  const has: Record<Step, boolean> = {
    pitch: true, debate: debate.length > 0, decision: verdicts.length > 0, plan: !!(w.plan || w.tech_plan),
    design: !!w.design || designRounds.length > 0, build: !!w.pr || !!w.branch || notes.length > 0, checks: code.length > 0,
    release: release.length > 0, lookback: lookback.length > 0,
  };
  const at = STEPS.indexOf(AT[w.stage]);
  const stopped = w.stage === 'rejected' || w.stage === 'parked';
  const steps = STEPS.map((key, i) => {
    let state: StepState;
    if (i < at) state = has[key] || key === 'build' || key === 'checks' || key === 'release' ? 'done' : 'skipped';
    else if (i === at) state = stopped ? 'done' : released && has.lookback ? 'done' : 'now';
    else state = stopped ? 'stopped' : 'todo';
    if (key === 'pitch') state = 'done';
    return { key, label: STEP_LABEL[key], state };
  });
  return {
    item: w, steps, pitch: parsePitch(w.body), debate, verdicts, rulings: byId(rec.decisions).filter(d => !isVerdict(d)), jobs: rec.jobs, designRounds, reviews: code, commits,
    checks: w.stage === 'checks' ? checksFor(w.id, code, rec.jobs) : [], notes, release, lookback, released,
  };
}

/** A review's verdict in words, counting a block whose findings were all overruled as passed (like the engine). */
export function reviewOutcome(r: Review): { label: string; tone: Tone } {
  if (r.verdict === 'pass') return { label: 'Passed', tone: 'ok' };
  if (r.findings.length && r.findings.every(f => f.ruling === 'refuted')) return { label: 'Passed after appeal', tone: 'ok' };
  return { label: 'Changes asked', tone: 'bad' };
}
export const RULING_LABEL = { upheld: 'Finding kept', narrowed: 'Finding narrowed', refuted: 'Finding overruled' } as const;

/* ---------- History ---------- */

/** Company-wide posts, each labelled with the routine its author's shift was running ("Daily summary", "Weekly retro"). */
export function labelPosts(posts: Message[], shifts: Shift[]): (Message & { label: string })[] {
  return posts.map(p => {
    const at = Date.parse(p.created_at);
    const s = shifts.find(s => s.employee === p.author && Date.parse(s.started_at) <= at && (!s.ended_at || at <= Date.parse(s.ended_at) + 60_000));
    // The engine's own posts have no shift behind them: the weekly digest for the owner, and alerts.
    const own = (p.kind as string) === 'digest' ? 'Weekly digest' : p.kind === 'alert' ? 'Alert' : null;
    return { ...p, label: own ?? (s?.work?.kind ? jobLabel(s.work.kind) : 'Note') };
  });
}

export interface ReleaseRow { id: number; item: number | null; title: string; at: string; what: 'Released' | 'Reverted' | 'Failed' | 'Held'; tone: Tone; text: string; by: string }
/** Release and revert messages, newest first. */
export function releaseRows(messages: Message[]): ReleaseRow[] {
  return messages.filter(m => RELEASE_MSG.test(m.body)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id).map(m => {
    const b = m.body;
    const [what, tone]: [ReleaseRow['what'], Tone] = b.startsWith('Released PR') ? ['Released', 'ok']
      : /^Reverted|was reverted/.test(b) ? ['Reverted', 'bad'] : /failed/.test(b) ? ['Failed', 'bad'] : ['Held', 'warn'];
    return { id: m.id, item: m.work_item, title: m.item?.title ?? '', at: m.created_at, what, tone, text: b, by: m.author };
  });
}

/** The latest verdict per work item, for the idea archive. */
export function verdictsByItem(decisions: Decision[]): Map<number, Decision> {
  const out = new Map<number, Decision>();
  for (const d of [...decisions].sort((a, b) => a.id - b.id)) if (d.work_item != null && isVerdict(d)) out.set(d.work_item, d);
  return out;
}

/** Free-text filter: every word must appear somewhere in the row's text. */
export function matches(query: string, ...text: (string | null | undefined)[]): boolean {
  const hay = text.filter(Boolean).join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}
