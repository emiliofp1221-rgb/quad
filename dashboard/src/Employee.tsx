import { useState } from 'react';
import type { EventRow, RoleInfo, RoleMap, Shift, Snapshot } from './types';
import { SHIFTS_PAGE, useLoad, type Source } from './details';
import { everyone, roleOf, sentence } from './derive';
import { tokens } from './format';
import { Markdown } from './markdown';
import { href } from './route';
import { parseRoleFront, splitFront } from './roleFront';
import { cadence, checkLabel, duration, jobLabel, links, outcomeLabel } from './story';
import { Timeline } from './Timeline';
import { Chip, Crumbs, Empty, ItemLink, LoadError, Loading, Time } from './ui';

interface Props {
  id: string; source: Source; refresh?: unknown; snap: Snapshot; roles: RoleMap; now: Date; timeZone?: string;
  /** The live activity feed (useTimeline in the app). */
  events: EventRow[];
  name(id: string): string;
}

const NEEDS: Record<string, string> = { browser: 'A web browser', 'local-db': 'A local test database' };
const BILLING: Record<string, string> = { subscription: 'Your Claude plan', credits: 'API credits (these cost money)' };

/** #/employee/:id — who they are, what they are doing, and what they have done. */
export function EmployeePage({ id, source, refresh, snap, roles, now, timeZone, events, name }: Props) {
  const role = roleOf(id);
  const known = snap.employees.some(e => e.id === id) || roles.has(id) || roles.has(role);
  const rec = useLoad(`employee:${id}`, () => source.employee(id), refresh);
  const file = useLoad(`role:${role}`, () => source.text(links.roleRaw(role)));
  const person = everyone(snap, roles, now).find(p => p.id === id);
  const fetchedFacts = file.data ? parseRoleFront(file.data) : null;
  const facts: RoleInfo | undefined = fetchedFacts ?? roles.get(role);
  const title = name(id);

  if (!known) return (
    <>
      <Crumbs trail={[['Overview', href.overview()], ['The company', href.company()], [id]]} />
      <Empty>{`Nobody called “${id}” works here. The company page lists everyone.`}</Empty>
    </>
  );
  const last = rec.data?.shifts.find(s => s.ended_at);
  const workItem = snap.employees.find(e => e.id === id)?.work_item;
  return (
    <>
      <Crumbs trail={[['Overview', href.overview()], ['The company', href.company()], [title]]} />
      <div className="page-head">
        <h2>{title}</h2>
        <div className="chips">
          {person && <span className={`chip ${person.state}`}>{person.stateLabel}</span>}
          {facts && <span className="sub">{`${sentence(facts.team || 'no team')} team · ${sentence(facts.model || 'unknown')} model`}</span>}
        </div>
      </div>
      {rec.error && <LoadError error={rec.error} stale={!!rec.data} />}

      <div className="detail emp">
        <div className="story">
          <section className="card now" aria-labelledby="now">
            <h3 id="now">Right now</h3>
            {!person ? <Empty>Not on the roster yet. The engine adds each employee the next time it runs.</Empty>
              : person.state === 'off' ? (
                <p>{`Off shift.${last?.ended_at ? ' Last shift ended ' : ''}`}{last?.ended_at && <Time at={last.ended_at} timeZone={timeZone} />}</p>
              ) : (
                <dl className="facts-list">
                  <dt>Doing</dt><dd>{person.doing || '–'}</dd>
                  <dt>Working on</dt><dd>{workItem != null ? <ItemLink id={workItem} title={snap.items.find(w => w.id === workItem)?.title} />
                    : 'Routine work, no single item'}</dd>
                  <dt>Shift so far</dt><dd className="num">{person.shiftFor}</dd>
                </dl>
              )}
            {person && <p className="sub">{`${tokens(person.tokensToday)} tokens today`}</p>}
          </section>

          <section className="o-shifts" aria-labelledby="shifts">
            <h3 id="shifts">Past shifts</h3>
            {!rec.data ? (!rec.error && <Loading what="shifts" />) : (
              <Shifts first={rec.data.shifts} employee={id} source={source} now={now} timeZone={timeZone} name={name} showWho={false} />
            )}
          </section>

          <Timeline name={title} events={events} timeZone={timeZone} />

          <section className="card o-jd" aria-labelledby="jd">
            <h3 id="jd">Job description</h3>
            {file.data ? <Markdown text={splitFront(file.data).body} top={4} className="jd" />
              : file.error ? (
                <p className="empty">
                  {`The job description could not be fetched from GitHub (${file.error}). `}
                  <a href={links.roleFile(role)} target="_blank" rel="noopener noreferrer">Read it on GitHub</a>.
                </p>
              ) : <Loading what="the job description" />}
          </section>
        </div>

        <aside className="side">
          <section className="card o-role" aria-labelledby="role">
            <h3 id="role">What defines this role</h3>
            {facts ? <RoleFacts facts={facts} /> : <Empty>No role file describes this employee.</Empty>}
          </section>

          <section className="card o-notes" aria-labelledby="notebook">
            <h3 id="notebook">Their notebook</h3>
            {!rec.data ? (!rec.error && <Loading what="the notebook" />)
              : rec.data.notebook?.body.trim() ? (
                <>
                  <p className="sub">Updated <Time at={rec.data.notebook.updated_at} timeZone={timeZone} />. Their own notes for their next shift.</p>
                  <Markdown text={rec.data.notebook.body} top={4} />
                </>
              ) : <Empty>No notes yet. Each employee keeps short notes here for its next shift.</Empty>}
          </section>

        </aside>
      </div>
    </>
  );
}

