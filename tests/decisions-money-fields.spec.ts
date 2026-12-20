/**
 * Decisions: the offer fields read as money (work item #74).
 *
 * On /app/decisions an accepted school's Cost of attendance, Grants &
 * scholarships, Work-study and Loans offered fields showed bare "57000" next to
 * True net / yr's "$27,000". Each field now has a "$" (aria-hidden, so the
 * label stays its name), shows "57,000" at rest, opens the numeric pad, and
 * saves exactly the number typed: never ×10, ÷10, lost digits or NaN.
 *
 * Backend: stubbed (pattern: decisions-commit-wrap.spec.ts). The stub keeps
 * every decision_aid write, so the tests assert what was really saved.
 */
import { test, expect, type Page, type Route, type Locator } from '@playwright/test'
import { fmtMoney } from '../src/lib/utils'
import { acceptMoneyText, formatMoneyField, parseMoneyText, MONEY_MAX_DIGITS } from '../src/lib/money-input'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const OTHER_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'decisions-money@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const SCHOOL = 'University of North Carolina at Chapel Hill'
const SCHOOL_ID = '00000000-0000-4000-8000-000000000101'

const FIELDS = ['Cost of attendance', 'Grants & scholarships', 'Work-study', 'Loans offered'] as const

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
  user_metadata: { name: 'Money Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Money Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

type Aid = { coa: number | null; aid_grants: number | null; aid_work_study: number | null; aid_loans: number | null }

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

/** Signs in and opens /app/decisions. Returns the list of decision_aid writes. */
async function open(page: Page, aid: Aid, opts: { readOnly?: boolean } = {}) {
  const saves: Array<Partial<Aid>> = []
  const membership = {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: opts.readOnly ? 'supporter' : 'owner',
    perms: opts.readOnly ? { finance: 'view', decisions: 'view' } : {},
    created_at: NOW,
    profile,
    workspace: {
      id: WS_ID,
      name: 'Money Workspace',
      owner_id: opts.readOnly ? OTHER_ID : USER_ID,
      grad_year: 2027,
      home_state: null,
      created_at: NOW,
    },
  }
  const school = {
    id: SCHOOL_ID,
    workspace_id: WS_ID,
    catalog_id: null,
    name: SCHOOL,
    city: null,
    state: null,
    category: null,
    position: 1,
    round: null,
    round_date: null,
    app_status: 'decided',
    app_platform: null,
    created_at: NOW,
  }
  const decision = {
    list_school_id: SCHOOL_ID,
    workspace_id: WS_ID,
    outcome: 'accepted',
    decided_on: '2026-03-20',
    deposit_deadline: null,
    committed: false,
    notes: '',
    updated_at: NOW,
  }
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, {
        access_token: ACCESS_TOKEN,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: exp,
        refresh_token: 'refresh-token',
        user,
      })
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
    if (req.method() === 'GET' && path.endsWith('/list_schools')) return json(route, [school])
    if (req.method() === 'GET' && path.endsWith('/decisions')) return json(route, [decision])
    if (req.method() === 'GET' && path.endsWith('/decision_aid'))
      return json(route, [{ list_school_id: SCHOOL_ID, workspace_id: WS_ID, ...aid }])
    if (req.method() === 'POST' && path.endsWith('/decision_aid')) {
      const body = req.postDataJSON()
      const row = Array.isArray(body) ? body[0] : body
      // Only the figures this save sent (#158: a save carries just the changed one).
      const sent: Partial<Aid> = {}
      for (const k of ['coa', 'aid_grants', 'aid_work_study', 'aid_loans'] as const) if (k in row) sent[k] = row[k]
      saves.push(sent)
      return route.fulfill({ status: 201, body: '' })
    }
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/decisions')
  await expect(field(page, 'Cost of attendance')).toBeVisible()
  return saves
}

const field = (page: Page, label: string) => page.getByRole('textbox', { name: label, exact: true })

