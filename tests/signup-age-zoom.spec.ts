/**
 * #51: at 200% zoom the 13+ message stays on screen next to the box it explains.
 *
 * Pressing "Continue with Google" with the age box unticked focuses the box.
 * Right after that (no scrolling by the test), the element that holds
 * AUTH_MESSAGES.ageRequired, found through the box's aria-describedby, must lie
 * fully inside the viewport. It must be the only live region holding the
 * message (no repeat in the top banner), and other errors still use the banner.
 *
 * Invite lookups and the sign-up call are stubbed with page.route; no backend.
 */
import { test, expect, type Page } from '@playwright/test'
import { AUTH_MESSAGES } from '../src/auth/authErrors'

const AGE_ERROR = AUTH_MESSAGES.ageRequired

async function stubInvites(page: Page) {
  await page.route('**/rest/v1/rpc/get_invite_info**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ valid: true, workspace_name: 'Sam’s plan', inviter_name: 'Sam', role: 'viewer' }),
    }),
  )
  await page.route('**/rest/v1/rpc/get_counselor_invite_info**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ valid: true, counselor_name: 'Ms. Lee', student_email: null }),
    }),
  )
}

/** The text the box's aria-describedby resolves to, and where that text sits on screen. */
function describedBy(page: Page) {
  return page.evaluate(() => {
    const box = document.activeElement as HTMLInputElement | null
    if (!box || box.type !== 'checkbox') return null
    const ids = (box.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
    const els = ids.map((id) => document.getElementById(id)).filter((e): e is HTMLElement => !!e)
    const rects = els.map((e) => {
      const r = e.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
    })
    return {
      text: els.map((e) => e.textContent ?? '').join(' '),
      rects,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      invalid: box.getAttribute('aria-invalid'),
    }
  })
}

async function pressGoogleUnticked(page: Page, path: string, heading: string) {
  await stubInvites(page)
  await page.goto(path)
  await expect(page.getByRole('heading', { name: heading })).toBeVisible()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await page.getByRole('button', { name: 'Continue with Google' }).click()
  await expect(page.getByRole('checkbox')).toBeFocused()
}

function expectInView(d: Awaited<ReturnType<typeof describedBy>>) {
  expect(d, 'focus is on the age box').not.toBeNull()
  expect(d!.invalid).toBe('true')
  expect(d!.text).toContain(AGE_ERROR)
  expect(d!.rects.length).toBeGreaterThan(0)
  for (const r of d!.rects) {
    expect(r.top, 'message top is on screen').toBeGreaterThanOrEqual(0)
    expect(r.bottom, 'message bottom is on screen').toBeLessThanOrEqual(d!.viewport.h)
    expect(r.left).toBeGreaterThanOrEqual(0)
    expect(r.right).toBeLessThanOrEqual(d!.viewport.w)
  }
}

const SIGNUP = { path: '/signup', heading: 'Create your account' }
const JOIN_PAGES = [
  { path: '/join/tok-51', heading: 'Join Sam’s plan' },
  { path: '/counselor-invite/tok-51', heading: 'Start your application with Ms. Lee' },
]

for (const vp of [
  { width: 680, height: 384 },
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 1360, height: 768 },
]) {
  test.describe(`/signup at ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp })
    test('the age message is on screen next to the focused box', async ({ page }) => {
      await pressGoogleUnticked(page, SIGNUP.path, SIGNUP.heading)
      expectInView(await describedBy(page))
    })
  })
}

test.describe('join pages at 680x384', () => {
  test.use({ viewport: { width: 680, height: 384 } })
  for (const { path, heading } of JOIN_PAGES) {
    test(`${path}: the age message is on screen next to the focused box`, async ({ page }) => {
      await pressGoogleUnticked(page, path, heading)
      expectInView(await describedBy(page))
    })
  }
})

test.describe('/signup at 680x384: one place for the message', () => {
  test.use({ viewport: { width: 680, height: 384 } })

  test('the banner does not repeat it, and only one live region holds it', async ({ page }) => {
    await pressGoogleUnticked(page, SIGNUP.path, SIGNUP.heading)
    await expect(page.locator('form .field-error')).toHaveText(AGE_ERROR)
    await expect(page.locator('form .auth-error')).toHaveCount(0)
    const holders = await page
      .locator('form [role="alert"], form [aria-live]')
      .evaluateAll((els, msg) => els.filter((e) => (e.textContent ?? '').includes(msg)).length, AGE_ERROR)
    expect(holders).toBe(1)
    // Email and password are not described by an empty banner.
    await expect(page.getByPlaceholder('you@example.com')).not.toHaveAttribute('aria-describedby', /.+/)
    const pw = await page.getByLabel('Password', { exact: true }).getAttribute('aria-describedby')
    expect(pw?.split(' ')).toHaveLength(1)
  })

  test('a second press with the box still unticked announces the message again', async ({ page }) => {
    await pressGoogleUnticked(page, SIGNUP.path, SIGNUP.heading)
    const age = page.getByRole('checkbox')
    const slotId = await age.getAttribute('aria-describedby')
    expect(slotId).toBeTruthy()
    const slot = page.locator(`[id="${slotId}"]`)
    await expect(slot.locator('span')).toHaveCount(1)
    const first = await slot.locator('span').elementHandle()

    await page.getByRole('button', { name: 'Continue with Google' }).click()
    await expect(age).toBeFocused()
    // A fresh node in the live region is what makes a screen reader speak again.
    expect(await first!.evaluate((n) => !n.isConnected), 'old message node was replaced').toBe(true)
    await expect(slot.locator('span')).toHaveCount(1)
    await expect(slot.locator('span')).toHaveText(AGE_ERROR)
    await expect(age).toHaveAttribute('aria-describedby', slotId!)
    await expect(page.locator('form .auth-error')).toHaveCount(0)
  })

  test('a repeated banner error is announced again too', async ({ page }) => {
    await page.route('**/auth/v1/signup**', (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ code: 422, error_code: 'user_already_exists', msg: 'User already registered' }),
      }),
    )
    await page.goto(SIGNUP.path)
    await page.getByPlaceholder('Jordan Rivera').fill('Sam Student')
    await page.getByPlaceholder('you@example.com').fill('sam@quadtest.dev')
    await page.getByLabel('Password', { exact: true }).fill('quadtest123')
    await page.getByRole('checkbox').check()
    const create = page.getByRole('button', { name: 'Create account' })
    const banner = page.locator('form .auth-error')
    await create.click()
    await expect(banner).toHaveText(AUTH_MESSAGES.alreadyRegistered)
    const first = await banner.locator('span').elementHandle()
    await expect(create).toBeEnabled()
    await create.click()
    await expect.poll(() => first!.evaluate((n) => !n.isConnected), { message: 'old banner node was replaced' }).toBe(true)
    await expect(banner.locator('span')).toHaveCount(1)
    await expect(banner).toHaveText(AUTH_MESSAGES.alreadyRegistered)
  })

  test('the Create account guard also focuses the box with the message on screen', async ({ page }) => {
    await page.goto(SIGNUP.path)
    await page.locator('form').evaluate((f) => ((f as HTMLFormElement).noValidate = true))
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page.getByRole('checkbox')).toBeFocused()
    await expect(page.locator('form .auth-error')).toHaveCount(0)
    expectInView(await describedBy(page))
  })

  test('ticking removes the message and the invalid state', async ({ page }) => {
    await pressGoogleUnticked(page, SIGNUP.path, SIGNUP.heading)
    const age = page.getByRole('checkbox')
    await page.keyboard.press('Space')
    await expect(age).toBeChecked()
    await expect(page.locator('form .field-error')).toHaveCount(0)
    await expect(age).not.toHaveAttribute('aria-invalid', /.*/)
    await expect(age).not.toHaveAttribute('aria-describedby', /.*/)
  })

  test('another error still shows in the top banner', async ({ page }) => {
    await page.route('**/auth/v1/signup**', (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ code: 422, error_code: 'user_already_exists', msg: 'User already registered' }),
      }),
    )
    await page.goto(SIGNUP.path)
    await page.getByPlaceholder('Jordan Rivera').fill('Sam Student')
    await page.getByPlaceholder('you@example.com').fill('sam@quadtest.dev')
    await page.getByLabel('Password', { exact: true }).fill('quadtest123')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page.locator('form .auth-error')).toHaveText(AUTH_MESSAGES.alreadyRegistered)
    await expect(page.locator('form .field-error')).toHaveCount(0)
  })
})
