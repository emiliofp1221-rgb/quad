import { useState } from 'react';
import type { Stage, WorkItem } from './types';
import { useRefresh, type Bus, type Change } from './data';
import { useLoad, type Source } from './details';
import { Shifts } from './Employee';
import { Markdown } from './markdown';
import { HISTORY_TABS, href, type HistoryTab } from './route';
import {
  KIND_LABEL, STAGE_LABEL, decisionText, labelPosts, links, matches, releaseRows, stageTone, verdictOf, verdictTone, verdictsByItem,
} from './story';
import { Chip, Crumbs, Empty, ItemLink, LoadError, Loading, Person, Time } from './ui';

interface Common { source: Source; refresh?: unknown; now: Date; timeZone?: string; name(id: string): string; people: string[] }

/** Which changes each tab re-reads on: only its own kind of row, at most once every 5 seconds. */
export const TAB_CHANGES: Record<HistoryTab, (c: Change) => boolean> = {
  summaries: c => c.table === 'messages' && c.row.work_item == null,
  decisions: c => c.table === 'decisions' || (c.table === 'work_items' && c.kind === 'INSERT'),
  ideas: c => c.table === 'decisions' || c.table === 'work_items',
  releases: c => c.table === 'messages' && c.kind === 'INSERT' && c.row.work_item != null,
  changes: c => c.table === 'work_items' && c.row.kind === 'change',
  shifts: c => c.table === 'shifts' && (c.kind === 'INSERT' || c.row.ended_at != null),
};

const TAB_LABEL: Record<HistoryTab, string> = {
  summaries: 'Daily summaries', decisions: 'Decisions', ideas: 'Idea archive', releases: 'Releases', changes: 'Handbook and roles', shifts: 'All shifts',
};

/** #/history/:tab — the company's records, one kind at a time, each read when its tab opens. */
export function HistoryPage({ tab, bus, ...rest }: Omit<Common, 'refresh'> & { tab: HistoryTab; bus?: Bus }) {
  const refresh = useRefresh(bus, TAB_CHANGES[tab], 5000);
  const c = { ...rest, refresh };
  return (
    <>
      <Crumbs trail={[['Home', href.overview()], ['History']]} />
      <div className="page-head"><h1>History</h1></div>
      <nav className="tabs" aria-label="Kinds of record">
        {HISTORY_TABS.map(t => (
          <a key={t} href={href.history(t)} aria-current={t === tab ? 'page' : undefined}>{TAB_LABEL[t]}</a>
        ))}
      </nav>
      {tab === 'summaries' && <Summaries {...c} />}
      {tab === 'decisions' && <Decisions {...c} />}
      {tab === 'ideas' && <Ideas {...c} />}
      {tab === 'releases' && <Releases {...c} />}
      {tab === 'changes' && <Changes {...c} />}
      {tab === 'shifts' && <AllShifts {...c} />}
    </>
  );
}

function Who({ value, onChange, people, name, all }: { value: string; onChange(v: string): void; people: string[]; name(id: string): string; all: string }) {
  return (
    <label className="field inline">
      <span>Who</span>
      <select value={value} onChange={e => onChange(e.target.value)}>
        <option value="">{all}</option>
        {people.map(p => <option key={p} value={p}>{name(p)}</option>)}
      </select>
    </label>
  );
}

function Search({ value, onChange }: { value: string; onChange(v: string): void }) {
  return (
    <label className="field inline grow">
      <span>Search</span>
      <input type="search" value={value} placeholder="Words to look for" onChange={e => onChange(e.target.value)} />
    </label>
  );
}

const Count = ({ shown, total, what }: { shown: number; total: number; what: string }) =>
  <p className="note num" aria-live="polite">{shown === total ? `${total} ${what}` : `${shown} of ${total} ${what}`}</p>;

