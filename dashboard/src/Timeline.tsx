import { Fragment, useEffect, useRef } from 'react';
import type { EventRow } from './types';
import { eventText } from './derive';
import { clock } from './format';

interface Props { name: string; events: EventRow[]; timeZone?: string; onClose(): void }

/** One employee's recent events, newest first, marked by shift. */
export function Timeline({ name, events, timeZone, onClose }: Props) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [name]);
  return (
    <section ref={ref} className="card timeline" aria-labelledby="timeline">
      <div className="split">
        <h2 id="timeline">{name}: recent activity</h2>
        <button type="button" className="plain" onClick={onClose}>Close</button>
      </div>
      {events.length === 0 ? <p className="sub">Nothing recorded yet.</p> : (
        <ol>
          {events.map((e, i) => (
            <Fragment key={e.id}>
              {(i === 0 || events[i - 1].shift !== e.shift) && <li className="shift-mark">Shift {e.shift}</li>}
              <li className="ev">
                <time dateTime={e.at}>{clock(e.at, timeZone)}</time>
                <span className={`kind ${e.kind}`}>{e.kind}</span>
                <span>{eventText(e)}</span>
              </li>
            </Fragment>
          ))}
        </ol>
      )}
    </section>
  );
}