/** What a sighted person reads in the field: the visible "$" plus the value. */
const shown = (input: Locator) =>
  input.evaluate((el: HTMLInputElement) => {
    const wrap = el.parentElement as HTMLElement
    const prefix = wrap.querySelector('.money-prefix') as HTMLElement | null
    const visible = !!prefix && getComputedStyle(prefix).visibility !== 'hidden' && prefix.getBoundingClientRect().width > 0
    return `${visible ? prefix!.textContent : ''}${el.value}`
  })

const lastSave = (saves: Array<Partial<Aid>>) => saves[saves.length - 1]
const net = (page: Page) =>
  page.locator('.offer-fields .field', { hasText: 'True net / yr' }).locator('.sat-total')

test.describe('money text parsing', () => {
  test('saves exactly the number typed, and refuses what is not a number', () => {
    expect(parseMoneyText('57000')).toBe(57000)
    expect(parseMoneyText('57,000')).toBe(57000)
    expect(parseMoneyText('$57,000')).toBe(57000)
    expect(parseMoneyText(' 57 000 ')).toBe(57000)
    expect(parseMoneyText('57000.5')).toBe(57000.5)
    expect(parseMoneyText('')).toBeNull()
    expect(parseMoneyText('$')).toBeUndefined()
    expect(parseMoneyText('.')).toBeUndefined()
    for (const bad of ['abc', '57a', '-5', '5.5.5', '57000.505', '1e5', 'NaN', 'Infinity'])
      expect(acceptMoneyText(bad), bad).toBe(false)
    expect(acceptMoneyText('9'.repeat(MONEY_MAX_DIGITS))).toBe(true)
    expect(acceptMoneyText('9'.repeat(MONEY_MAX_DIGITS + 1))).toBe(false)
    expect(formatMoneyField(57000)).toBe('57,000')
    expect(formatMoneyField(null)).toBe('')
    // At rest the "$" plus the field reads like fmtMoney for whole dollars.
    for (const n of [0, 5500, 57000, 1234567]) expect(`$${formatMoneyField(n)}`).toBe(fmtMoney(n))
  })
})

