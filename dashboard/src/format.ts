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
