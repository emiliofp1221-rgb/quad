import { useState } from 'react';
import type { EventRow, Shift } from './types';
import { eventText } from './derive';
import { eventWho } from './overview';
import { hms } from './format';
import { href } from './route';
import { Empty } from './ui';

export const KIND: Record<string, string> = { tool: 'tool', say: 'said', status: 'status', end: 'end', deny: 'denied' };

/** The company's events as they happen, newest first, in monospace; filterable by person. */
export function LiveLog({ events, shifts, people, name, timeZone, limit = 120 }: {
  events: EventRow[]; shifts: Shift[]; people: { id: string; name: string }[]; name(id: string): string; timeZone?: string; limit?: number;
}) {
  const [who, setWho] = useState('');
  const rows = events.map(e => ({ e, who: eventWho(e, shifts) })).filter(r => !who || r.who === who).slice(0, limit);
  return (
    <div className="stack">
      <div className="row">
        <label className="field inline">
          <span>Show</span>
          <select value={who} onChange={e => setWho(e.target.value)}>
            <option value="">Everyone</option>
            {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <span className="note num">{`${rows.length} of ${events.length} events`}</span>
      </div>
      {rows.length === 0 ? <Empty>{events.length ? 'Nothing from this person in the log yet.' : 'No events yet. Every step a shift takes appears here as it happens.'}</Empty> : (
        <ol className="log" aria-label="Events, newest first">
          {rows.map(({ e, who: w }) => (
            <li key={e.id} className="log-line" data-kind={e.kind}>
              <time className="log-t" dateTime={e.at}>{hms(e.at, timeZone)}</time>
              <span className="log-who">{w ? <a href={href.employee(w)}>{name(w)}</a> : `shift ${e.shift}`}</span>
              <span className="log-k">{KIND[e.kind] ?? e.kind}</span>
              <span className="log-x">{e.kind === 'tool' ? <><b>{e.tool}</b>{e.target ? ` ${e.target}` : ''}</> : eventText(e)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
