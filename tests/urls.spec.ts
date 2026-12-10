/**
 * The two URL guards, locked down by test.
 *
 * `safeNextPath` and `safeExternalUrl` are the only things standing between a
 * collaborator-writable string and a navigation. Both have now been broken
 * once each by a case nobody thought of, and both times the break was found by
 * a sweep rather than by a test:
 *
 *   - pass 3 (2026-07-29, HIGH-2): browsers strip TAB/LF/CR *before* parsing,
 *     so `"/\t/evil.com"` walked past a `startsWith('//')` check. Fixed by
 *     resolving the URL instead of string-matching it.
 *   - pass 5 (2026-08-01): resolving is necessary and not sufficient.
 *     `"/..//evil.com"` resolves to our origin with a *pathname* of
 *     `//evil.com` — a protocol-relative reference that loads `evil.com` the
 *     moment it reaches `navigate()` or `location.assign()`. Fixed by checking
 *     the output as well as the input.
 *
 * Reachability, so the stakes are on the record: `notifications.link` is free
 * text written by any member of any role — including a read-only Observer —
 * and by any comment-level share-link guest, and `AppShell` navigates to it.
 * A leak here is a phishing page for a minor wearing Quad's own chrome.
 *
 * Pure-function tests, in the Playwright suite because it is the repo's only
 * TS-aware runner (same reason as `brief.spec.ts` and `deadlines.spec.ts`).
 * `utils.ts` imports nothing, so it needs no `-shape` split.
 *
 * Both directions are asserted. A guard that refuses everything passes every
 * attack case, so the "still works" half is not optional.
 */
import { test, expect } from '@playwright/test'
import { safeNextPath, safeExternalUrl } from '../src/lib/utils'

/* Where a returned path actually goes once it reaches the browser. This is the
   question that matters — not what the string looks like. */
const landsOn = (path: string): string | null => {
  try {
    return new URL(path, 'https://quad-rouge-two.vercel.app').origin
  } catch {
    return null
  }
}
const OURS = 'https://quad-rouge-two.vercel.app'

test.describe('safeNextPath', () => {
  const OFF_ORIGIN = [
    // the plain forms
    '//evil.com',
    '/\\evil.com',
    '\\\\evil.com',
    'https://evil.com',
    'http://evil.com',
    '//evil.com/%2e%2e',
    // the pass-3 whitespace class: stripped before parsing
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    // the pass-5 dot-segment class: normalises to a protocol-relative path
    '/..//evil.com',
    '/../\\evil.com',
    '/%2e%2e//evil.com',
    '/.%2e//evil.com',
    '/a/../..//evil.com',
    '/a/b/../../..//evil.com',
    '/..//evil.com/path?x=1#y',
    '//\\evil.com',
    // schemes
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'blob:https://evil.com/x',
    'JaVaScRiPt:alert(1)',
    // credentials in the authority
    'https://evil.com@quad-rouge-two.vercel.app/app',
    '//user:pass@evil.com',
  ]

  for (const attack of OFF_ORIGIN) {
    test(`never leaves the origin: ${JSON.stringify(attack)}`, () => {
      const out = safeNextPath(attack)
      expect(landsOn(out), `${JSON.stringify(attack)} -> ${JSON.stringify(out)}`).toBe(OURS)
    })
  }

  /* The other half. A gate that refuses everyone passes every case above. */
  const REAL_LINKS = [
    '/app',
    '/app/essays',
    '/app/essays/8f1c-4a2b?v=3d9e#comment-7',
    '/app/students/2c4e-9a11',
    '/app/planner?d=2026-12-01',
    '/app/settings#billing',
    '/join/9f2c8a1b',
    '/essay/deadbeefcafe',
    '/',
  ]

  for (const link of REAL_LINKS) {
    test(`preserves a real in-app link: ${link}`, () => {
      expect(safeNextPath(link)).toBe(link)
    })
  }

  test('falls back for empty input', () => {
    expect(safeNextPath(null)).toBe('/app')
    expect(safeNextPath(undefined)).toBe('/app')
    expect(safeNextPath('')).toBe('/app')
    expect(safeNextPath('', '/somewhere')).toBe('/somewhere')
  })
})

test.describe('safeExternalUrl', () => {
  test('passes http and https through', () => {
    expect(safeExternalUrl('https://www.commonapp.org')).toBe('https://www.commonapp.org/')
    expect(safeExternalUrl('http://example.edu/aid')).toBe('http://example.edu/aid')
  })

  test('adds https to a bare host rather than dropping the link', () => {
    expect(safeExternalUrl('yale.edu')).toBe('https://yale.edu/')
  })

  test('refuses every scheme that can run script or read local state', () => {
    for (const bad of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://evil.com/x',
      'about:blank',
    ]) {
      expect(safeExternalUrl(bad), bad).toBeNull()
    }
  })

  test('refuses empty input', () => {
    expect(safeExternalUrl(null)).toBeNull()
    expect(safeExternalUrl('')).toBeNull()
    expect(safeExternalUrl('   ')).toBeNull()
  })
})
