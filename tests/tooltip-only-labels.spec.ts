/**
 * Meaning that lived only in a data-tip tooltip is in the DOM (work item #86).
 *
 * Before: the Add-school result stats ("4%", "1440–1570") and the editable
 * requirement title had their labels only in data-tip. Screen readers heard
 * them only while ui.css put `content: attr(data-tip)` on ::after at rest;
 * #80 made that `content: none`, so the names became bare numbers and a bare
 * title.
 *
 * Invariant (done 3): each label appears exactly once in the accessible name,
 * whether the tooltip's ::after is `content: none` at rest (main since #80)
 * or `content: attr(data-tip)` at rest (before #80), and while hovered.
 * Every name check runs in both CSS states.
 *
 * Backend: stubbed (pattern: school-search.spec.ts, school-req-actions.spec.ts).
 */
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'
import { EDIT_REQUIREMENT_TIP, SCHOOL_RESULT_STAT_LABELS, editRequirementLabel } from '../src/lib/school-copy'

const USER_ID = '00000000-0000-4000-8000-000000000086'
const WS_ID = '00000000-0000-4000-8000-0000000000c6'
const SCHOOL_ID = '00000000-0000-4000-8000-0000000000d6'
const EMAIL = 'tooltip-labels@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')
const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  app_metadata: { provider: 'email' },
  user_metadata: { name: 'Tip Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Tip Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membershipWith = (perms: Record<string, string>) => ({
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms,
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Tip Test', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
})
const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

const cat = (i: number, name: string, extra: Record<string, unknown>) => ({
  id: `cat-86-${i}`,
  unitid: `86000${i}`,
  name,
  city: 'Palo Alto',
  state: 'CA',
  data_tier: 'deep',
  acceptance_rate_overall: null,
  sat_low: null,
  sat_high: null,
  ...extra,
})
const BOTH = 'Quadtip Both College'
const RATE_ONLY = 'Quadtip Rate College'
const SAT_ONLY = 'Quadtip Sat College'
const NEITHER = 'Quadtip Bare College'
const CATALOG = [
  cat(1, BOTH, { acceptance_rate_overall: 4, sat_low: 1440, sat_high: 1570 }),
  cat(2, RATE_ONLY, { acceptance_rate_overall: 50 }),
  cat(3, SAT_ONLY, { sat_low: 1100, sat_high: 1300 }),
  cat(4, NEITHER, {}),
]

const REQ_TITLE = 'Quadtip counselor letter'

