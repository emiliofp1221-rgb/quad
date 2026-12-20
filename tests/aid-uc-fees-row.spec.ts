/**
 * Aid & costs: "Application fees due" leaves UC campuses out and points to the
 * "UC application (estimate)" row (work item #180).
 *
 * Before the fix the fees row counted each UC row on its own ("1 waived · 1 not
 * tracked") while the UC row treated one ticked UC as a waiver for up to four
 * campuses ("2 covered by the waiver"), so one table gave UC Davis two
 * statuses. A fee typed on a UC row also went into the fees total while being
 * inside the UC estimate too.
 *
 * Backend: stubbed (pattern: aid-home-state-link.spec.ts). Fees and waivers are
 * served from list_school_finance, as the real page reads them.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { fmtMoney } from '../src/lib/utils'
import { isUCSchool, ucFees } from '../src/lib/uc-facts'
import { UC_FEES_COPY } from '../src/app/aid-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'aid-uc-fees@quadtest.dev'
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
  user_metadata: { name: 'Aid Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Aid Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

const UCLA = 'University of California-Los Angeles'
const DAVIS = 'University of California-Davis'
const TUFTS = 'Tufts University'
const BU = 'Boston University'
const EMERSON = 'Emerson College'
const DOMINICAN = 'Dominican University of California'

type Seed = { name: string; fee?: number | null; waived?: boolean }

const row = (i: number, s: Seed) => ({
  id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
  workspace_id: WS_ID,
  catalog_id: null,
  name: s.name,
  category: null,
  position: i,
  hidden_at: null,
  notes: null,
  created_at: NOW,
  state: 'MA',
  cost: 80000,
  cost_in_state: null,
  residency: null,
  cost_basis: 'coa',
})

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function openAid(page: Page, seeds: Seed[]) {
  const schools = seeds.map((s, i) => row(i + 1, s))
  const finance = seeds.map((s, i) => ({
    list_school_id: schools[i].id,
    workspace_id: WS_ID,
    app_fee: s.fee ?? null,
    fee_waived: !!s.waived,
    net_price: null,
  }))
  const workspace = { id: WS_ID, name: 'Aid Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'MA', created_at: NOW }
  const membership = { workspace_id: WS_ID, user_id: USER_ID, role: 'owner', perms: {}, created_at: NOW, profile, workspace }

  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/list_schools') && req.method() === 'GET') return json(route, one ? schools[0] : schools)
    if (path.endsWith('/list_schools') && req.method() === 'HEAD')
      return route.fulfill({ status: 200, headers: { 'content-range': `*/${schools.length}` }, body: '' })
    if (path.endsWith('/list_school_finance') && req.method() === 'GET') return json(route, finance)
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/aid')
  // Wait until the seeded rows are on screen, so absence checks mean something.
  await expect(page.getByRole('row').filter({ hasText: seeds[0].name }).first()).toBeVisible()
}

const totalRow = (page: Page, label: string) =>
  page.getByRole('row').filter({ has: page.getByRole('cell', { name: label, exact: true }) })
const feesRow = (page: Page) => totalRow(page, 'Application fees due')
const ucRow = (page: Page) => totalRow(page, 'UC application (estimate)')
const feesCell = (page: Page) => feesRow(page).locator('td').nth(1)
const ucCell = (page: Page) => ucRow(page).locator('td').nth(1)

/** The UC row as it is computed from the campuses alone: what it must read whatever the fees row does. */
const ucExpected = (campuses: number, hasWaiver: boolean) => ucFees({ campuses, hasWaiver })

test('seed: the UC detector sees UCLA and UC Davis, and not Dominican or the private schools', () => {
  expect(isUCSchool({ name: UCLA })).toBe(true)
  expect(isUCSchool({ name: DAVIS })).toBe(true)
  for (const n of [TUFTS, BU, EMERSON, DOMINICAN]) expect(isUCSchool({ name: n })).toBe(false)
})

test('seed: the pointer copy is one trailing segment and the noun leaves UC out', () => {
  expect(UC_FEES_COPY.pointer.startsWith(' · ')).toBe(true)
  expect(UC_FEES_COPY.nonUcNoun(1)).toMatch(/non-UC/)
  expect(UC_FEES_COPY.nonUcNoun(2)).toMatch(/non-UC/)
})

test.describe('Application fees due with UC campuses on the list (#180)', () => {
  test('case 1: a waiver on UCLA covers UC Davis in the UC row, and the fees row leaves both out', async ({ page }) => {
    await openAid(page, [
      { name: UCLA, waived: true },
      { name: DAVIS },
      { name: TUFTS, fee: 75 },
      { name: BU },
    ])
    const cell = feesCell(page)
    await expect(cell).toContainText(fmtMoney(75))
    await expect(cell.locator('span')).toHaveText(`across 1 of 2 · 1 not tracked${UC_FEES_COPY.pointer}`)
    await expect(cell).not.toContainText('waived')
    const uc = ucExpected(2, true)
    expect(uc.waived).toBe(2)
    await expect(ucCell(page)).toContainText(fmtMoney(uc.total))
    await expect(ucCell(page)).toContainText(`${uc.waived} covered by the waiver`)
    // "not tracked" appears once on the page, in the fees row, for BU alone.
    await expect(page.getByText(/not tracked/i)).toHaveCount(1)
  })

  for (const ucSeed of [
    { label: '$80 typed, not waived', seed: { name: UCLA, fee: 80 } },
    { label: '$80 typed and waived', seed: { name: UCLA, fee: 80, waived: true } },
    { label: 'a large fee on each of two UCs', seed: { name: UCLA, fee: 999 }, extra: { name: DAVIS, fee: 500 } },
  ] as Array<{ label: string; seed: Seed; extra?: Seed }>) {
    test(`case 2: no path where a fee typed on a UC row counts in the fees total (${ucSeed.label})`, async ({ page }) => {
      const ucs = ucSeed.extra ? [ucSeed.seed, ucSeed.extra] : [ucSeed.seed]
      await openAid(page, [...ucs, { name: TUFTS, fee: 75 }])
      const cell = feesCell(page)
      await expect(cell).toContainText(fmtMoney(75))
      await expect(cell.locator('span')).toHaveText(`across 1 of 1${UC_FEES_COPY.pointer}`)
      const uc = ucExpected(ucs.length, ucs.some((s) => s.waived))
      await expect(ucCell(page)).toContainText(fmtMoney(uc.total))
    })
  }

  test('case 2b: the "Not tracked" line names non-UC schools only and ends with the pointer', async ({ page }) => {
    await openAid(page, [{ name: UCLA, fee: 80 }, { name: TUFTS, waived: true }, { name: BU }])
    await expect(feesCell(page)).toHaveText(
      `Not tracked — no fee entered for ${UC_FEES_COPY.nonUcNoun(2)} (1 waived)${UC_FEES_COPY.pointer}`,
    )
  })

  test('case 2c: one non-UC school uses the singular noun', async ({ page }) => {
    await openAid(page, [{ name: UCLA }, { name: BU }])
    await expect(feesCell(page)).toHaveText(`Not tracked — no fee entered for ${UC_FEES_COPY.nonUcNoun(1)}${UC_FEES_COPY.pointer}`)
  })

  test('case 3: every school is a UC, so the fees row is hidden and the UC row stays', async ({ page }) => {
    await openAid(page, [{ name: UCLA, fee: 80, waived: true }, { name: DAVIS }])
    await expect(ucRow(page)).toHaveCount(1)
    await expect(feesRow(page)).toHaveCount(0)
    await expect(page.getByText(/not tracked/i)).toHaveCount(0)
  })

  test('case 6: Dominican University of California stays in the fees row next to a UC', async ({ page }) => {
    await openAid(page, [{ name: UCLA }, { name: DOMINICAN }, { name: TUFTS, fee: 75 }])
    await expect(feesCell(page).locator('span')).toHaveText(`across 1 of 2 · 1 not tracked${UC_FEES_COPY.pointer}`)
  })
})

test.describe('Application fees due with no UC on the list is unchanged (#180 case 4)', () => {
  test('total and "across N of M · W waived · U not tracked", Dominican counted, no pointer, no UC row', async ({ page }) => {
    await openAid(page, [
      { name: TUFTS, fee: 75 },
      { name: EMERSON, fee: 60, waived: true },
      { name: BU },
      { name: DOMINICAN },
    ])
    const cell = feesCell(page)
    await expect(cell).toContainText(fmtMoney(75))
    await expect(cell.locator('span')).toHaveText('across 1 of 4 · 1 waived · 2 not tracked')
    await expect(page.getByText(UC_FEES_COPY.pointer.replace(' · ', ''))).toHaveCount(0)
    await expect(ucRow(page)).toHaveCount(0)
  })

  test('the "Not tracked" line keeps main wording for one school', async ({ page }) => {
    await openAid(page, [{ name: DOMINICAN }])
    await expect(feesCell(page)).toHaveText('Not tracked — no fee entered for this school')
  })

  test('the "Not tracked" line keeps main wording for several schools', async ({ page }) => {
    await openAid(page, [{ name: BU, waived: true }, { name: TUFTS }])
    await expect(feesCell(page)).toHaveText('Not tracked — no fee entered for any of these schools (1 waived)')
  })
})
