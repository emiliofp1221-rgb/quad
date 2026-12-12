import { useState } from 'react';
import type { EventRow, RoleInfo, RoleMap, Shift, Snapshot } from './types';
import type { Actions } from './actions';
import { useRefresh, type Bus, type Change } from './data';
import { SHIFTS_PAGE, useLoad, type Source } from './details';
import { everyone, roleOf, sentence } from './derive';
import { tokens, usd } from './format';
import { Markdown } from './markdown';
import { href } from './route';
import { parseRoleFront, splitFront } from './roleFront';
import { cadence, checkLabel, duration, jobLabel, links, outcomeLabel } from './story';
import { Timeline } from './Timeline';
import { RunRoutine } from './Controls';
import { Chip, Crumbs, Empty, ItemLink, LoadError, Loading, Panel, Time } from './ui';

interface Props {
  id: string; source: Source; bus?: Bus; snap: Snapshot; roles: RoleMap; now: Date; timeZone?: string;
  /** The live activity feed (useTimeline in the app). */
  events: EventRow[];
  name(id: string): string;
  actions?: Actions;
}

/** A change to this employee's own rows: a shift starting or ending (not a heartbeat), or their notebook. */
export const employeeChange = (id: string) => (c: Change) =>
  (c.table === 'shifts' && c.row.employee === id && (c.kind === 'INSERT' || c.row.ended_at != null)) || (c.table === 'notebooks' && c.row.employee === id);

const NEEDS: Record<string, string> = { browser: 'A web browser', 'local-db': 'A local test database' };
const BILLING: Record<string, string> = { subscription: 'Your Claude plan', credits: 'API credits (these cost money)' };

