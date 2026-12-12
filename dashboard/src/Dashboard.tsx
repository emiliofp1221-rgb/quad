import type { EventRow, RoleMap, Snapshot } from './types';
import type { Actions } from './actions';
import type { Source } from './details';
import type { Bus } from './data';
import { nameOf } from './derive';
import { hm } from './format';
import { href, type Route } from './route';
import { Crumbs, Empty, ThemeToggle } from './ui';
import { Home } from './Home';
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
  /** The page to show (from the address bar); home when left out. */
  route?: Route;
  /** Where detail pages read from. Without one, only home can show. */
  source?: Source;
  /** Realtime changes, so detail pages re-read only when their own rows change. */
  bus?: Bus;
  /** An open employee page's live activity. */
  events?: EventRow[];
  /** The company-wide live log, newest first. */
  log?: EventRow[];
  onSignOut(): void;
}

const NAV: [string, string, Route['page'][]][] = [
  ['Home', href.overview(), ['overview', 'item']], ['History', href.history(), ['history']], ['Company', href.company(), ['company', 'employee']],
];

/** The control room: a header, the page for the address, and nothing else. */
export function Dashboard(props: DashboardProps) {
  const { snap, roles, now, timeZone, error, actions, route = { page: 'overview' }, source, bus, events = [], log = [], onSignOut } = props;
  const name = (id: string) => nameOf(id, snap, roles);
  const people = snap.employees.map(e => e.id).sort((a, b) => name(a).localeCompare(name(b)));
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="bar">
        <div className="bar-in">
          <a className="brand" href={href.overview()} aria-label="Quad Co. control room, home">
            <span className="brand-mark" aria-hidden="true">QC</span>
            <span className="brand-name">Quad Co. <span className="brand-sub">control room</span></span>
          </a>
          <nav className="nav" aria-label="Pages">
            {NAV.map(([label, to, pages]) => (
              <a key={to} href={to} aria-current={pages.includes(route.page) ? 'page' : undefined}>{label}</a>
            ))}
          </nav>
          <div className="bar-right">
            <span className="clock num" title="Local time">{hm(now, timeZone)}</span>
            <ThemeToggle />
            <button type="button" className="btn ghost" onClick={onSignOut}>Sign out</button>
          </div>
        </div>
      </header>
      <main id="main" className="page" tabIndex={-1}>
        {error && <p className="banner" data-tone="bad" role="alert">{`The notebook did not answer (${error}). This is what it showed last.`}</p>}
        {route.page !== 'overview' && snap.settings.paused && <p className="banner" data-tone="bad" role="status"><strong>The company is paused.</strong> {snap.settings.paused_reason ? `It paused itself: ${snap.settings.paused_reason}.` : 'You paused it.'} <a href={href.overview()}>Engine controls</a></p>}
        {route.page === 'overview' || !source ? <Home snap={snap} roles={roles} now={now} timeZone={timeZone} actions={actions} log={log} name={name} />
          : route.page === 'item' ? <ItemPage id={route.id} source={source} bus={bus} name={name} timeZone={timeZone} now={now} actions={actions} />
          : route.page === 'employee' ? <EmployeePage id={route.id} source={source} bus={bus} snap={snap} roles={roles} now={now} timeZone={timeZone} events={events} name={name} actions={actions} />
          : route.page === 'history' ? <HistoryPage tab={route.tab} source={source} bus={bus} now={now} timeZone={timeZone} name={name} people={people} />
          : route.page === 'company' ? <CompanyPage snap={snap} roles={roles} now={now} source={source} bus={bus} timeZone={timeZone} actions={actions} />
          : (
            <>
              <Crumbs trail={[['Home', href.overview()], ['Page not found']]} />
              <Empty>{'There is no page at this address. It may be an old bookmark. '}<a href={href.overview()}>Go home</a>.</Empty>
            </>
          )}
      </main>
    </>
  );
}
