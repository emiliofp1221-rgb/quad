import type { RoleMap, Snapshot } from './types';
import type { Actions } from './actions';
import { useRefresh, type Bus } from './data';
import { useLoad, type Source } from './details';
import { displayName, everyone, roleOf, sentence } from './derive';
import { Markdown } from './markdown';
import { href } from './route';
import { cadence, jobLabel, links } from './story';
import { FocusEditor, RunRoutine } from './Controls';
import { Chip, Crumbs, Empty, LoadError, Loading, Panel, Table, Time } from './ui';

interface Props { snap: Snapshot; roles: RoleMap; now: Date; source: Source; bus?: Bus; timeZone?: string; actions?: Actions }

/** The handbook's team order (section 3); any other team follows, by name. */
const TEAM_ORDER = ['leadership', 'product', 'design', 'engineering', 'review-board', 'quality', 'legal', 'operations', 'people'];

export interface RosterTeam { team: string; roles: { id: string; title: string; model: string; people: { id: string; name: string; state: string; stateLabel: string }[] }[] }

/** Every role, grouped by team, with the employees who hold it (or the role itself, before the engine seeds them). */
export function roster(snap: Snapshot, roles: RoleMap, now: Date): RosterTeam[] {
  const people = everyone(snap, roles, now);
  const teams = new Map<string, RosterTeam>();
  for (const [id, r] of roles) {
    const team = r.team || 'other';
    if (!teams.has(team)) teams.set(team, { team, roles: [] });
    const held = people.filter(p => roleOf(p.id) === id || snap.employees.find(e => e.id === p.id)?.role === id);
    teams.get(team)!.roles.push({
      id, title: r.title, model: sentence(r.model || '–'),
      people: held.length ? held.map(p => ({ id: p.id, name: p.name, state: p.state, stateLabel: p.stateLabel }))
        : [{ id, name: displayName(id, id, roles), state: 'off', stateLabel: 'Not hired yet' }],
    });
  }
  const rank = (t: string) => (TEAM_ORDER.includes(t) ? TEAM_ORDER.indexOf(t) : TEAM_ORDER.length);
  return [...teams.values()].sort((a, b) => rank(a.team) - rank(b.team) || a.team.localeCompare(b.team));
}

/** Every routine of every role, by role title then routine. */
export function routines(roles: RoleMap): { role: string; title: string; name: string; every: string }[] {
  return [...roles].flatMap(([role, r]) => (r.routines ?? []).map(x => ({ role, title: r.title, name: x.name, every: x.every })))
    .sort((a, b) => a.title.localeCompare(b.title) || a.name.localeCompare(b.name));
}

const STATE_TONE: Record<string, 'ok' | 'info' | 'warn' | 'off'> = { working: 'ok', queued: 'info', waiting: 'warn', off: 'off' };

/** #/company — the owner's focus, the roadmap, who works here, the routines, and the handbook. */
export function CompanyPage({ snap, roles, now, source, bus, timeZone, actions }: Props) {
  const book = useLoad('handbook', () => source.text(links.handbookRaw));
  const map = useLoad('roadmap', () => source.roadmap(), useRefresh(bus, c => c.table === 'roadmap'));
  const teams = roster(snap, roles, now);
  const focus = snap.settings.owner_focus ?? '';
  return (
    <>
      <Crumbs trail={[['Home', href.overview()], ['Company']]} />
      <div className="page-head"><h1>The company</h1></div>
      <div className="grid">
        <Panel id="focus" title="Your focus" className="span-5 focus-panel">
          {focus.trim() ? <p className="focus-big">{focus}</p> : <p className="empty" role="status">No focus set. Employees go by the roadmap alone.</p>}
          {actions && <FocusEditor value={focus} actions={actions} />}
          <p className="note">Employees read this next to the roadmap in routines and company-wide jobs. It steers; it is not an order, and nobody will ask you about it.</p>
        </Panel>

        <Panel id="roadmap" title="The roadmap" className="span-7"
          meta={map.data?.updated_at ? <span>Kept by the CEO · <Time at={map.data.updated_at} timeZone={timeZone} /></span> : undefined}>
          {map.error && <LoadError error={map.error} stale={!!map.data} />}
          {map.data === undefined ? (!map.error && <Loading what="the roadmap" />)
            : map.data?.body.trim() ? <Markdown text={map.data.body} top={3} className="roadmap" />
            : <Empty>The CEO has not written a roadmap yet. It says what the company aims for this quarter.</Empty>}
        </Panel>

        <Panel id="roster" title="Who works here" className="span-5" meta={<span className="num">{`${snap.employees.length} employees`}</span>}>
          {teams.length === 0 ? <Empty>No roles yet.</Empty> : teams.map(t => (
            <div className="team" key={t.team}>
              <h3>{sentence(t.team)}</h3>
              <ul className="roster">
                {t.roles.flatMap(r => r.people.map(p => (
                  <li key={p.id}>
                    <a href={href.employee(p.id)}>{p.name}</a>
                    <span className="sub mono">{r.model}</span>
                    <Chip tone={STATE_TONE[p.state] ?? 'off'}>{p.stateLabel}</Chip>
                  </li>
                )))}
              </ul>
            </div>
          ))}
        </Panel>

        <Panel id="routines" title="Routines" className="span-7" meta={<span>times in UTC</span>}>
          <Table className="stackable compact" empty="No role has a routine."
            cols={[{ label: 'Routine' }, { label: 'Who' }, { label: 'When' }, { label: '' }]}
            rows={routines(roles).map(r => ({
              key: `${r.role}:${r.name}`,
              cells: [
                <span>{jobLabel(`routine:${r.name}`)}<span className="sub mono">{r.name}</span></span>,
                <a href={href.employee(r.role)}>{r.title}</a>,
                cadence(r.every),
                actions ? <RunRoutine role={r.role} name={r.name} label={`${r.title}: ${jobLabel(`routine:${r.name}`)}`} actions={actions} /> : null,
              ],
            }))} />
        </Panel>

        <Panel id="handbook" title="The handbook" className="span-12"
          meta={<><a href={links.handbook} target="_blank" rel="noopener noreferrer">On GitHub</a>{' · '}<a href={href.history('changes')}>Past changes</a></>}>
          <p className="note">Every employee reads this at the start of every shift.</p>
          {book.data ? <Markdown text={book.data} top={3} className="handbook" />
            : book.error ? (
              <p className="empty">
                {`The handbook could not be fetched from GitHub (${book.error}). `}
                <a href={links.handbook} target="_blank" rel="noopener noreferrer">Read it on GitHub</a>.
              </p>
            ) : <Loading what="the handbook" />}
        </Panel>
      </div>
    </>
  );
}