/** #/employee/:id — who they are, what they are doing, and what they have done. */
export function EmployeePage({ id, source, bus, snap, roles, now, timeZone, events, name, actions }: Props) {
  const role = snap.employees.find(e => e.id === id)?.role ?? roleOf(id);
  const known = snap.employees.some(e => e.id === id) || roles.has(id) || roles.has(role);
  const refresh = useRefresh(bus, employeeChange(id));
  const rec = useLoad(`employee:${id}`, () => source.employee(id), refresh);
  const file = useLoad(`role:${role}`, () => source.text(links.roleRaw(role)));
  const person = everyone(snap, roles, now).find(p => p.id === id);
  const fetchedFacts = file.data ? parseRoleFront(file.data) : null;
  const facts: RoleInfo | undefined = fetchedFacts ?? roles.get(role);
  const title = name(id);

  if (!known) return (
    <>
      <Crumbs trail={[['Home', href.overview()], ['Company', href.company()], [id]]} />
      <Empty>{`Nobody called “${id}” works here. The company page lists everyone.`}</Empty>
    </>
  );
  const last = rec.data?.shifts.find(s => s.ended_at);
  const workItem = snap.employees.find(e => e.id === id)?.work_item;
  const recent = rec.data?.shifts ?? [];
  const spent = { tokens: recent.reduce((n, s) => n + s.total_tokens, 0), cost: recent.reduce((n, s) => n + (s.cost_usd ?? 0), 0) };
  return (
    <>
      <Crumbs trail={[['Home', href.overview()], ['Company', href.company()], [title]]} />
      <div className="page-head">
        <h1>{title}</h1>
        <div className="chips">
          {person && <Chip tone={person.state === 'working' ? 'ok' : person.state === 'queued' ? 'info' : person.state === 'waiting' ? 'warn' : 'off'}>{person.stateLabel}</Chip>}
          {facts && <span className="sub">{`${sentence(facts.team || 'no team')} team · ${sentence(facts.model || 'unknown')} model`}</span>}
        </div>
      </div>
      {rec.error && <LoadError error={rec.error} stale={!!rec.data} />}

      <div className="detail emp">
        <div className="story">
          <Panel id="now" title="Right now" meta={person ? <span className="num">{`${tokens(person.tokensToday)} tokens today`}</span> : undefined}>
            {!person ? <Empty>Not on the roster yet. The engine adds each employee the next time it runs.</Empty>
              : person.state === 'off' ? (
                <p>{`Off shift.${last?.ended_at ? ' Last shift ended ' : ''}`}{last?.ended_at && <Time at={last.ended_at} timeZone={timeZone} />}</p>
              ) : (
                <dl className="kv">
                  <dt>Doing</dt><dd>{person.doing || '–'}</dd>
                  <dt>Working on</dt><dd>{workItem != null ? <ItemLink id={workItem} title={snap.items.find(w => w.id === workItem)?.title} />
                    : 'Routine work, no single item'}</dd>
                  <dt>Shift so far</dt><dd className="num">{person.shiftFor}</dd>
                </dl>
              )}
          </Panel>

          <Panel id="shifts" title="Past shifts" meta={rec.data ? <span className="num">{`last ${recent.length}: ${tokens(spent.tokens)} · ${usd(spent.cost)}`}</span> : undefined}>
            {!rec.data ? (!rec.error && <Loading what="shifts" />) : (
              <Shifts first={rec.data.shifts} employee={id} source={source} now={now} timeZone={timeZone} name={name} showWho={false} />
            )}
          </Panel>

          <Timeline name={title} events={events} timeZone={timeZone} />

          <Panel id="jd" title="Job description">
            {file.data ? <Markdown text={splitFront(file.data).body} top={4} className="jd" />
              : file.error ? (
                <p className="empty">
                  {`The job description could not be fetched from GitHub (${file.error}). `}
                  <a href={links.roleFile(role)} target="_blank" rel="noopener noreferrer">Read it on GitHub</a>.
                </p>
              ) : <Loading what="the job description" />}
          </Panel>
        </div>

        <aside className="side">
          <Panel id="role" title="What defines this role">
            {facts ? <RoleFacts facts={facts} role={role} actions={actions} /> : <Empty>No role file describes this employee.</Empty>}
          </Panel>

          <Panel id="notebook" title="Their notebook">
            {!rec.data ? (!rec.error && <Loading what="the notebook" />)
              : rec.data.notebook?.body.trim() ? (
                <>
                  <p className="sub">Updated <Time at={rec.data.notebook.updated_at} timeZone={timeZone} />. Their own notes for their next shift.</p>
                  <Markdown text={rec.data.notebook.body} top={4} />
                </>
              ) : <Empty>No notes yet. Each employee keeps short notes here for its next shift.</Empty>}
          </Panel>
        </aside>
      </div>
    </>
  );
}

export function RoleFacts({ facts: f, role, actions }: { facts: RoleInfo; role?: string; actions?: Actions }) {
  return (
    <dl className="kv">
      <dt>Title</dt><dd>{f.title}</dd>
      <dt>Team</dt><dd>{sentence(f.team || '–')}</dd>
      <dt>Model</dt><dd>{sentence(f.model || '–')}</dd>
      {(f.headcount ?? 1) > 1 && <><dt>How many</dt><dd>{`${f.headcount} people in this role`}</dd></>}
      {f.max_turns != null && <><dt>Steps per shift</dt><dd>{`Up to ${f.max_turns}`}</dd></>}
      {f.budget != null && <><dt>Tokens per shift</dt><dd>{`Up to ${tokens(f.budget)}`}</dd></>}
      <dt>Routines</dt>
      <dd>{f.routines?.length ? (
        <ul className="routines">{f.routines.map(r => (
          <li key={r.name}>
            <span>{jobLabel(`routine:${r.name}`)}<span className="sub">{cadence(r.every)}</span></span>
            {actions && role && <RunRoutine role={role} name={r.name} label={jobLabel(`routine:${r.name}`)} actions={actions} />}
          </li>
        ))}</ul>
      ) : 'None. Works only when given a job.'}</dd>
      {!!f.owns_checks?.length && <><dt>Checks they do</dt><dd>{f.owns_checks.map(checkLabel).join(', ')}</dd></>}
      {!!f.needs?.length && <><dt>Also needs</dt><dd>{f.needs.map(n => NEEDS[n] ?? n).join(', ')}</dd></>}
      {f.billing && <><dt>Paid from</dt><dd>{BILLING[f.billing] ?? f.billing}</dd></>}
    </dl>
  );
}

