/**
 * #78: on counselor onboarding step 1 ("Bring a student onto Quad"), each
 * student invite link can carry a name (the invite's label), and a return
 * visit shows the names it already has.
 *
 * Screen behaviour against stubbed Supabase answers (a seeded session plus
 * canned REST/RPC replies), after tests/onboarding-resume.spec.ts.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COUNSELOR_INVITE_NAME as COPY } from '../src/lib/auth-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const SUPABASE_URL = process.env.VITE_SUPABASE_URL!
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '00000000-0000-4000-8000-000000000078'

function fakeJwt() {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const exp = Math.floor(Date.now() / 1000) + 3600
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', exp })}.sig`
}

interface PendingInvite {
  label: string | null
  student_email: string | null
}

/** Sign a counselor in with no students yet, and answer every Supabase call. */
async function stub(page: Page, pending: PendingInvite[] = []) {
  const created: Array<Record<string, unknown>> = []
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'counselor78@quadtest.dev',
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: new Date().toISOString(),
  }
  const profile = { id: USER_ID, name: 'Cal Counselor', role_hint: 'counselor', onboarded: false }
  const session = {
    access_token: fakeJwt(),
    refresh_token: 'stub-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user,
  }
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )
  const invites = pending.map((p, i) => ({
    id: `00000000-0000-4000-8000-00000000a${String(i).padStart(3, '0')}`,
    token: `tok-pending-${i}`,
    counselor_id: USER_ID,
    student_email: p.student_email,
    label: p.label,
    status: 'pending',
    expires_at: '2027-01-30T00:00:00Z',
    max_uses: 1,
    use_count: 0,
    accepted_workspace_id: null,
    created_at: new Date(2026, 11, 10 - i).toISOString(),
  }))
  // One accepted invite, which onboarding never lists.
  invites.push({
    ...invites[0],
    id: '00000000-0000-4000-8000-00000000afff',
    token: 'tok-accepted',
    label: 'Accepted Already',
    student_email: null,
    status: 'accepted',
  })

  const json = (route: Route, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) })

  await page.route(
    (u) => u.href.startsWith(SUPABASE_URL),
    async (route) => {
      const req = route.request()
      const { pathname } = new URL(req.url())
      const method = req.method()
      if (pathname.startsWith('/auth/v1/user')) return json(route, user)
      if (pathname.startsWith('/auth/v1/')) return json(route, {})
      if (pathname === '/rest/v1/profiles') {
        if (method === 'PATCH') return route.fulfill({ status: 204 })
        const wantsObject = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
        return json(route, wantsObject ? profile : [profile])
      }
      if (pathname === '/rest/v1/rpc/age_confirmed') return json(route, true)
      if (pathname === '/rest/v1/counselor_invites' && method === 'GET') {
        return json(route, pending.length ? invites : [], {
          'content-range': pending.length ? `0-${invites.length - 1}/${invites.length}` : '*/0',
        })
      }
      if (pathname === '/rest/v1/rpc/create_counselor_invite') {
        const body = req.postDataJSON() as Record<string, unknown>
        created.push(body)
        return json(route, { token: `tok-new-${created.length}` })
      }
      if (pathname.startsWith('/rest/v1/')) return json(route, [], { 'content-range': '*/0' })
      return route.abort()
    },
  )
  return created
}

const heading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Bring a student onto Quad' })
const rows = (page: Page) => page.locator('.invite-link-row')
const nameField = (page: Page) => page.getByRole('textbox', { name: COPY.label })
const createButton = (page: Page) => page.getByRole('button', { name: /Create (a student|another) invite link/ })

test('a return visit names each pending link: label, then email, then the fallback', async ({ page }) => {
  await stub(page, [
    { label: 'Ana', student_email: null },
    { label: null, student_email: 'ben@school.test' },
    { label: null, student_email: null },
  ])
  await page.goto('/onboarding')
  await expect(heading(page)).toBeVisible()
  await expect(rows(page)).toHaveCount(3)
  await expect(rows(page).locator('.chip')).toHaveText(['Ana', 'ben@school.test', COPY.fallback])
  await expect(rows(page).nth(0).locator('code')).toContainText('/counselor-invite/tok-pending-0')
  // The rows' copy buttons carry the same names.
  await expect(page.getByRole('button', { name: COPY.copyLinkFor('Ana'), exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: COPY.copyLinkFor('ben@school.test'), exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: COPY.copyLink, exact: true })).toHaveCount(1)
  // Accepted invites stay out of the list.
  await expect(page.getByText('Accepted Already')).toHaveCount(0)
})

