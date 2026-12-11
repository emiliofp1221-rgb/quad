import type { EventRow, RoleMap, Settings, Snapshot } from './types';
import type { Actions } from './actions';
import type { Source } from './details';
import { CHECK_STATE_LABEL, checksFor, everyone, headline, ideaColumns, nameOf } from './derive';
import { tokens, when } from './format';
import { Limits, PauseButton } from './Controls';
import { UsageTables } from './UsageTables';
import { href, type Route } from './route';
import { decisionText } from './story';
import { Crumbs, Empty, ItemLink, Person } from './ui';
import { ItemPage } from './Item';
import { EmployeePage } from './Employee';
import { HistoryPage } from './History';
import { CompanyPage } from './Company';

export interface DashboardProps {
  snap: Snapshot;
  roles: RoleMap;
  now: Date;
  /** Tests pass 'UTC'; the page uses the viewer's own time zone. */
  timeZone?: string;
  /** Set when the last reload failed; the page keeps showing the last snapshot. */
  error?: string | null;
  actions: Actions;
  /** The page to show (from the address bar); the overview when left out. */
  route?: Route;
  /** Where detail pages read from. Without one, only the overview can show. */
  source?: Source;
  /** An open employee page's live activity. */
  events?: EventRow[];
  onSignOut(): void;
}

const NAV: [string, string, Route['page'][]][] = [
  ['Overview', href.overview(), ['overview', 'item']], ['History', href.history(), ['history']], ['The company', href.company(), ['company', 'employee']],
];

/** Board B, "Control room" (spec §7 and the approved mock-up), and the pages it links to. */
export function Dashboard(props: DashboardProps) {
  const { snap, roles, now, timeZone, error, actions, route = { page: 'overview' }, source, events = [], onSignOut } = props;
  const s = snap.settings;
  const name = (id: string) => nameOf(id, snap, roles);
  const refresh = snap;
  const people = snap.employees.map(e => e.id).sort((a, b) => name(a).localeCompare(name(b)));
  return (
    <>
      <header className="top">
        <div className="top-row">
          <div className="brand">
            <span className={s.paused ? 'dot paused' : 'dot'} aria-hidden="true" />
            <h1><a href={href.overview()}>Quad Co. control room</a></h1>
          </div>
          <div className="top-right">
            <span className="clock">{when(now, timeZone)}</span>
            <PauseButton paused={s.paused} actions={actions} />
            <button type="button" className="ghost" onClick={onSignOut}>Sign out</button>
          </div>
        </div>
        <nav className="nav" aria-label="Pages">
          {NAV.map(([label, to, pages]) => (
            <a key={to} href={to} aria-current={pages.includes(route.page) ? 'page' : undefined}>{label}</a>
          ))}
        </nav>
      </header>
      <main className="page">
        {error && <p className="banner bad" role="alert">{`The notebook did not answer (${error}). This is what it showed last.`}</p>}
        <Banners settings={s} />
        {route.page === 'overview' || !source ? <Overview {...props} name={name} />
          : route.page === 'item' ? <ItemPage id={route.id} source={source} refresh={refresh} name={name} timeZone={timeZone} />
          : route.page === 'employee' ? <EmployeePage id={route.id} source={source} refresh={refresh} snap={snap} roles={roles} now={now} timeZone={timeZone} events={events} name={name} />
          : route.page === 'history' ? <HistoryPage tab={route.tab} source={source} refresh={refresh} now={now} timeZone={timeZone} name={name} people={people} />
          : route.page === 'company' ? <CompanyPage snap={snap} roles={roles} now={now} source={source} refresh={refresh} timeZone={timeZone} />
          : (
            <>
              <Crumbs trail={[['Overview', href.overview()], ['Page not found']]} />
              <Empty>{'There is no page at this address. It may be an old bookmark. '}<a href={href.overview()}>Go to the overview</a>.</Empty>
            </>
          )}
      </main>
    </>
  );
}

