/** #/ — the home page: status, what needs the owner, what changed, who is working, and the numbers. */
import { useEffect, useState } from 'react';
import type { EventRow, RoleMap, Snapshot } from './types';
import type { Actions } from './actions';
import {
  costSummary, engineStatus, logPeople, needsYou, pipeline, shiftTimeline, sinceLastLook, upNext, workingNow, type Since,
} from './overview';
import { ago, pct, tokens, usd, when } from './format';
import { href } from './route';
import { Composer, Concurrency, Limits, PauseControl } from './Controls';
import { ShiftTimeline } from './ShiftTimeline';
import { LiveLog } from './LiveLog';
import { Chip, Figure, ItemLink, Panel, Person, Sparkline, Table, useStored } from './ui';

export interface HomeProps {
  snap: Snapshot; roles: RoleMap; now: Date; timeZone?: string; actions: Actions;
  /** The company-wide live log, newest first. */
  log: EventRow[];
  name(id: string): string;
}

const DAY = 86_400_000;
const LAST_VISIT = 'quad.lastVisit';
const SEEN_ALERT = 'quad.alertSeen';

/**
 * The time "since you last looked" counts from: the last visit stored in this browser (a day ago on a first visit).
 * Leaving or hiding the page stores the new visit; the list on screen keeps counting from the old one until marked seen.
 */
