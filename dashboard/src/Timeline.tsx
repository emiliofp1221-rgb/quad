import { Fragment } from 'react';
import type { EventRow } from './types';
import { eventText } from './derive';
import { hms } from './format';
import { KIND } from './LiveLog';
import { Empty, Panel } from './ui';

interface Props {
  events: EventRow[]; timeZone?: string;
  /** With a name: a panel of that employee's recent activity. Without: a bare list, for one shift. */
  name?: string; compact?: boolean;
}

/** Events, marked by shift: an employee's recent activity (newest first), or one shift's steps (in order). */
export function Timeline({ name, events, timeZone, compact }: Props) {
  const list = (
    <ol className={compact ? 'log solo compact' : 'log solo'}>
      {events.map((e, i) => (
        <Fragment key={e.id}>
          {!compact && (i === 0 || events[i - 1].shift !== e.shift) && <li className="log-mark">{`Shift ${e.shift}`}</li>}
          <li className="log-line" data-kind={e.kind}>
            <time className="log-t" dateTime={e.at}>{hms(e.at, timeZone)}</time>
            <span className="log-k">{KIND[e.kind] ?? e.kind}</span>
            <span className="log-x">{eventText(e)}</span>
          </li>
        </Fragment>
      ))}
    </ol>
  );
  if (compact) return list;
  return (
    <Panel id="activity" title={`${name}: recent activity`} meta={<span className="live-tag"><span className="pulse" aria-hidden="true" />live</span>}>
      {events.length === 0 ? <Empty>Nothing recorded yet.</Empty> : list}
    </Panel>
  );
}