function Summaries({ source, refresh, timeZone, name, people }: Common) {
  const r = useLoad('h:summaries', () => source.summaries(), refresh);
  const [who, setWho] = useState('chief-of-staff');
  const [q, setQ] = useState('');
  if (!r.data) return r.error ? <LoadError error={r.error} /> : <Loading what="summaries" />;
  const posts = labelPosts(r.data.posts, r.data.shifts);
  const shown = posts.filter(p => (!who || p.author === who) && matches(q, p.body, p.label));
  return (
    <section aria-label={TAB_LABEL.summaries}>
      {r.error && <LoadError error={r.error} stale />}
      <p className="note lede">The chief of staff writes a short summary every evening: what shipped, what waits on a check, what is stuck. Other company-wide posts (weekly plans, retros, reviews), the engine's weekly digest for you and its alerts are here too.</p>
      <div className="row">
        <Who value={who} onChange={setWho} people={people} name={name} all="Everyone" />
        <Search value={q} onChange={setQ} />
      </div>
      <Count shown={shown.length} total={posts.length} what="posts" />
      {shown.length === 0 ? <Empty>{posts.length ? 'Nothing matches. Try “Everyone” or fewer words.' : 'No company-wide posts yet. The first daily summary arrives at 22:00 UTC.'}</Empty> : (
        <div className="posts">
          {shown.map(p => (
            <article className="panel summary" key={p.id}>
              <header>
                <h2><Time at={p.created_at} timeZone={timeZone} /></h2>
                <Chip tone={p.label === 'Daily summary' || p.label === 'Weekly digest' ? 'info' : p.label === 'Alert' ? 'warn' : 'off'}>{p.label}</Chip>
                <span className="sub"><Person id={p.author} name={name} /></span>
              </header>
              <Markdown text={p.body} top={4} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function Decisions({ source, refresh, timeZone, name, people }: Common) {
  const r = useLoad('h:decisions', () => source.decisions(), refresh);
  const [who, setWho] = useState('');
  const [q, setQ] = useState('');
  if (!r.data) return r.error ? <LoadError error={r.error} /> : <Loading what="decisions" />;
  const title = new Map(r.data.items.map(w => [w.id, w.title]));
  const all = r.data.decisions;
  const shown = all.filter(d => (!who || d.decided_by === who) && matches(q, decisionText(d, title.get(d.work_item!)), d.why, d.work_item != null ? `#${d.work_item}` : ''));
  return (
    <section aria-label={TAB_LABEL.decisions}>
      {r.error && <LoadError error={r.error} stale />}
      <p className="note lede">Every decision, who made it, and why: pitches approved, rejected or parked, and rulings on reviewers’ findings.</p>
      <div className="row">
        <Who value={who} onChange={setWho} people={people} name={name} all="Anyone" />
        <Search value={q} onChange={setQ} />
      </div>
      <Count shown={shown.length} total={all.length} what="decisions" />
      {shown.length === 0 ? <Empty>{all.length ? 'Nothing matches.' : 'No decisions yet. The CEO decides pitches every day at 13:00 UTC.'}</Empty> : (
        <ul className="records">
          {shown.map(d => {
            const v = verdictOf(d);
            return (
              <li key={d.id}>
                <div className="record-top">
                  {v && <Chip tone={verdictTone(v)}>{v}</Chip>}
                  {d.work_item != null ? <ItemLink id={d.work_item} title={title.get(d.work_item)} /> : <strong>Company-wide</strong>}
                </div>
                {!v && <p className="record-what">{decisionText(d)}</p>}
                <p className="record-why">{d.why}</p>
                <p className="sub"><Person id={d.decided_by} name={name} />, <Time at={d.created_at} timeZone={timeZone} /></p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const STAGE_FILTERS: [string, string, Stage[]][] = [
  ['all', 'Every idea', []], ['open', 'Still moving', ['debate', 'decided', 'plan', 'design', 'build', 'checks']],
  ['released', 'Live', ['released']], ['rejected', 'Rejected', ['rejected']], ['parked', 'Parked', ['parked']], ['broken', 'Release failed', ['broken']],
];

function Ideas({ source, refresh, timeZone, name }: Common) {
  const r = useLoad('h:decisions', () => source.decisions(), refresh);
  const [stage, setStage] = useState('all');
  const [q, setQ] = useState('');
  if (!r.data) return r.error ? <LoadError error={r.error} /> : <Loading what="the idea archive" />;
  const why = verdictsByItem(r.data.decisions);
  const stages = STAGE_FILTERS.find(f => f[0] === stage)![2];
  const all = r.data.items;
  const shown = all.filter(w => (!stages.length || stages.includes(w.stage)) && matches(q, w.title, `#${w.id}`, why.get(w.id)?.why));
  return (
    <section aria-label={TAB_LABEL.ideas}>
      {r.error && <LoadError error={r.error} stale />}
      <p className="note lede">Every pitch, bug and change, including the ideas that were rejected or parked and why. Rejected ideas come back only with new evidence; parked ones wait for the monthly strategy meeting.</p>
      <div className="row">
        <label className="field inline">
          <span>Show</span>
          <select value={stage} onChange={e => setStage(e.target.value)}>
            {STAGE_FILTERS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </label>
        <Search value={q} onChange={setQ} />
      </div>
      <Count shown={shown.length} total={all.length} what="items" />
      {shown.length === 0 ? <Empty>{all.length ? 'Nothing matches.' : 'No ideas yet. Anyone in the company can pitch one at any time.'}</Empty> : (
        <ul className="records">
          {shown.map(w => <IdeaRow key={w.id} w={w} why={why.get(w.id)?.why} by={why.get(w.id)?.decided_by} name={name} timeZone={timeZone} />)}
        </ul>
      )}
    </section>
  );
}

function IdeaRow({ w, why, by, name, timeZone }: { w: WorkItem; why?: string; by?: string; name(id: string): string; timeZone?: string }) {
  return (
    <li>
      <div className="record-top">
        <Chip tone={stageTone(w.stage)}>{STAGE_LABEL[w.stage]}</Chip>
        <ItemLink id={w.id} title={w.title} />
      </div>
      {why && <p className="record-why">{why}{by && <span className="sub">{'Decided by '}<Person id={by} name={name} /></span>}</p>}
      <p className="sub">{`${KIND_LABEL[w.kind]}, pitched by `}<Person id={w.author} name={name} />{', '}<Time at={w.created_at} timeZone={timeZone} /></p>
    </li>
  );
}

function Releases({ source, refresh, timeZone, name }: Common) {
  const r = useLoad('h:releases', () => source.releases(), refresh);
  if (!r.data) return r.error ? <LoadError error={r.error} /> : <Loading what="releases" />;
  const rows = releaseRows(r.data.messages);
  return (
    <section aria-label={TAB_LABEL.releases}>
      {r.error && <LoadError error={r.error} stale />}
      <p className="note lede">Each time the release manager put a change live, and each time a release failed and was undone.</p>
      <Count shown={rows.length} total={rows.length} what="releases and reverts" />
      {rows.length === 0 ? <Empty>Nothing has gone live yet. Releases appear here the moment the release manager ships one.</Empty> : (
        <ul className="records">
          {rows.map(x => (
            <li key={x.id}>
              <div className="record-top">
                <Chip tone={x.tone}>{x.what}</Chip>
                {x.item != null ? <ItemLink id={x.item} title={x.title} /> : <strong>Company-wide</strong>}
              </div>
              <p className="record-why">{x.text}</p>
              <p className="sub"><Person id={x.by} name={name} />, <Time at={x.at} timeZone={timeZone} /></p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Changes({ source, refresh, timeZone, name }: Common) {
  const r = useLoad('h:changes', () => source.changes(), refresh);
  if (!r.data) return r.error ? <LoadError error={r.error} /> : <Loading what="handbook and role changes" />;
  return (
    <section aria-label={TAB_LABEL.changes}>
      {r.error && <LoadError error={r.error} stale />}
      <p className="note lede">
        The chief of staff proposes handbook changes and the HR lead proposes role changes. The CEO approves each one before it takes effect.
        Every edit is also on GitHub: <a href={links.handbookHistory} target="_blank" rel="noopener noreferrer">handbook history</a>,{' '}
        <a href={links.rolesHistory} target="_blank" rel="noopener noreferrer">role history</a>.
      </p>
      {r.data.items.length === 0 ? <Empty>No handbook or role changes proposed yet. They come from the weekly retro and the monthly performance review.</Empty> : (
        <ul className="records">
          {r.data.items.map(w => <IdeaRow key={w.id} w={w} name={name} timeZone={timeZone} />)}
        </ul>
      )}
    </section>
  );
}

function AllShifts({ source, refresh, now, timeZone, name, people }: Common) {
  const [who, setWho] = useState('');
  const r = useLoad(`h:shifts:${who}`, () => source.shifts(0, who || undefined), refresh);
  return (
    <section aria-label={TAB_LABEL.shifts}>
      {r.error && <LoadError error={r.error} stale={!!r.data} />}
      <p className="note lede">Every shift any employee has worked, newest first: what it was for, how it ended, how long it took and what it cost in tokens.</p>
      <div className="row">
        <Who value={who} onChange={setWho} people={people} name={name} all="Everyone" />
      </div>
      {!r.data ? (!r.error && <Loading what="shifts" />) : (
        <Shifts key={who} first={r.data} source={source} now={now} timeZone={timeZone} name={name} employee={who || undefined} showWho={!who} />
      )}
    </section>
  );
}
