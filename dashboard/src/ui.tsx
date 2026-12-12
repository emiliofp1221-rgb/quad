/** The design system's pieces. Every page builds from these and the tokens in styles.css. */
import { useEffect, useState, type ReactNode } from 'react';
import { href } from './route';
import type { Tone } from './story';
import { when } from './format';

export type { Tone };

/** A status: a coloured dot and a word. Colour never stands alone. */
export const Chip = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span className="chip" data-tone={tone}><span className="chip-dot" aria-hidden="true" />{children}</span>
);

/** An employee's name, linking to their profile. */
export const Person = ({ id, name }: { id: string; name(id: string): string }) =>
  id === 'engine' || id === 'owner' ? <>{id === 'engine' ? 'The engine' : 'You'}</> : <a href={href.employee(id)}>{name(id)}</a>;

/** "#12 Counselor invites", linking to its story. */
export const ItemLink = ({ id, title }: { id: number; title?: string | null }) => (
  <a href={href.item(id)}><span className="num">{`#${id}`}</span>{title ? ` ${title}` : ''}</a>
);

export const Time = ({ at, timeZone }: { at: string; timeZone?: string }) => <time dateTime={at}>{when(at, timeZone)}</time>;

/** Where this page sits: Home / History / … The last crumb is the page itself. */
export function Crumbs({ trail }: { trail: [string, string?][] }) {
  return (
    <nav aria-label="You are here" className="crumbs">
      <ol>
        {trail.map(([label, to], i) => (
          <li key={i}>{to ? <a href={to}>{label}</a> : <span aria-current="page">{label}</span>}</li>
        ))}
      </ol>
    </nav>
  );
}

/** A titled block of the page. `meta` sits at the right of the title: a count, a time, a link. */
export function Panel({ id, title, meta, className, children }: { id: string; title: string; meta?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={className ? `panel ${className}` : 'panel'} aria-labelledby={id}>
      <header className="panel-head">
        <h2 id={id}>{title}</h2>
        {meta != null && <div className="panel-meta">{meta}</div>}
      </header>
      <div className="panel-body">{children}</div>
    </section>
  );
}

/** One headline number: a label, the figure in tabular mono, and a line under it. */
export const Figure = ({ label, value, sub, tone }: { label: string; value: string; sub?: ReactNode; tone?: Tone }) => (
  <div className="fig" data-tone={tone}>
    <span className="fig-label">{label}</span>
    <span className="fig-value">{value}</span>
    {sub != null && <span className="fig-sub">{sub}</span>}
  </div>
);

/** A bar from 0 to 100%, with an optional cap marker. `label` is what a screen reader hears. */
export function Meter({ value, cap, label, tone = 'info' }: { value: number | null; cap?: number; label: string; tone?: Tone }) {
  const pct = (f: number) => `${Math.min(100, Math.max(0, f * 100))}%`;
  return (
    <div className="meter" role="img" aria-label={label} data-tone={tone}>
      <span className="meter-fill" style={{ width: pct(value ?? 0) }} />
      {cap != null && <span className="meter-cap" style={{ left: pct(cap) }} />}
    </div>
  );
}

/** A small line chart of `values`, oldest first, scaled to its own maximum. */
export function Sparkline({ values, label, width = 120, height = 28 }: { values: number[]; label: string; width?: number; height?: number }) {
  const top = Math.max(...values, 0);
  const n = values.length;
  const pts = values.map((v, i) => [n > 1 ? (i / (n - 1)) * width : width / 2, height - 2 - (top > 0 ? (v / top) * (height - 4) : 0)] as const);
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={label} preserveAspectRatio="none">
      {n > 0 && <polygon className="spark-area" points={`0,${height} ${line} ${width},${height}`} />}
      {n > 0 && <polyline className="spark-line" points={line} />}
      {n > 0 && <circle className="spark-dot" cx={pts[n - 1][0]} cy={pts[n - 1][1]} r="2" />}
    </svg>
  );
}

export interface Col { label: string; num?: boolean; /** Left out of the stacked phone layout's labels (the row's title). */ main?: boolean }
export interface Row { key: string | number; cells: ReactNode[]; tone?: Tone }

