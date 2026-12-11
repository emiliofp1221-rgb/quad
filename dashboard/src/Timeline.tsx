import { Fragment } from 'react';
import type { EventRow } from './types';
import { eventText } from './derive';
import { clock } from './format';

interface Props {
  events: EventRow[]; timeZone?: string;
  /** With a name: a card of that employee's recent activity. Without: a bare list, for one shift. */
  name?: string; compact?: boolean;
}

const KIND: Record<string, string> = { tool: 'did', say: 'said', status: 'status', end: 'ended', deny: 'blocked' };

/** Events, marked by shift: an employee's recent activity (newest first), or one shift's steps (in order). */
export function Timeline({ name, events, timeZone, compact }: Props) {
  const list = (
    <ol className={compact ? 'evs compact' : 'evs'}>
      {events.map((e, i) => (
        <Fragment key={e.id}>
          {!compact && (i === 0 || events[i - 1].shift !== e.shift) && <li className="shift-mark">Shift {e.shift}</li>}
          <li className="ev">
            <time dateTime={e.at}>{clock(e.at, timeZone)}</time>
            <span className={`kind ${e.kind}`}>{KIND[e.kind] ?? e.kind}</span>
            <span>{eventText(e)}</span>
          </li>
        </Fragment>
      ))}
    </ol>
  );
  if (compact) return list;
  return (
    <section className="card timeline" aria-labelledby="timeline">
      <h3 id="timeline">{`${name}: recent activity`}</h3>
      <p className="sub">Live: new steps appear as they happen, newest first.</p>
      {events.length === 0 ? <p className="empty">Nothing recorded yet.</p> : list}
    </section>
  );
}
