import type { RoleMap, Snapshot } from './types';
import { useLoad, type Source } from './details';
import { displayName, everyone, roleOf, sentence } from './derive';
import { Markdown } from './markdown';
import { href } from './route';
import { links } from './story';
import { Crumbs, Empty, LoadError, Loading, Time } from './ui';

interface Props { snap: Snapshot; roles: RoleMap; now: Date; source: Source; refresh?: unknown; timeZone?: string }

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

/** #/company — who works here, the roadmap, and the handbook they all follow. */
export function CompanyPage({ snap, roles, now, source, refresh, timeZone }: Props) {
  const book = useLoad('handbook', () => source.text(links.handbookRaw));
  const map = useLoad('roadmap', () => source.roadmap(), refresh);
  const teams = roster(snap, roles, now);
  return (
    <>
      <Crumbs trail={[['Overview', href.overview()], ['The company']]} />
      <div className="page-head"><h2>The company</h2></div>
      <div className="detail co">
        <div className="story">
          <section className="card" aria-labelledby="handbook">
            <h3 id="handbook">The handbook</h3>
            <p className="sub">
              Every employee reads this at the start of every shift.{' '}
              <a href={links.handbook} target="_blank" rel="noopener noreferrer">Open it on GitHub</a>
              {' · '}<a href={href.history('changes')}>Past changes</a>
            </p>
            {book.data ? <Markdown text={book.data} top={4} className="handbook" />
              : book.error ? (
                <p className="empty">
                  {`The handbook could not be fetched from GitHub (${book.error}). `}
                  <a href={links.handbook} target="_blank" rel="noopener noreferrer">Read it on GitHub</a>.
                </p>
              ) : <Loading what="the handbook" />}
          </section>
        </div>
        <aside className="side">
          <section className="card" aria-labelledby="roster">
            <h3 id="roster">Who works here</h3>
            {teams.length === 0 ? <Empty>No roles yet.</Empty> : teams.map(t => (
              <div className="team" key={t.team}>
                <h4>{sentence(t.team)}</h4>
                <ul className="roster">
                  {t.roles.flatMap(r => r.people.map(p => (
                    <li key={p.id}>
                      <a href={href.employee(p.id)}>{p.name}</a>
                      <span className="sub">{r.model}</span>
                      <span className={`chip ${p.state}`}>{p.stateLabel}</span>
                    </li>
                  )))}
                </ul>
              </div>
            ))}
          </section>
          <section className="card" aria-labelledby="roadmap">
            <h3 id="roadmap">The roadmap</h3>
            {map.error && <LoadError error={map.error} stale={!!map.data} />}
            {map.data === undefined ? (!map.error && <Loading what="the roadmap" />)
              : map.data?.body.trim() ? (
                <>
                  <p className="sub">Kept by the CEO. Updated <Time at={map.data.updated_at} timeZone={timeZone} />.</p>
                  <Markdown text={map.data.body} top={4} />
                </>
              ) : <Empty>The CEO has not written a roadmap yet. It says what the company aims for this quarter.</Empty>}
          </section>
        </aside>
      </div>
    </>
  );
}