/**
 * A data table. On a phone each row becomes a card: the first cell as its title, every other cell under its label,
 * so nothing scrolls sideways.
 */
export function Table({ cols, rows, caption, empty, className }: { cols: Col[]; rows: Row[]; caption?: string; empty?: ReactNode; className?: string }) {
  if (!rows.length && empty != null) return <Empty>{empty}</Empty>;
  return (
    <table className={className ? `tbl ${className}` : 'tbl'}>
      {caption && <caption>{caption}</caption>}
      <thead><tr>{cols.map((c, i) => <th key={i} scope="col" className={c.num ? 'n' : undefined}>{c.label}</th>)}</tr></thead>
      <tbody>
        {rows.map(r => (
          <tr key={r.key} data-tone={r.tone}>
            {r.cells.map((cell, i) => i === 0
              ? <th key={i} scope="row">{cell}</th>
              : <td key={i} className={cols[i]?.num ? 'n' : undefined} data-label={cols[i]?.label}>{cell}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Grey bars in the shape of what is coming. */
export const Loading = ({ what }: { what: string }) => (
  <div className="loading" role="status" aria-live="polite">
    <span className="visually-hidden">{`Loading ${what}…`}</span>
    <span className="bone" /><span className="bone short" /><span className="bone" />
  </div>
);

/** A failed read. With data still on screen it says it is showing the last copy. */
export const LoadError = ({ error, stale }: { error: string; stale?: boolean }) => (
  <p className="banner" data-tone="bad" role="alert">
    {stale ? `The notebook did not answer (${error}). This is what it showed last.` : `This could not be loaded: ${error}. It tries again with the next update.`}
  </p>
);

/** What an empty part of a page means, and what will fill it. */
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty" role="status">{children}</p>;

/** Runs one write at a time and keeps its result or error to show. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = async (f: () => Promise<string | void>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const msg = await f();
      if (msg) setDone(msg);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, done, run, clear: () => { setError(null); setDone(null); } };
}

/** The outcome of a write, read out when it changes. */
export const Result = ({ a }: { a: { error: string | null; done: string | null } }) => (
  <>
    {a.error && <p className="result" data-tone="bad" role="alert">{a.error}</p>}
    {a.done && <p className="result" data-tone="ok" role="status">{a.done}</p>}
  </>
);

/* ---------- Theme ---------- */

export type ThemeChoice = 'system' | 'light' | 'dark';
const THEME_KEY = 'quad.theme';
const NEXT: Record<ThemeChoice, ThemeChoice> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_LABEL: Record<ThemeChoice, string> = { system: 'Theme: system', light: 'Theme: light', dark: 'Theme: dark' };

export function readTheme(): ThemeChoice {
  try {
    const v = globalThis.localStorage?.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch { return 'system'; }
}

/** Sets data-theme on <html> ('light' or 'dark'), or removes it to follow the system setting. */
export function applyTheme(t: ThemeChoice) {
  if (typeof document === 'undefined') return;
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

/** Cycles system → light → dark, remembered in this browser. */
export function ThemeToggle() {
  const [t, setT] = useState<ThemeChoice>('system');
  useEffect(() => setT(readTheme()), []);
  const next = () => {
    const v = NEXT[t];
    setT(v);
    applyTheme(v);
    try { if (v === 'system') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, v); } catch { /* private mode */ }
  };
  return <button type="button" className="btn ghost" onClick={next} title="Change the colour theme">{THEME_LABEL[t]}</button>;
}

/** A number kept in this browser (the last visit, the last alert dismissed). */
export function useStored(key: string, fallback: number): [number, (v: number) => void] {
  const [v, setV] = useState(fallback);
  useEffect(() => {
    try { const s = Number(localStorage.getItem(key)); if (Number.isFinite(s) && s > 0) setV(s); } catch { /* none */ }
  }, [key]);
  const set = (n: number) => { setV(n); try { localStorage.setItem(key, String(n)); } catch { /* none */ } };
  return [v, set];
}