function useSince(now: Date): [Date, () => void] {
  const [since, setSince] = useStored(LAST_VISIT, now.getTime() - DAY);
  useEffect(() => {
    const save = () => { try { localStorage.setItem(LAST_VISIT, String(Date.now())); } catch { /* none */ } };
    const onHide = () => { if (document.visibilityState === 'hidden') save(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', save);
    return () => { document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', save); };
  }, []);
  return [new Date(since), () => setSince(Date.now())];
}

export function Home({ snap, roles, now, timeZone, actions, log, name }: HomeProps) {
  const [since, markSeen] = useSince(now);
  const [seenAlert, setSeenAlert] = useStored(SEEN_ALERT, 0);
  const at = (d: Date) => when(d, timeZone);
  const st = engineStatus(snap, now, at);
  const needs = needsYou(snap, seenAlert, now);
  const news = sinceLastLook(snap, since);
  const work = workingNow(snap, roles, now);
  const rows = shiftTimeline(snap.shifts, now, name);
  const stages = pipeline(snap, now);
  const queue = upNext(snap, now);
  const cost = costSummary(snap, now);
  const focus = snap.settings.owner_focus?.trim();
  const maxAlert = Math.max(0, ...needs.flatMap(n => (n.alertId ? [n.alertId] : [])));

  return (
    <>
      <h1 className="visually-hidden">Home</h1>
      <section className="status" aria-label="Engine status">
        <span className="st-main" data-tone={st.tone}>
          <span className={st.state === 'running' ? 'pulse' : 'pulse still'} aria-hidden="true" />
          <strong>{st.label}</strong>
        </span>
        <span className="st-seg">{st.detail}</span>
        <span className="st-seg" data-tone={st.stale ? 'warn' : undefined}>
          {st.heartbeatText}{st.stale ? '. Longer than it should be: check the dispatch workflow on GitHub.' : ''}
        </span>
        <span className="st-seg" data-tone={st.billing === 'credits' ? 'warn' : undefined}>{st.billingText}</span>
        <span className="st-seg num">{`Shifts ${st.running}/${st.max}`}</span>
        <span className="st-seg num">{`Week ${st.week == null ? '–' : pct(st.week)} · cap ${pct(st.cap)}${st.boosted ? ' (boosted)' : ''}`}</span>
      </section>
      {st.billingWarning && <p className="banner" data-tone="warn" role="status"><strong>On API credits.</strong> {st.billingWarning}</p>}
      {focus && <p className="focus-line"><span className="focus-k">Your focus</span><span>{focus}</span><a href={href.company()}>Change</a></p>}

      <div className="grid">
        <Panel id="needs" title="Needs you" className="span-7" meta={<span className="num">{needs.length}</span>}>
          {needs.length === 0 ? <p className="all-clear" role="status">Nothing needs you. No alerts, failed releases or paused releases.</p> : (
            <>
              <ul className="needs">
                {needs.map(n => (
                  <li key={n.key} data-tone={n.tone}>
                    <Chip tone={n.tone}>{n.title}</Chip>
                    <span className="needs-text">{n.href ? <a href={n.href}>{n.text}</a> : n.text}</span>
                    {n.at && <span className="needs-at num">{ago(n.at, now)}</span>}
                  </li>
                ))}
              </ul>
              {maxAlert > 0 && (
                <div className="row"><button type="button" className="btn small" onClick={() => setSeenAlert(maxAlert)}>Dismiss the alerts in this browser</button></div>
              )}
            </>
          )}
        </Panel>

        <Panel id="since" title="Since you last looked" className="span-5"
          meta={<><span className="num">{when(since, timeZone)}</span>{news.total > 0 && <button type="button" className="btn small ghost" onClick={markSeen}>Mark seen</button>}</>}>
          <SinceList news={news} now={now} name={name} />
        </Panel>

        <Panel id="working" title="Working now" className="span-12"
          meta={<span className="num">{`${work.on.length} on shift · ${work.off.length} off`}</span>}>
          <Table className="stackable" empty="Nobody is on shift. Shifts start as jobs come up."
            cols={[{ label: 'Employee' }, { label: 'Status' }, { label: 'Doing' }, { label: 'Item' }, { label: 'On shift', num: true }, { label: 'Tokens', num: true }, { label: 'Model' }]}
            rows={work.on.map(p => ({
              key: p.id,
              cells: [
                <a href={href.employee(p.id)}>{p.name}</a>,
                <Chip tone={p.tone}>{p.stateLabel}</Chip>,
                <span className="doing">{p.doing}{p.job && <span className="sub">{p.job}</span>}</span>,
                p.item ? <ItemLink id={p.item.id} title={p.item.title} /> : <span className="muted">Routine</span>,
                <span className="num">{p.onShift}</span>,
                <span className="num">{p.tokens == null ? '–' : tokens(p.tokens)}</span>,
                p.model,
              ],
            }))} />
          {work.off.length > 0 && (
            <details className="off">
              <summary>{`${work.off.length} off shift`}</summary>
              <ul className="names">{work.off.map(p => <li key={p.id}><a href={href.employee(p.id)}>{p.name}</a></li>)}</ul>
            </details>
          )}
        </Panel>

        <Panel id="timeline" title="Shifts, last 24 hours" className="span-12"
          meta={<span className="num">{`${rows.reduce((n, r) => n + r.shifts, 0)} shifts · ${rows.length} people`}</span>}>
          <ShiftTimeline rows={rows} now={now} timeZone={timeZone} />
        </Panel>

        <Panel id="pipeline" title="Pipeline" className="span-7" meta={<a href={href.history('ideas')}>Idea archive</a>}>
          <ul className="pipe">
            {stages.map(s => (
              <li key={s.stage} data-empty={s.items.length === 0 || undefined}>
                <span className="pipe-stage">{s.label}</span>
                <span className="pipe-n num" data-tone={s.items.length && s.tone !== 'info' ? s.tone : undefined}>{s.items.length}</span>
                <span className="pipe-items">
                  {s.items.slice(0, 4).map(w => (
                    <a key={w.id} href={href.item(w.id)} className="pipe-item">
                      <span className="num">{`#${w.id}`}</span> {w.title}{w.note && <span className="sub">{w.note}</span>}
                    </a>
                  ))}
                  {s.items.length > 4 && <span className="sub">{`and ${s.items.length - 4} more`}</span>}
                </span>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel id="next" title="Up next" className="span-5" meta={<span className="num">{`${queue.length} queued`}</span>}>
          <Table className="stackable compact" empty="The queue is empty. The dispatcher adds routine and stage jobs as they come due."
            cols={[{ label: 'Job' }, { label: 'Who' }, { label: 'Item' }, { label: 'Priority', num: true }, { label: 'Starts' }]}
            rows={queue.slice(0, 12).map(j => ({
              key: j.id,
              cells: [
                <span>{j.label}<span className="sub mono">{`#${j.id} ${j.kind}`}</span></span>,
                <Person id={j.employee ?? j.role} name={name} />,
                j.item != null ? <ItemLink id={j.item} title={j.title} /> : <span className="muted">–</span>,
                <span className="num">{j.priority ?? '–'}<span className="sub">{j.band}</span></span>,
                <span className={j.ready ? 'num' : 'num muted'}>{j.wait}</span>,
              ],
            }))} />
          {queue.length > 12 && <p className="note">{`and ${queue.length - 12} more`}</p>}
        </Panel>

        <Panel id="cost" title="Cost" className="span-7" meta={<span>UTC days</span>}>
          <div className="figs">
            <Figure label="Tokens today" value={tokens(cost.tokensToday)} sub={`${tokens(cost.tokensWeek)} over 7 days`} />
            <Figure label="Cost today" value={cost.costToday == null ? '–' : usd(cost.costToday)} sub={cost.costWeek == null ? 'Needs the cost report' : `${usd(cost.costWeek)} over 7 days`} />
            <Figure label="Per shipped change" value={cost.perShipped == null ? '–' : usd(cost.perShipped)} sub={`${cost.shippedWeek} shipped in 7 days`} />
            <Figure label="Cache read share" value={cost.cacheShare == null ? '–' : pct(cost.cacheShare)}
              sub={cost.cacheBasis === 'input' ? 'of input tokens, 7 days' : cost.cacheBasis === 'cache' ? 'reads ÷ (reads + writes), 7 days' : 'Needs the cost report'} />
          </div>
          <div className="spark-row">
            <span className="note">Tokens, 14 days</span>
            <Sparkline values={cost.series.map(d => d.tokens)} width={240} height={32}
              label={`Tokens per day for 14 days, from ${tokens(cost.series[0]?.tokens ?? 0)} to ${tokens(cost.series[cost.series.length - 1]?.tokens ?? 0)}`} />
            {cost.money && <>
              <span className="note">Cost, 14 days</span>
              <Sparkline values={cost.series.map(d => d.cost)} width={240} height={32}
                label={`Cost per day for 14 days, from ${usd(cost.series[0]?.cost ?? 0)} to ${usd(cost.series[cost.series.length - 1]?.cost ?? 0)}`} />
            </>}
          </div>
          {!cost.money && <p className="note">Money figures appear once the notebook has its cost report. Until then, tokens come from the usage report.</p>}
          <Table className="stackable compact" caption="Top spenders, 7 days" empty="No shifts in the last 7 days."
            cols={[{ label: 'Employee' }, { label: 'Tokens', num: true }, { label: 'Cost', num: true }, { label: 'Shifts', num: true }]}
            rows={cost.top.map(e => ({
              key: e.employee,
              cells: [<Person id={e.employee} name={name} />, <span className="num">{tokens(e.tokens)}</span>,
                <span className="num">{e.cost == null ? '–' : usd(e.cost)}</span>, <span className="num">{e.shifts}</span>],
            }))} />
        </Panel>

        <Panel id="engine" title="Engine controls" className="span-5">
          <Limits settings={snap.settings} usage={snap.usage} now={now} timeZone={timeZone} actions={actions} />
          <hr />
          <Concurrency value={snap.settings.max_concurrent} actions={actions} />
          <hr />
          <PauseControl paused={snap.settings.paused} actions={actions} />
        </Panel>

        <Panel id="log" title="Live log" className="span-7" meta={<span className="live-tag"><span className="pulse" aria-hidden="true" />live</span>}>
          <LiveLog events={log} shifts={snap.shifts} people={logPeople(log, snap, roles)} name={name} timeZone={timeZone} />
        </Panel>

        <Panel id="tell" title="Tell the company" className="span-5">
          <Composer actions={actions} />
        </Panel>
      </div>
    </>
  );
}

function SinceList({ news, now, name }: { news: Since; now: Date; name(id: string): string }) {
  if (news.total === 0) return <p className="all-clear" role="status">Nothing new since then.</p>;
  const cap = 6;
  return (
    <div className="since">
      <p className="since-counts num">
        {([[news.releases.length, 'release'], [news.decisions.length, 'decision'], [news.items.length, 'new item'], [news.alerts.length, 'alert']] as const)
          .map(([n, w]) => `${n} ${w}${n === 1 ? '' : 's'}`).join(' · ')}
      </p>
      <ul className="feed">
        {news.releases.slice(0, cap).map(r => (
          <li key={`r${r.id}`}><Chip tone={r.tone}>{r.what}</Chip>{r.item != null ? <ItemLink id={r.item} title={r.title} /> : <span>{r.text}</span>}<span className="feed-at num">{ago(r.at, now)}</span></li>
        ))}
        {news.decisions.slice(0, cap).map(d => (
          <li key={`d${d.id}`}><Chip tone="info">Decision</Chip>{d.item != null ? <a href={href.item(d.item)}>{d.text}</a> : <span>{d.text}</span>}<span className="feed-by"><Person id={d.by} name={name} /></span><span className="feed-at num">{ago(d.at, now)}</span></li>
        ))}
        {news.items.slice(0, cap).map(w => (
          <li key={`i${w.id}`}><Chip tone="off">{w.kind === 'bug' ? 'New bug' : w.kind === 'idea' ? 'New idea' : 'New change'}</Chip><ItemLink id={w.id} title={w.title} /><span className="feed-by"><Person id={w.author} name={name} /></span><span className="feed-at num">{ago(w.created_at, now)}</span></li>
        ))}
        {news.alerts.slice(0, cap).map(a => (
          <li key={`a${a.id}`}><Chip tone="bad">Alert</Chip><span className="clip">{a.body}</span><span className="feed-at num">{ago(a.created_at, now)}</span></li>
        ))}
      </ul>
      {[news.releases, news.decisions, news.items, news.alerts].some(l => l.length > cap) && (
        <p className="note">Lists show the newest {cap} of each. <a href={href.history('decisions')}>History</a> has the rest.</p>
      )}
    </div>
  );
}