async function signIn(page: Page, opts: { perms?: Record<string, string>; onList?: boolean } = {}) {
  const membership = membershipWith(opts.perms ?? {})
  const school = {
    id: SCHOOL_ID,
    workspace_id: WS_ID,
    catalog_id: null,
    name: 'Quadtip Hill College',
    category: null,
    position: 0,
    hidden_at: null,
    notes: null,
    created_at: NOW,
  }
  const req = {
    id: '00000000-0000-4000-8000-00000000e086',
    workspace_id: WS_ID,
    list_school_id: SCHOOL_ID,
    title: REQ_TITLE,
    type: 'other',
    status: 'todo',
    due_date: null,
    position: 0,
    created_at: NOW,
  }
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const r = route.request()
    const url = new URL(r.url())
    const path = url.pathname
    const one = (r.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/schools_catalog')) return json(route, url.searchParams.has('unitid') ? [] : CATALOG)
    if (path.endsWith('/list_schools')) {
      if (r.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
      return json(route, one ? school : opts.onList ? [school] : [])
    }
    if (path.endsWith('/requirements') && r.method() === 'GET') return json(route, one ? req : [req])
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

/** The pre-#80 rule: tooltip text generated at rest (opacity 0), so Chrome-style accname counts it. */
const OLD_TOOLTIP_CSS = '[data-tip]::after { content: attr(data-tip) !important; opacity: 0; }'
const CSS_STATES = ['content:none at rest (main)', 'content:attr(data-tip) at rest (pre-#80)'] as const
async function applyCssState(page: Page, state: (typeof CSS_STATES)[number]) {
  if (state !== CSS_STATES[0]) await page.addStyleTag({ content: OLD_TOOLTIP_CSS })
}

const count = (hay: string, needle: string) => hay.split(needle).length - 1

async function openSearch(page: Page) {
  await page.goto('/app/schools')
  await page.getByRole('button', { name: 'Add your first school' }).click()
  await page.getByRole('dialog').getByRole('textbox').first().fill('Quadtip')
  await expect(page.locator('.school-result')).toHaveCount(CATALOG.length + 1) // + the custom-school row
}
const result = (page: Page, name: string) => page.locator('.school-result').filter({ hasText: name })
/** The button's accessible name: the first line of its aria snapshot (`- button "…"`), not its children. */
const nameOf = async (loc: Locator) => {
  const first = (await loc.ariaSnapshot()).split('\n')[0]
  const m = first.match(/^- button "(.*)"/)
  if (!m) throw new Error(`not a named button: ${first}`)
  return m[1]
}

test.describe('Add-school results name their figures', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 })
    await signIn(page)
    await openSearch(page)
  })

  for (const state of CSS_STATES) {
    test(`labels sit next to their figures, once each, ${state}`, async ({ page }) => {
      await applyCssState(page, state)
      const { acceptance, sat } = SCHOOL_RESULT_STAT_LABELS

      const both = await nameOf(result(page, BOTH))
      expect(both).toContain(`${acceptance} 4%`)
      expect(both).toContain(`${sat} 1440–1570`)
      expect(count(both, acceptance)).toBe(1)
      expect(count(both, sat)).toBe(1)
      // The figures themselves are heard once too, not doubled by the hidden label.
      expect(count(both, '4%')).toBe(1)
      expect(count(both, '1440–1570')).toBe(1)

      const rate = await nameOf(result(page, RATE_ONLY))
      expect(count(rate, acceptance)).toBe(1)
      expect(rate).not.toContain(sat)

      const satOnly = await nameOf(result(page, SAT_ONLY))
      expect(count(satOnly, sat)).toBe(1)
      expect(satOnly).not.toContain(acceptance)

      const bare = await nameOf(result(page, NEITHER))
      expect(bare).not.toContain(acceptance)
      expect(bare).not.toContain(sat)

      // Hovering a figure shows its tooltip; the name still says each label once.
      await result(page, BOTH).locator('[data-tip]').first().hover()
      const hovered = await nameOf(result(page, BOTH))
      expect(count(hovered, acceptance)).toBe(1)
    })
  }

  test('the tooltips still show the same words on hover', async ({ page }) => {
    const tips = result(page, BOTH).locator('[data-tip]')
    await expect(tips).toHaveCount(2)
    const { acceptance, sat } = SCHOOL_RESULT_STAT_LABELS
    for (const [i, label] of [acceptance, sat].entries()) {
      await tips.nth(i).hover()
      await expect
        .poll(() => tips.nth(i).evaluate((el) => getComputedStyle(el, '::after').content))
        .toBe(JSON.stringify(label))
    }
  })

  for (const width of [320, 375, 1024]) {
    test(`${width}px: the visible figures keep their layout`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      const row = result(page, BOTH)
      await expect(row).toBeVisible()
      // Geometry of every box in the result row, with the hidden labels in
      // place and then with them removed (which is the pre-#86 DOM). Equal
      // boxes = nothing visible moved.
      // Positions are taken relative to the row, so a scroll of the dialog
      // (scroll anchoring when nodes go) doesn't count as a layout change.
      const measure = () =>
        row.evaluate((btn) => {
          const o = btn.getBoundingClientRect()
          const list = btn.closest('.school-results')!
          const boxes = [btn, ...btn.querySelectorAll(':scope *:not(.visually-hidden)')].map((el) => {
            const r = el.getBoundingClientRect()
            return [r.x - o.x, r.y - o.y, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(',')
          })
          return { boxes, listW: list.scrollWidth, listH: list.scrollHeight }
        })
      const withLabels = await measure()
      await row.evaluate((btn) => btn.querySelectorAll('.visually-hidden').forEach((el) => el.remove()))
      expect(await measure()).toEqual(withLabels)
      const stats = row.locator('.school-result-stats')
      const text = await stats.evaluate((el) =>
        [...el.querySelectorAll('[data-tip]')].map((s) => s.textContent).join(' '),
      )
      expect(text).toBe('4% 1440–1570')
    })
  }
})

test.describe('School page requirement title says it edits', () => {
  for (const state of CSS_STATES) {
    test(`editable title is named "${editRequirementLabel('<title>')}", once, ${state}`, async ({ page }) => {
      await page.setViewportSize({ width: 1024, height: 800 })
      await signIn(page, { onList: true })
      await page.goto(`/app/schools/${SCHOOL_ID}`)
      const btn = page.locator('.req-title-edit')
      await expect(btn).toBeVisible()
      await applyCssState(page, state)
      await expect(btn).toHaveAccessibleName(editRequirementLabel(REQ_TITLE))
      await expect(page.getByRole('button', { name: editRequirementLabel(REQ_TITLE), exact: true })).toHaveCount(1)
      // The visible label and tooltip are unchanged.
      await expect(btn).toHaveText(REQ_TITLE)
      await expect(btn).toHaveAttribute('data-tip', EDIT_REQUIREMENT_TIP)
      await btn.hover()
      await expect(btn).toHaveAccessibleName(editRequirementLabel(REQ_TITLE))
    })
  }

  test('read-only title stays plain text with no edit wording', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 })
    await signIn(page, { perms: { schools: 'view' }, onList: true })
    await page.goto(`/app/schools/${SCHOOL_ID}`)
    const title = page.locator('.req-title').filter({ hasText: REQ_TITLE })
    await expect(title).toBeVisible()
    await expect(page.locator('.req-title-edit')).toHaveCount(0)
    expect(await title.evaluate((el) => el.tagName)).toBe('SPAN')
    expect(await title.getAttribute('aria-label')).toBeNull()
    await expect(page.getByRole('button', { name: editRequirementLabel(REQ_TITLE) })).toHaveCount(0)
  })
})
