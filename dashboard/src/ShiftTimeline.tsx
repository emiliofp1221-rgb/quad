import { useState } from 'react';
import type { Bar, TimelineRow } from './overview';
import { timelineTicks } from './overview';
import { hm, tokens, usd } from './format';
import { href } from './route';
import { Chip, Empty } from './ui';

const TONE_WORD = { ok: 'finished', warn: 'stopped early', bad: 'failed', info: 'working now', off: 'other' } as const;

/** What one bar stands for, in words (its accessible name and the readout). */
export function barText(b: Bar, name: string, timeZone?: string): string {
  return [
    `${name}: ${b.job}`, b.item != null ? `#${b.item}` : null,
    `${hm(b.start, timeZone)}–${b.end ? hm(b.end, timeZone) : 'now'} (${b.duration})`,
    b.outcome, `${tokens(b.tokens)} tokens`, b.cost ? usd(b.cost) : null,
  ].filter(Boolean).join(' · ');
}

/** The last 24 hours of shifts: one row per employee who worked, a bar per shift coloured by how it ended. */
export function ShiftTimeline({ rows, now, timeZone }: { rows: TimelineRow[]; now: Date; timeZone?: string }) {
  const [sel, setSel] = useState<{ bar: Bar; name: string } | null>(null);
  if (!rows.length) return <Empty>No shifts in the last 24 hours.</Empty>;
  const ticks = timelineTicks(now);
  const shown = sel ?? (() => {
    const live = rows.flatMap(r => r.bars.filter(b => b.live).map(bar => ({ bar, name: r.name })));
    return live.sort((a, b) => Date.parse(b.bar.start) - Date.parse(a.bar.start))[0] ?? null;
  })();
  return (
    <div className="tl">
      <div className="tl-axis" aria-hidden="true">
        <span className="tl-name" />
        <span className="tl-track">
          {ticks.map(t => <span key={t.left} className="tl-tick" style={{ left: `${t.left}%` }}>{t.left === 100 ? 'now' : hm(t.at, timeZone)}</span>)}
        </span>
      </div>
      <ul className="tl-rows">
        {rows.map(r => (
          <li key={r.employee} className="tl-row">
            <a className="tl-name" href={href.employee(r.employee)}>
              <span className="tl-who">{r.name}</span>
              <span className="tl-sum num">{`${r.shifts} · ${tokens(r.tokens)}`}</span>
            </a>
            <span className="tl-track">
              {ticks.map(t => <span key={t.left} className="tl-grid" style={{ left: `${t.left}%` }} aria-hidden="true" />)}
              {r.bars.map(b => (
                <button key={b.id} type="button" className={b.live ? 'tl-bar live' : 'tl-bar'} data-tone={b.tone}
                  style={{ left: `${b.left}%`, width: `${b.width}%` }} aria-label={barText(b, r.name, timeZone)}
                  aria-pressed={sel?.bar.id === b.id}
                  onMouseEnter={() => setSel({ bar: b, name: r.name })} onFocus={() => setSel({ bar: b, name: r.name })}
                  onClick={() => setSel({ bar: b, name: r.name })} />
              ))}
            </span>
          </li>
        ))}
      </ul>
      <div className="tl-foot">
        <p className="tl-readout" aria-live="polite">
          {shown ? (
            <>
              <Chip tone={shown.bar.tone}>{shown.bar.outcome}</Chip>{' '}
              <span>{barText(shown.bar, shown.name, timeZone).replace(`${shown.name}: `, `${shown.name} · `)}</span>
              {shown.bar.item != null && <>{' '}<a href={href.item(shown.bar.item)}>Open item</a></>}
            </>
          ) : 'Point at or tab to a bar for its details.'}
        </p>
        <ul className="legend" aria-label="Colours">
          {(['ok', 'info', 'warn', 'bad'] as const).map(t => <li key={t}><span className="sw" data-tone={t} aria-hidden="true" />{TONE_WORD[t]}</li>)}
        </ul>
      </div>
    </div>
  );
}