function Overview({ snap, roles, now, timeZone, actions, name }: DashboardProps & { name(id: string): string }) {
  const s = snap.settings;
  const people = everyone(snap, roles, now);
  const inReview = snap.items.filter(w => w.stage === 'checks');
  const title = (id: number | null) => (id == null ? undefined : snap.items.find(w => w.id === id)?.title);
  return (
    <>
        <div className="kpis">
          {headline(snap, roles, now).map(k => (
            <div className="card kpi" key={k.label}>
              <span className="label">{k.label}</span>
              <span className="value">{k.value}</span>
              <span className="note">{k.note}</span>
            </div>
          ))}
        </div>

        <section aria-labelledby="everyone">
          <h2 id="everyone">Everyone, right now</h2>
          {people.length === 0 ? <p className="sub">No employees yet. They appear once the engine has seeded the roles.</p> : (
            <>
              <p className="sub">Choose a name to see their job, their notes and every shift they have worked.</p>
              <div className="scroll">
                <table className="t people">
                  <thead>
                    <tr>
                      <th scope="col">Employee</th>
                      <th scope="col" className="hide-sm">Team</th>
                      <th scope="col" className="hide-sm">Model</th>
                      <th scope="col">Status</th>
                      <th scope="col">Doing right now</th>
                      <th scope="col" className="hide-sm">Shift so far</th>
                      <th scope="col">Tokens today</th>
                    </tr>
                  </thead>
                  <tbody>
                    {people.map(p => (
                      <tr key={p.id}>
                        <th scope="row">
                          <a className="linkish" href={href.employee(p.id)}>{p.name}</a>
                        </th>
                        <td className="hide-sm">{p.team}</td>
                        <td className="hide-sm">{p.model}</td>
                        <td><span className={`chip ${p.state}`}>{p.stateLabel}</span></td>
                        <td>{p.doing || '–'}{p.item && <span className="sub">{p.item}</span>}</td>
                        <td className="num hide-sm">{p.shiftFor}</td>
                        <td className="num">{tokens(p.tokensToday)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>

        <div className="row2">
          <section className="card narrow" aria-labelledby="checks">
            <h2 id="checks">Checks before going live</h2>
            {inReview.length === 0 ? <p className="sub">No change is in review.</p> : inReview.map(w => {
              const rows = checksFor(w.id, snap.reviews, snap.jobs);
              return (
                <div key={w.id}>
                  <h3><a href={href.item(w.id)}>{`#${w.id} ${w.title}${w.pr ? ` (PR ${w.pr})` : ''}`}</a></h3>
                  {rows.length === 0 ? <p className="sub">No check has started.</p> : rows.map(c => (
                    <div className="gate" key={c.check}>
                      <span>{c.label}<span className="sub"><Person id={c.by} name={name} /></span></span>
                      <span className={`chip ${c.state}`}>{CHECK_STATE_LABEL[c.state]}</span>
                    </div>
                  ))}
                </div>
              );
            })}
          </section>

          <section className="wide" aria-labelledby="ideas">
            <div className="split">
              <h2 id="ideas">Idea board</h2>
              <a href={href.history('ideas')}>Idea archive</a>
            </div>
            <div className="board">
              {ideaColumns(snap.items, now).map(c => (
                <div className="col" key={c.name}>
                  <h3 className="col-name">{`${c.name} · ${c.cards.length + c.more}`}</h3>
                  {c.cards.map(card => (
                    <a className="idea" key={card.id} href={href.item(card.id)}>{card.title}<span className="sub">{card.note}</span></a>
                  ))}
                  {c.more > 0 && <span className="sub">{`and ${c.more} more`}</span>}
                </div>
              ))}
            </div>
          </section>
        </div>

        <Limits settings={s} usage={snap.usage} now={now} timeZone={timeZone} actions={actions} />

        <section aria-labelledby="decisions">
          <div className="split">
            <h2 id="decisions">Decision log</h2>
            <a href={href.history('decisions')}>Every decision</a>
          </div>
          {snap.decisions.length === 0 ? <p className="sub">No decisions yet.</p> : (
            <div className="scroll">
              <table className="t">
                <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Decision</th></tr></thead>
                <tbody>
                  {snap.decisions.map(d => (
                    <tr key={d.id}>
                      <td className="num">{when(d.created_at, timeZone)}</td>
                      <td><Person id={d.decided_by} name={name} /></td>
                      <td>{d.work_item != null ? <><ItemLink id={d.work_item} />{` · ${decisionText(d, title(d.work_item))}`}</> : decisionText(d)}<span className="sub">{d.why}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <UsageTables report={snap.report} name={name} />
    </>
  );
}

/** paused_reason is set only when the company paused itself (the breaker); releases_paused by the release tool (I9). */
function Banners({ settings: s }: { settings: Settings }) {
  return (
    <>
      {s.paused && (
        <p className="banner bad" role="status">
          <strong>The company is paused.</strong>{' '}
          {s.paused_reason ? `It paused itself: ${s.paused_reason}. Fix that, then resume.` : 'You paused it. No new shifts start until you resume.'}
        </p>
      )}
      {s.releases_paused && (
        <p className="banner warn" role="status">
          <strong>Releases are paused.</strong>{' '}
          {`${s.releases_paused_reason ?? ''} Work goes on, but nothing ships until a deploy is seen working.`}
        </p>
      )}
    </>
  );
}
