import { useEffect, useState } from 'react';
import type { Settings, UsageRow } from './types';
import { boostActive, effectiveCap, liveWindows } from './usage';
import { BOOST_CHOICES, CAP_CHOICES, type Actions } from './actions';
import { windowLabel } from './derive';
import { pct, when } from './format';

/** Runs one control at a time and keeps its error to show. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function PauseButton({ paused, actions }: { paused: boolean; actions: Actions }) {
  const a = useAction();
  return (
    <>
      <button type="button" className="ghost" disabled={a.busy} onClick={() => void a.run(() => actions.setPaused(!paused))}>
        {paused ? 'Resume company' : 'Pause company'}
      </button>
      {a.error && <span className="error" role="alert">{a.error}</span>}
    </>
  );
}

interface LimitsProps { settings: Settings; usage: UsageRow[]; now: Date; timeZone?: string; actions: Actions }

/** Live usage against the cap, and the cap and boost controls. */
export function Limits({ settings: s, usage, now, timeZone, actions }: LimitsProps) {
  const a = useAction();
  const cap = effectiveCap(s, now);
  const boosted = boostActive(s, now);
  const windows = liveWindows(now, s, usage);
  const current = Math.round(s.usage_cap * 100);
  const [capPick, setCapPick] = useState(current);
  const [boostPick, setBoostPick] = useState(75);
  useEffect(() => setCapPick(current), [current]);
  const caps = [...new Set([...CAP_CHOICES, current])].sort((x, y) => x - y);
  return (
    <section aria-labelledby="limits">
      <h2 id="limits">Usage and limits</h2>
      <div className="card limits">
        <p>
          New shifts start only while every window is under <strong>{pct(cap)}</strong>
          {boosted ? `: boosted until ${when(s.boost_until!, timeZone)}, normally ${pct(s.usage_cap)}.` : '.'}
        </p>
        {windows.length === 0 ? (
          <p className="sub">No usage reported yet. The first shift reports it.</p>
        ) : windows.map(w => (
          <div className="window" key={w.type}>
            <span>{windowLabel(w.type)}</span>
            <div className="meter" role="img" aria-label={`${w.util == null ? 'Unknown' : pct(w.util)} used, against a cap of ${pct(cap)}`}>
              <span className="fill" style={{ width: `${Math.min(100, (w.util ?? 0) * 100)}%` }} />
              <span className="cap-mark" style={{ left: `${Math.min(100, cap * 100)}%` }} />
            </div>
            <span className="num">
              {w.util == null ? '–' : pct(w.util)}
              {w.status === 'rejected' && <strong className="error"> limit reached</strong>}
              <span className="sub">{`resets ${when(w.until, timeZone)}`}</span>
            </span>
          </div>
        ))}
        <div className="controls">
          <label className="control">
            Usage cap
            <select value={capPick} onChange={e => setCapPick(Number(e.target.value))}>
              {caps.map(c => <option key={c} value={c}>{c}%</option>)}
            </select>
          </label>
          <button type="button" className="plain" disabled={a.busy || capPick === current} onClick={() => void a.run(() => actions.setCap(capPick))}>
            Set cap
          </button>
          {boosted ? (
            <button type="button" className="plain" disabled={a.busy} onClick={() => void a.run(() => actions.endBoost())}>End boost</button>
          ) : (
            <>
              <label className="control">
                Boost to
                <select value={boostPick} onChange={e => setBoostPick(Number(e.target.value))}>
                  {BOOST_CHOICES.map(c => <option key={c} value={c}>{c}%</option>)}
                </select>
              </label>
              <button type="button" className="primary" disabled={a.busy} onClick={() => void a.run(() => actions.boost(boostPick))}>
                Boost until the weekly reset
              </button>
            </>
          )}
        </div>
        {a.error && <p className="error" role="alert">{a.error}</p>}
      </div>
    </section>
  );
}
