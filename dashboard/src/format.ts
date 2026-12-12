/** Display formats. Times use the viewer's time zone unless one is given (tests pass 'UTC'). */
const parts = (d: Date, o: Intl.DateTimeFormatOptions, timeZone?: string) =>
  Object.fromEntries(new Intl.DateTimeFormat('en-US', { ...o, timeZone }).formatToParts(d).map(p => [p.type, p.value])) as Record<string, string>;

/** "Thu 17 Dec, 6:00 pm" */
export function when(d: Date | string, timeZone?: string): string {
  const p = parts(new Date(d), { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }, timeZone);
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} ${p.dayPeriod.toLowerCase()}`;
}

/** "1:56 pm" */
export function clock(d: Date | string, timeZone?: string): string {
  const p = parts(new Date(d), { hour: 'numeric', minute: '2-digit', hour12: true }, timeZone);
  return `${p.hour}:${p.minute} ${p.dayPeriod.toLowerCase()}`;
}

/** A UTC day from the usage report: "2026-12-09" → "Wed 9 Dec". */
export function day(iso: string): string {
  const p = parts(new Date(`${iso}T12:00:00Z`), { weekday: 'short', day: 'numeric', month: 'short' }, 'UTC');
  return `${p.weekday} ${p.day} ${p.month}`;
}

export const pct = (f: number) => `${Math.round(f * 100)}%`;

/** 950 → "950", 310000 → "310k", 1240000 → "1.2M" */
export function tokens(n: number): string {
  if (n >= 999_500) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

/** How long since an ISO start, "1:20"; "–" without one. */
export function elapsed(from: string | null, now: Date): string {
  if (!from) return '–';
  const m = Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** "13:55" (24-hour), for timelines and the log. */
export function hm(d: Date | string, timeZone?: string): string {
  const p = parts(new Date(d), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, timeZone);
  return `${p.hour}:${p.minute}`;
}

/** "13:55:02" (24-hour), for the live log. */
export function hms(d: Date | string, timeZone?: string): string {
  const p = parts(new Date(d), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }, timeZone);
  return `${p.hour}:${p.minute}:${p.second}`;
}

/** A length of time in words: "45 s", "12 min", "2 h 5 min", "3 d 4 h". */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

/** "4 min ago", or "in 12 min" for a time still to come; "just now" within a minute either way. */
export function ago(d: Date | string, now: Date): string {
  const ms = now.getTime() - new Date(d).getTime();
  if (Math.abs(ms) < 60_000) return 'just now';
  return ms > 0 ? `${span(ms)} ago` : `in ${span(-ms)}`;
}

/** Dollars: "$0.42", "$12.30", "$1,240". */
export function usd(n: number): string {
  if (Math.abs(n) >= 1000) return `$${Math.round(n).toLocaleString('en-US')}`;
  return `$${n.toFixed(2)}`;
}

/** The UTC day of a time, "2026-12-10" (the usage and cost reports count UTC days). */
export const utcDay = (d: Date) => d.toISOString().slice(0, 10);