test.describe('offer fields on an accepted card', () => {
  for (const width of [1360, 375]) {
    test(`at rest each figure reads with "$" and separators at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, { coa: 57000, aid_grants: 30000, aid_work_study: 5500, aid_loans: null })
      expect(await shown(field(page, 'Cost of attendance'))).toBe(fmtMoney(57000))
      expect(await shown(field(page, 'Grants & scholarships'))).toBe(fmtMoney(30000))
      expect(await shown(field(page, 'Work-study'))).toBe(fmtMoney(5500))
      await expect(field(page, 'Loans offered')).toHaveValue('')
      await expect(field(page, 'Loans offered')).toHaveAttribute('placeholder', '—')
      await expect(net(page)).toHaveText(fmtMoney(57000 - 30000 - 5500))
      // The "$" sits before the figure, not on top of it.
      const gap = await field(page, 'Cost of attendance').evaluate((el: HTMLInputElement) => {
        const p = (el.parentElement as HTMLElement).querySelector('.money-prefix') as HTMLElement
        const textStart = el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)
        return textStart - p.getBoundingClientRect().right
      })
      expect(gap).toBeGreaterThanOrEqual(0)    })
  }

  test('typing saves the number typed, reads "$57,000" after blur, and clearing saves null', async ({ page }) => {
    const saves = await open(page, { coa: null, aid_grants: 30000, aid_work_study: 0, aid_loans: null })
    const coa = field(page, 'Cost of attendance')

    await coa.click()
    expect(await shown(coa)).toBe('$') // "$" visible while focused and empty
    await coa.pressSequentially('57000')
    expect(await shown(coa)).toBe('$57000')
    await expect.poll(() => lastSave(saves)?.coa).toBe(57000)
    await coa.blur()
    expect(await shown(coa)).toBe(fmtMoney(57000))
    await expect(net(page)).toHaveText(fmtMoney(27000))

    await coa.fill('')
    await coa.pressSequentially('82,730')
    await expect.poll(() => lastSave(saves)?.coa).toBe(82730)
    await coa.blur()
    expect(await shown(coa)).toBe(fmtMoney(82730))
    await expect(net(page)).toHaveText(fmtMoney(52730))

    await coa.fill('')
    await expect.poll(() => lastSave(saves)?.coa).toBeNull()
    await coa.blur()
    await expect(coa).toHaveValue('')
    await expect(coa).toHaveAttribute('placeholder', '—')
    await expect(net(page)).toHaveText(fmtMoney(null))
  })

  test('no input path saves a number other than the one typed', async ({ page }) => {
    const saves = await open(page, { coa: 57000, aid_grants: null, aid_work_study: null, aid_loans: null })
    const coa = field(page, 'Cost of attendance')

    // Letters and a minus are refused key by key; the digits typed are kept.
    await coa.fill('')
    await coa.pressSequentially('-5a7x000')
    await expect(coa).toHaveValue('57000')
    // A decimal point keeps its place: 57.5 is never saved as 575.
    await coa.fill('')
    await coa.pressSequentially('57.5')
    await expect.poll(() => lastSave(saves)?.coa).toBe(57.5)
    await coa.pressSequentially('55') // a second decimal is kept, a third is refused
    await expect(coa).toHaveValue('57.55')
    await expect.poll(() => lastSave(saves)?.coa).toBe(57.55)
    // Pasting text that is not a number changes nothing.
    await coa.fill('')
    await coa.pressSequentially('64000')
    await expect.poll(() => lastSave(saves)?.coa).toBe(64000)
    await page.waitForTimeout(300)
    const before = saves.length
    await coa.fill('sixty thousand')
    await expect(coa).toHaveValue('64000')
    expect(saves.length).toBe(before)

    await coa.blur()
    expect(await shown(coa)).toBe(fmtMoney(64000))
    expect(lastSave(saves)?.coa).toBe(64000)
    for (const s of saves)
      for (const v of Object.values(s)) expect(v === null || Number.isFinite(v), String(v)).toBe(true)
  })

  test('numeric pad, label as name, and the "$" is not read', async ({ page }) => {
    await open(page, { coa: 57000, aid_grants: 30000, aid_work_study: 5500, aid_loans: 2000 })
    for (const label of FIELDS) {
      const input = field(page, label)
      await expect(input).toHaveAttribute('inputmode', 'numeric')
      await expect(input).toHaveAccessibleName(label)
      const hidden = await input.evaluate(
        (el) => (el.parentElement as HTMLElement).querySelector('.money-prefix')?.getAttribute('aria-hidden'),
      )
      expect(hidden).toBe('true')
    }
  })

  test('read-only viewers see the same "$57,000" in disabled fields', async ({ page }) => {
    await open(page, { coa: 57000, aid_grants: 30000, aid_work_study: 5500, aid_loans: 2000 }, { readOnly: true })
    for (const [label, n] of [
      ['Cost of attendance', 57000],
      ['Grants & scholarships', 30000],
      ['Work-study', 5500],
      ['Loans offered', 2000],
    ] as const) {
      await expect(field(page, label)).toBeDisabled()
      expect(await shown(field(page, label))).toBe(fmtMoney(n))
    }
  })

  test('at 320px the fields and their "$" fit the card with no sideways scroll', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 })
    await open(page, { coa: 123456789, aid_grants: 30000, aid_work_study: 5500, aid_loans: 2000 })
    const fit = await page.locator('.offer-fields').evaluate((box) => {
      const card = box.closest('.decision-card') as HTMLElement
      const c = card.getBoundingClientRect()
      const parts = Array.from(box.querySelectorAll('input, .money-prefix')).map((e) => e.getBoundingClientRect())
      return {
        overflow: card.scrollWidth - card.clientWidth,
        outside: parts.filter((r) => r.left < c.left - 0.5 || r.right > c.right + 0.5).length,
        clipped: Array.from(box.querySelectorAll('input')).filter((i) => i.scrollWidth > i.clientWidth + 1).length,
      }
    })
    expect(fit).toEqual({ overflow: 0, outside: 0, clipped: 0 })
  })
})