test('the step has exactly one optional text field, no email field, and a hint tied to it', async ({ page }) => {
  await stub(page)
  await page.goto('/onboarding')
  await expect(heading(page)).toBeVisible()
  const card = page.locator('.flow-card')
  await expect(card.getByRole('textbox')).toHaveCount(1)
  await expect(card.locator('input[type="email"]')).toHaveCount(0)
  await expect(nameField(page)).toBeVisible()
  await expect(nameField(page)).not.toHaveAttribute('required', /.*/)
  await expect(nameField(page)).toHaveAccessibleDescription(COPY.hint)
  // The field doesn't take focus on arrival; the heading does its job first.
  await expect(nameField(page)).not.toBeFocused()
})

test('creating with a name sends it as the label, shows it, then clears and refocuses the field', async ({ page }) => {
  const created = await stub(page)
  await page.goto('/onboarding')
  await nameField(page).fill('Ana')
  await createButton(page).click()

  await expect.poll(() => created.length).toBe(1)
  expect(created[0]).toEqual({ student_email: null, label: 'Ana' })
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page).first().locator('.chip')).toHaveText('Ana')
  await expect(rows(page).first().locator('.chip')).toHaveAttribute('title', 'Ana')
  await expect(page.getByRole('button', { name: COPY.copyLinkFor('Ana'), exact: true })).toBeVisible()
  await expect(nameField(page)).toHaveValue('')
  await expect(nameField(page)).toBeFocused()

  // Enter in the field makes the next one; the newest comes first.
  await page.keyboard.type('  Bo  ')
  await page.keyboard.press('Enter')
  await expect.poll(() => created.length).toBe(2)
  expect(created[1]).toEqual({ student_email: null, label: 'Bo' })
  await expect(rows(page).locator('.chip')).toHaveText(['Bo', 'Ana'])
  await expect(nameField(page)).toHaveValue('')
  await expect(nameField(page)).toBeFocused()
})

test('an empty or blank name sends no label and keeps the fallback chip', async ({ page }) => {
  const created = await stub(page)
  await page.goto('/onboarding')
  await createButton(page).click()
  await expect.poll(() => created.length).toBe(1)
  expect(created[0]).toEqual({ student_email: null, label: null })
  await expect(nameField(page)).toBeFocused()

  await nameField(page).fill('   ')
  await createButton(page).click()
  await expect.poll(() => created.length).toBe(2)
  expect(created[1]).toEqual({ student_email: null, label: null })
  await expect(rows(page).locator('.chip')).toHaveText([COPY.fallback, COPY.fallback])
  await expect(page.getByRole('button', { name: COPY.copyLink, exact: true })).toHaveCount(2)
  await expect(nameField(page)).toHaveValue('')
  await expect(nameField(page)).toBeFocused()
})

const LONG = 'Alexandria-Maximiliana Konstantinopoulou-Vanderbilt Jr III'.padEnd(60, 'x')

for (const width of [320, 375]) {
  test(`at ${width} px a 60-character name truncates and the copy button stays in the row`, async ({ page }) => {
    expect(LONG).toHaveLength(60)
    await page.setViewportSize({ width, height: 800 })
    await stub(page)
    await page.goto('/onboarding')
    await nameField(page).fill(LONG)
    await createButton(page).click()
    const row = rows(page).first()
    const chip = row.locator('.chip')
    await expect(chip).toHaveText(LONG)
    await expect(chip).toHaveAttribute('title', LONG)

    const m = await row.evaluate((r) => {
      const c = r.querySelector('.chip') as HTMLElement
      const code = r.querySelector('code') as HTMLElement
      const b = r.querySelector('button') as HTMLElement
      const box = (el: Element) => el.getBoundingClientRect()
      return {
        row: box(r).toJSON(),
        chip: box(c).toJSON(),
        code: box(code).toJSON(),
        button: box(b).toJSON(),
        chipOverflow: getComputedStyle(c).textOverflow,
        chipTruncated: c.scrollWidth > c.clientWidth,
        pageScroll: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
      }
    })
    expect(m.chipTruncated).toBe(true)
    expect(m.chipOverflow).toBe('ellipsis')
    // The copy button and the url sit inside the row, on the chip's line.
    expect(m.button.left).toBeGreaterThanOrEqual(m.row.left)
    expect(m.button.right).toBeLessThanOrEqual(m.row.right)
    expect(m.code.width).toBeGreaterThan(0)
    expect(m.code.right).toBeLessThanOrEqual(m.button.left + 0.5)
    for (const el of [m.code, m.button]) {
      expect(Math.abs(el.top + el.height / 2 - (m.chip.top + m.chip.height / 2))).toBeLessThan(4)
    }
    expect(m.pageScroll).toBeLessThanOrEqual(m.viewport)
  })
}
