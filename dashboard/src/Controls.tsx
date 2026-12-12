/** The owner's controls: limits, pause, concurrency, the focus line, filing, notes, routines and "do this next". */
import { useEffect, useId, useState, type FormEvent } from 'react';
import type { Settings, UsageRow } from './types';
import { boostActive, effectiveCap, liveWindows } from './usage';
import {
  BOOST_CHOICES, CAP_CHOICES, CONCURRENCY_CHOICES, LIMITS, SIZES, checkFile, checkFocus, checkNote, type Actions, type FileRequest, type Size,
} from './actions';
import { windowLabel } from './derive';
import { pct, when } from './format';
import { href } from './route';
import { Meter, Result, useAction } from './ui';

/** Usage windows against the cap, and the cap and boost controls. */
export function Limits({ settings: s, usage, now, timeZone, actions }: { settings: Settings; usage: UsageRow[]; now: Date; timeZone?: string; actions: Actions }) {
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
    <div className="stack">
      <p className="note">
        New shifts start only while every window is under <strong className="num">{pct(cap)}</strong>
        {boosted ? `: boosted until ${when(s.boost_until!, timeZone)}, normally ${pct(s.usage_cap)}.` : '.'}
      </p>
      {windows.length === 0 ? <p className="empty" role="status">No usage reported yet. The first shift reports it.</p> : (
        <ul className="windows">
          {windows.map(w => {
            const over = w.status === 'rejected' || (w.util ?? 0) >= cap;
            return (
              <li key={w.type}>
                <span className="w-name">{windowLabel(w.type)}</span>
                <Meter value={w.util} cap={cap} tone={over ? 'bad' : (w.util ?? 0) >= cap * 0.8 ? 'warn' : 'info'}
                  label={`${w.util == null ? 'Unknown' : pct(w.util)} used, against a cap of ${pct(cap)}`} />
                <span className="w-num num">{w.util == null ? '–' : pct(w.util)}</span>
                <span className="w-sub">{w.status === 'rejected' ? <strong className="tone-bad">Limit reached. </strong> : null}{`Resets ${when(w.until, timeZone)}`}</span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="row">
        <label className="field inline">
          <span>Usage cap</span>
          <select value={capPick} onChange={e => setCapPick(Number(e.target.value))}>
            {caps.map(c => <option key={c} value={c}>{c}%</option>)}
          </select>
        </label>
        <button type="button" className="btn" disabled={a.busy || capPick === current}
          onClick={() => void a.run(async () => { await actions.setCap(capPick); return `Cap set to ${capPick}%.`; })}>Set cap</button>
        {boosted ? (
          <button type="button" className="btn" disabled={a.busy} onClick={() => void a.run(async () => { await actions.endBoost(); return 'Boost ended.'; })}>End boost</button>
        ) : (
          <>
            <label className="field inline">
              <span>Boost to</span>
              <select value={boostPick} onChange={e => setBoostPick(Number(e.target.value))}>
                {BOOST_CHOICES.map(c => <option key={c} value={c}>{c}%</option>)}
              </select>
            </label>
            <button type="button" className="btn" disabled={a.busy}
              onClick={() => void a.run(async () => { const u = await actions.boost(boostPick); return `Boosted to ${boostPick}% until ${when(u, timeZone)}.`; })}>
              Boost until the weekly reset
            </button>
          </>
        )}
      </div>
      <Result a={a} />
    </div>
  );
}

/** Pause or resume. Pausing asks first, in place. */
export function PauseControl({ paused, actions }: { paused: boolean; actions: Actions }) {
  const a = useAction();
  const [asking, setAsking] = useState(false);
  if (paused) return (
    <div className="stack">
      <div className="row">
        <button type="button" className="btn primary" disabled={a.busy}
          onClick={() => void a.run(async () => { await actions.setPaused(false); return 'Resumed. New shifts start at the next dispatch.'; })}>Resume company</button>
      </div>
      <Result a={a} />
    </div>
  );
  return (
    <div className="stack">
      {asking ? (
        <div className="confirm" role="group" aria-label="Confirm pause">
          <p>Pause the company? Running shifts finish; no new shift starts until you resume.</p>
          <div className="row">
            <button type="button" className="btn danger" disabled={a.busy}
              onClick={() => void a.run(async () => { await actions.setPaused(true); setAsking(false); return 'Paused. No new shifts will start.'; })}>Pause now</button>
            <button type="button" className="btn" onClick={() => setAsking(false)}>Keep running</button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="btn" onClick={() => { a.clear(); setAsking(true); }}>Pause company…</button>
        </div>
      )}
      <Result a={a} />
    </div>
  );
}

/** How many shifts may run at once (settings.max_concurrent). */
export function Concurrency({ value, actions }: { value: number; actions: Actions }) {
  const a = useAction();
  const [pick, setPick] = useState(value);
  useEffect(() => setPick(value), [value]);
  return (
    <div className="stack">
      <div className="row">
        <label className="field inline">
          <span>Shifts at once</span>
          <select value={pick} onChange={e => setPick(Number(e.target.value))}>
            {CONCURRENCY_CHOICES.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <button type="button" className="btn" disabled={a.busy || pick === value}
          onClick={() => void a.run(async () => { await actions.setMaxConcurrent(pick); return `Up to ${pick} shifts at once.`; })}>Set</button>
      </div>
      <Result a={a} />
    </div>
  );
}

/** The owner's focus line: what the company should lean towards. Employees read it with the roadmap. */
export function FocusEditor({ value, actions }: { value: string; actions: Actions }) {
  const a = useAction();
  const id = useId();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const bad = checkFocus(text);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await actions.setFocus(text); return text.trim() ? 'Focus saved. Employees see it from their next shift.' : 'Focus cleared.'; });
  };
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <label className="field" htmlFor={id}>
        <span>Your focus for the company <span className="count num">{`${text.trim().length}/${LIMITS.focus}`}</span></span>
        <input id={id} type="text" value={text} maxLength={LIMITS.focus + 50} placeholder="For example: counselors first; no new data we must keep correct"
          aria-invalid={!!bad} onChange={e => setText(e.target.value)} />
      </label>
      {bad && <p className="field-error" role="alert">{bad}</p>}
      <div className="row">
        <button type="submit" className="btn primary" disabled={a.busy || !!bad || text.trim() === value.trim()}>Save focus</button>
        {value && <button type="button" className="btn" disabled={a.busy} onClick={() => { setText(''); void a.run(async () => { await actions.setFocus(''); return 'Focus cleared.'; }); }}>Clear</button>}
      </div>
      <Result a={a} />
    </form>
  );
}

const SIZE_TEXT: Record<Size, string> = { small: 'Small (under a day)', medium: 'Medium (a few days)', large: 'Large (to be split up)' };

/** "Tell the company": file an idea or a bug, weighed like anyone's. */
export function Composer({ actions }: { actions: Actions }) {
  const a = useAction();
  const uid = useId();
  const [r, setR] = useState<FileRequest>({ kind: 'idea', title: '', body: '', size: 'medium', touchesData: false, changesScreens: true });
  const [tried, setTried] = useState(false);
  const [filed, setFiled] = useState<number | null>(null);
  const errors = checkFile(r);
  const set = (p: Partial<FileRequest>) => { setR(v => ({ ...v, ...p })); setFiled(null); a.clear(); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.keys(errors).length) return;
    void a.run(async () => {
      const n = await actions.file(r);
      setFiled(n);
      setTried(false);
      setR(v => ({ ...v, title: '', body: '', touchesData: false, changesScreens: true }));
    });
  };
  const show = (k: keyof typeof errors) => (tried ? errors[k] : undefined);
  return (
    <form className="stack compose" onSubmit={submit} noValidate>
      <fieldset className="seg">
        <legend>What is it?</legend>
        {(['idea', 'bug'] as const).map(k => (
          <label key={k} className={r.kind === k ? 'seg-opt on' : 'seg-opt'}>
            <input type="radio" name={`${uid}-kind`} value={k} checked={r.kind === k} onChange={() => set({ kind: k })} />
            {k === 'idea' ? 'An idea' : 'A bug'}
          </label>
        ))}
      </fieldset>
      <label className="field" htmlFor={`${uid}-t`}>
        <span>Title <span className="count num">{`${r.title.trim().length}/${LIMITS.title[1]}`}</span></span>
        <input id={`${uid}-t`} type="text" value={r.title} aria-invalid={!!show('title')} aria-describedby={show('title') ? `${uid}-te` : undefined}
          placeholder={r.kind === 'idea' ? 'Counselors can invite a whole class' : 'Sign-in email lands in spam'} onChange={e => set({ title: e.target.value })} />
      </label>
      {show('title') && <p id={`${uid}-te`} className="field-error" role="alert">{show('title')}</p>}
      <label className="field" htmlFor={`${uid}-b`}>
        <span>Description <span className="count num">{`${r.body.trim().length}/${LIMITS.body[1]}`}</span></span>
        <textarea id={`${uid}-b`} rows={4} value={r.body} aria-invalid={!!show('body')} aria-describedby={show('body') ? `${uid}-be` : undefined}
          placeholder={r.kind === 'idea' ? 'The problem, who it helps, and what makes you think so.' : 'What happened, where, and what you expected.'}
          onChange={e => set({ body: e.target.value })} />
      </label>
      {show('body') && <p id={`${uid}-be`} className="field-error" role="alert">{show('body')}</p>}
      <div className="row">
        <label className="field inline">
          <span>Rough size</span>
          <select value={r.size} onChange={e => set({ size: e.target.value as Size })}>
            {SIZES.map(s => <option key={s} value={s}>{SIZE_TEXT[s]}</option>)}
          </select>
        </label>
      </div>
      <label className="check"><input type="checkbox" checked={r.touchesData} onChange={e => set({ touchesData: e.target.checked })} />Involves people’s data or accounts</label>
      {r.kind === 'idea' && (
        <label className="check"><input type="checkbox" checked={r.changesScreens ?? true} onChange={e => set({ changesScreens: e.target.checked })} />Changes something people see</label>
      )}
      <p className="note">{r.kind === 'idea'
        ? 'It goes to a debate like any pitch: the devil’s advocate argues against it and the CEO decides. Nobody will ask you anything back.'
        : 'The product manager triages it like any bug report. Nobody will ask you anything back.'}</p>
      <div className="row">
        <button type="submit" className="btn primary" disabled={a.busy}>{a.busy ? 'Sending…' : r.kind === 'idea' ? 'Pitch the idea' : 'Report the bug'}</button>
      </div>
      {a.error && <p className="result" data-tone="bad" role="alert">{a.error}</p>}
      {filed != null && <p className="result" data-tone="ok" role="status">Filed as <a href={href.item(filed)}><span className="num">{`#${filed}`}</span></a>. The engine starts its {r.kind === 'idea' ? 'debate' : 'triage'} at the next dispatch.</p>}
    </form>
  );
}

/** The owner's note on one work item. */
export function NoteBox({ item, actions, onPosted }: { item: number; actions: Actions; onPosted?(): void }) {
  const a = useAction();
  const id = useId();
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const bad = checkNote(text);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (bad) return;
    void a.run(async () => { await actions.post(item, text); setText(''); setTried(false); onPosted?.(); return 'Posted. It is in the thread, and in this item’s next briefings.'; });
  };
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <label className="field" htmlFor={id}>
        <span>Add a note <span className="count num">{`${text.trim().length}/${LIMITS.note[1]}`}</span></span>
        <textarea id={id} rows={3} value={text} aria-invalid={tried && !!bad} placeholder="Weighed on its merits, like anyone’s note."
          onChange={e => { setText(e.target.value); a.clear(); }} />
      </label>
      {tried && bad && <p className="field-error" role="alert">{bad}</p>}
      <div className="row"><button type="submit" className="btn primary" disabled={a.busy}>{a.busy ? 'Posting…' : 'Post note'}</button></div>
      <Result a={a} />
    </form>
  );
}

/** Queue one run of a routine now. */
export function RunRoutine({ role, name, actions, label }: { role: string; name: string; actions: Actions; label: string }) {
  const a = useAction();
  return (
    <span className="inline-action">
      <button type="button" className="btn small" disabled={a.busy} aria-label={`Run ${label} now`}
        onClick={() => void a.run(async () => { const j = await actions.runRoutine(role, name); return `Queued as job #${j}.`; })}>Run now</button>
      <Result a={a} />
    </span>
  );
}

/** Move an item's queued jobs to the front of the queue. */
export function DoNext({ item, queued, actions }: { item: number; queued: number; actions: Actions }) {
  const a = useAction();
  return (
    <div className="stack">
      <div className="row">
        <button type="button" className="btn" disabled={a.busy || queued === 0}
          onClick={() => void a.run(async () => { await actions.doNext(item); return 'Moved to the front of the queue (behind releases).'; })}>Do this next</button>
        <span className="note">{queued === 0 ? 'Nothing is queued for this item right now.' : `${queued} job${queued === 1 ? '' : 's'} queued for it.`}</span>
      </div>
      <Result a={a} />
    </div>
  );
}