interface ShiftsProps {
  first: Shift[]; source: Source; now: Date; timeZone?: string; name(id: string): string;
  /** Narrows "show older" to one employee. */
  employee?: string; showWho: boolean;
}

/** A list of shifts, newest first, each opening its own step-by-step timeline. */
export function Shifts({ first, source, now, timeZone, name, employee, showWho }: ShiftsProps) {
  const [older, setOlder] = useState<Shift[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState<'idle' | 'busy' | 'end' | string>(first.length < SHIFTS_PAGE ? 'end' : 'idle');
  const all = [...first, ...older.filter(o => !first.some(f => f.id === o.id))];
  if (!all.length) return <Empty>No shifts yet. Each time this employee works, the shift shows here with what it did.</Empty>;
  const loadMore = async () => {
    setMore('busy');
    try {
      const next = await source.shifts(page, employee);
      setOlder(o => [...o, ...next]);
      setPage(p => p + 1);
      setMore(next.length < SHIFTS_PAGE ? 'end' : 'idle');
    } catch (e) {
      setMore(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <ul className="shifts">
        {all.map(s => <ShiftRow key={s.id} s={s} source={source} now={now} timeZone={timeZone} name={name} showWho={showWho} />)}
      </ul>
      {more !== 'end' && (
        <button type="button" className="btn" disabled={more === 'busy'} onClick={() => void loadMore()}>
          {more === 'busy' ? 'Loading…' : 'Show older shifts'}
        </button>
      )}
      {more !== 'end' && more !== 'idle' && more !== 'busy' && <p className="result" data-tone="bad" role="alert">{`Older shifts did not load: ${more}`}</p>}
    </>
  );
}

function ShiftRow({ s, source, now, timeZone, name, showWho }: { s: Shift; source: Source; now: Date; timeZone?: string; name(id: string): string; showWho: boolean }) {
  const [open, setOpen] = useState(false);
  const o = outcomeLabel(s);
  const item = s.work?.work_item;
  return (
    <li className="shift">
      <div className="shift-top">
        <span className="shift-when"><Time at={s.started_at} timeZone={timeZone} /></span>
        <Chip tone={o.tone}>{o.label}</Chip>
      </div>
      <p className="shift-what">
        {showWho && <><a href={href.employee(s.employee)}>{name(s.employee)}</a>{': '}</>}
        {jobLabel(s.work?.kind)}
        {item != null && <>{' · '}<ItemLink id={item} /></>}
      </p>
      <p className="shift-nums num">
        <span>{duration(s.started_at, s.ended_at, now)}</span>
        <span>{`${tokens(s.total_tokens)} tokens`}</span>
        <span>{`${s.turns} steps`}</span>
        {s.cost_usd ? <span>{usd(s.cost_usd)}</span> : null}
        <span className="mono">{s.model}</span>
      </p>
      {s.summary && <p className="shift-summary">{s.summary}</p>}
      <button type="button" className="btn link" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        {open ? 'Hide the step-by-step' : 'Show the step-by-step'}
      </button>
      {open && <ShiftEvents shift={s.id} source={source} timeZone={timeZone} />}
    </li>
  );
}

function ShiftEvents({ shift, source, timeZone }: { shift: number; source: Source; timeZone?: string }) {
  const r = useLoad(`events:${shift}`, () => source.shiftEvents(shift));
  if (r.error) return <p className="result" data-tone="bad" role="alert">{`The steps did not load: ${r.error}`}</p>;
  if (!r.data) return <Loading what="the steps" />;
  if (!r.data.length) return <Empty>No steps were kept for this shift. Steps older than 30 days are folded into daily totals.</Empty>;
  return <Timeline events={r.data} timeZone={timeZone} compact />;
}
