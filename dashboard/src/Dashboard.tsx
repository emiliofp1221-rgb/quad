import type { EventRow, RoleMap, Settings, Snapshot } from './types';
import type { Actions } from './actions';
import { CHECK_STATE_LABEL, checksFor, everyone, headline, ideaColumns, nameOf } from './derive';
import { tokens, when } from './format';
import { Limits, PauseButton } from './Controls';
import { Timeline } from './Timeline';
import { UsageTables } from './UsageTables';

export interface DashboardProps {
  snap: Snapshot;
  roles: RoleMap;
  now: Date;
  /** Tests pass 'UTC'; the page uses the viewer's own time zone. */
  timeZone?: string;
  /** Set when the last reload failed; the page keeps showing the last snapshot. */
  error?: string | null;
  actions: Actions;
  timeline: { employee: string; events: EventRow[] } | null;
  onTimeline(employee: string | null): void;
  onSignOut(): void;
}

/** Board B, "Control room" (spec §7 and the approved mock-up). */
export function Dashboard({ snap, roles, now, timeZone, error, actions, timeline, onTimeline, onSignOut }: DashboardProps) {
  const s = snap.settings;
  const name = (id: string) => nameOf(id, snap, roles);
  const people = everyone(snap, roles, now);
  const inReview = snap.items.filter(w => w.stage === 'checks');
  return (
    <>
      <header className="top">
        <div className="brand">
          <span className={s.paused ? 'dot paused' : 'dot'} aria-hidden="true" />
          <h1>Quad Co. control room</h1>
        </div>
        <div className="top-right">
          <span className="clock">{when(now, timeZone)}</span>
          <PauseButton paused={s.paused} actions={actions} />
          <button type="button" className="ghost" onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      <main className="page">
        {error && <p className="banner bad" role="alert">{`The notebook did not answer (${error}). This is what it showed last.`}</p>}
        <Banners settings={s} />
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
              <p className="sub">Choose a name to see what they have been doing.</p>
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
                          <button type="button" className="linkish" aria-pressed={timeline?.employee === p.id} onClick={() => onTimeline(p.id)}>{p.name}</button>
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

        {timeline && <Timeline name={name(timeline.employee)} events={timeline.events} timeZone={timeZone} onClose={() => onTimeline(null)} />}

        <div className="row2">
          <section className="card narrow" aria-labelledby="checks">
            <h2 id="checks">Checks before going live</h2>
            {inReview.length === 0 ? <p className="sub">No change is in review.</p> : inReview.map(w => {
              const rows = checksFor(w.id, snap.reviews, snap.jobs);
              return (
                <div key={w.id}>
                  <h3>{`#${w.id} ${w.title}${w.pr ? ` (PR ${w.pr})` : ''}`}</h3>
                  {rows.length === 0 ? <p className="sub">No check has started.</p> : rows.map(c => (
                    <div className="gate" key={c.check}>
                      <span>{c.label}<span className="sub">{name(c.by)}</span></span>
                      <span className={`chip ${c.state}`}>{CHECK_STATE_LABEL[c.state]}</span>
                    </div>
                  ))}
                </div>
              );
            })}
          </section>

          <section className="wide" aria-labelledby="ideas">
            <h2 id="ideas">Idea board</h2>
            <div className="board">
              {ideaColumns(snap.items, now).map(c => (
                <div className="col" key={c.name}>
                  <h3 className="col-name">{`${c.name} · ${c.cards.length + c.more}`}</h3>
                  {c.cards.map(card => (
                    <div className="idea" key={card.id}>{card.title}<span className="sub">{card.note}</span></div>
                  ))}
                  {c.more > 0 && <span className="sub">{`and ${c.more} more`}</span>}
                </div>
              ))}
            </div>
          </section>
        </div>

        <Limits settings={s} usage={snap.usage} now={now} timeZone={timeZone} actions={actions} />

        <section aria-labelledby="decisions">
          <h2 id="decisions">Decision log</h2>
          {snap.decisions.length === 0 ? <p className="sub">No decisions yet.</p> : (
            <div className="scroll">
              <table className="t">
                <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Decision</th></tr></thead>
                <tbody>
                  {snap.decisions.map(d => (
                    <tr key={d.id}>
                      <td className="num">{when(d.created_at, timeZone)}</td>
                      <td>{name(d.decided_by)}</td>
                      <td>{`${d.work_item != null ? `#${d.work_item} · ` : ''}${d.what}`}<span className="sub">{d.why}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <UsageTables report={snap.report} name={name} />
      </main>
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