export function RoleFacts({ facts: f }: { facts: RoleInfo }) {
  return (
    <dl className="facts-list">
      <dt>Title</dt><dd>{f.title}</dd>
      <dt>Team</dt><dd>{sentence(f.team || '–')}</dd>
      <dt>Model</dt><dd>{sentence(f.model || '–')}</dd>
      {(f.headcount ?? 1) > 1 && <><dt>How many</dt><dd>{`${f.headcount} people in this role`}</dd></>}
      {f.max_turns != null && <><dt>Steps per shift</dt><dd>{`Up to ${f.max_turns}`}</dd></>}
      {f.budget != null && <><dt>Tokens per shift</dt><dd>{`Up to ${tokens(f.budget)}`}</dd></>}
      <dt>Routines</dt>
      <dd>{f.routines?.length ? (
        <ul className="plain-list">{f.routines.map(r => <li key={r.name}>{jobLabel(`routine:${r.name}`)}<span className="sub">{cadence(r.every)}</span></li>)}</ul>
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
        <button type="button" className="plain" disabled={more === 'busy'} onClick={() => void loadMore()}>
          {more === 'busy' ? 'Loading…' : 'Show older shifts'}
        </button>
      )}
      {more !== 'end' && more !== 'idle' && more !== 'busy' && <p className="error" role="alert">{`Older shifts did not load: ${more}`}</p>}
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
      <p className="shift-nums">
        <span>{duration(s.started_at, s.ended_at, now)}</span>
        <span>{`${tokens(s.total_tokens)} tokens`}</span>
        <span>{`${s.turns} steps`}</span>
      </p>
      {s.summary && <p className="shift-summary">{s.summary}</p>}
      <button type="button" className="linkish" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        {open ? 'Hide the step-by-step' : 'Show the step-by-step'}
      </button>
      {open && <ShiftEvents shift={s.id} source={source} timeZone={timeZone} />}
    </li>
  );
}

function ShiftEvents({ shift, source, timeZone }: { shift: number; source: Source; timeZone?: string }) {
  const r = useLoad(`events:${shift}`, () => source.shiftEvents(shift));
  if (r.error) return <p className="error" role="alert">{`The steps did not load: ${r.error}`}</p>;
  if (!r.data) return <Loading what="the steps" />;
  if (!r.data.length) return <Empty>No steps were kept for this shift. Steps older than 30 days are folded into daily totals.</Empty>;
  return <Timeline events={r.data} timeZone={timeZone} compact />;
}
