/** Join class names, skipping falsy values. */
export function cls(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

/* Deterministic avatar colors drawn from the brand accents.
   Each carries white initials at 4.5:1 or more (#108): clay-550, sun-750. */
const AVATAR_COLORS = ['#1f5e47', '#c04826', '#8c6004', '#1c5c88', '#7d5a78', '#5f5949']

export function avatarColor(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

/* ---------- Dates ----------
   Deadline dates are stored as date-only strings (YYYY-MM-DD) and treated
   in the viewer's local zone. Timestamps are ISO strings from Postgres. */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function parseDateOnly(d: string): Date {
  const [y, m, day] = d.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, day)
}

export function toDateOnly(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function fmtDate(d: string | null | undefined, withYear = true): string {
  if (!d) return '—'
  const dt = parseDateOnly(d)
  return `${MONTHS[dt.getMonth()]} ${dt.getDate()}${withYear ? `, ${dt.getFullYear()}` : ''}`
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "Fri Jan 1": weekday, month and day of a date-only string, in local time. */
export function fmtDayDate(d: string): string {
  return `${WEEKDAYS[parseDateOnly(d).getDay()]} ${fmtDate(d, false)}`
}

export function daysUntil(d: string): number {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((parseDateOnly(d).getTime() - today.getTime()) / 86_400_000)
}

/** "in 3 days", "today", "2 days ago" — for deadline framing. */
export function fmtDaysUntil(d: string): string {
  const n = daysUntil(d)
  if (n === 0) return 'today'
  if (n === 1) return 'tomorrow'
  if (n > 1) return `in ${n} days`
  if (n === -1) return 'yesterday'
  return `${-n} days ago`
}

/** Relative timestamp for feeds: "just now", "4m", "3h", "2d", then date. */
export function fmtAgo(iso: string): string {
  const secs = (Date.now() - new Date(iso).getTime()) / 1000
  if (secs < 60) return 'just now'
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`
  if (secs < 86_400) return `${Math.floor(secs / 3600)}h ago`
  if (secs < 7 * 86_400) return `${Math.floor(secs / 86_400)}d ago`
  const dt = new Date(iso)
  return `${MONTHS[dt.getMonth()]} ${dt.getDate()}`
}

export function fmtMoney(n: number | null | undefined): string {
  if (n == null) return '—'
  return `$${Math.round(n).toLocaleString('en-US')}`
}

export function fmtPct(n: number | null | undefined): string {
  if (n == null) return '—'
  return `${n < 1 ? n.toFixed(1).replace(/\.0$/, '') : Math.round(n)}%`
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined
  const wrapped = (...args: A) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...args), ms)
  }
  wrapped.cancel = () => clearTimeout(t)
  return wrapped as typeof wrapped & { cancel: () => void }
}

export function wordCount(text: string): number {
  const m = text.trim().match(/\S+/g)
  return m ? m.length : 0
}

/* ---------- URL safety ----------
   User-supplied links (scholarship URLs, document links) are stored raw and
   later rendered as hrefs / passed to window.open. A `javascript:` (or `data:`)
   scheme there runs script in the viewer's session — a stored-XSS vector,
   since these fields are collaborative. Normalize every stored URL through this
   before it becomes a navigable target: only http/https survive. */
export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  let url: URL
  try {
    // Bare "example.com" has no scheme; treat it as https rather than dropping it.
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return null
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
}

/* A post-auth `?next=` — and any actor-influenced in-app link, such as a
   notification's stored `link` — must stay on our own origin. Anything else (a
   scheme, a protocol-relative `//evil.com`, a backslash trick) is a phishing
   redirect, so fall back to the app root.

   Resolve it rather than string-matching it. The browser strips TAB/LF/CR from
   anywhere in a URL *before* parsing, so `"/\t/evil.com"` passes a
   startsWith('//') test and then loads as `//evil.com` — an off-origin
   navigation from a link any collaborator or comment-level share guest can
   write. Only the URL parser knows where a string really points.

   Resolving is necessary and not sufficient. `"/..//evil.com"` resolves to an
   origin of `quad.invalid` — correctly, it is a relative path — with a
   *pathname* of `//evil.com`. The origin check passes, `startsWith('/')`
   passes, and the value handed back is protocol-relative: fed to
   `navigate()` or `location.assign()` it loads `https://evil.com`. Same for
   `/%2e%2e//`, `/.%2e//`, `/../\` and `/a/../..//`, which all normalise to the
   same thing. So the OUTPUT is checked too, not just the input: a returned path
   whose second character is `/` or `\` is a host, not a path. (Found pass 5,
   2026-08-01; pass 3's HIGH-2 was the input half of the same function.) */
export function safeNextPath(next: string | null | undefined, fallback = '/app'): string {
  if (!next) return fallback
  const base = 'https://quad.invalid'
  let url: URL
  try {
    url = new URL(next, base)
  } catch {
    return fallback
  }
  // Resolving against a base only keeps our origin for a genuine relative path.
  if (url.origin !== base) return fallback
  const path = `${url.pathname}${url.search}${url.hash}`
  if (!path.startsWith('/')) return fallback
  // `//host` and `/\host` are authority references, not paths.
  if (path.length > 1 && (path[1] === '/' || path[1] === '\\')) return fallback
  return path
}
