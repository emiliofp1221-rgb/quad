/**
 * #8: keyboard focus must be visible on every button (WCAG 2.4.7, 1.4.11).
 *
 * The global :focus-visible rule draws a solid 2px ivy-600 outline, offset 2px.
 * It uses outline, not box-shadow, so the buttons' own resting shadow
 * (.btn-primary, .btn-secondary, .btn-accent) can't erase it. Mouse clicks
 * don't draw it. Guest pages only, so the spec runs without a backend.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'

const IVY_600 = 'rgb(31, 94, 71)' // #1f5e47

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((el) => el === document.activeElement)) return
  }
  throw new Error('never reached the target with Tab')
}

const focusLook = (el: Locator) =>
  el.evaluate((node) => {
    const s = getComputedStyle(node)
    return {
      style: s.outlineStyle,
      width: s.outlineWidth,
      color: s.outlineColor,
      offset: s.outlineOffset,
      shadow: s.boxShadow,
    }
  })

for (const path of ['/login', '/signup']) {
  test(`${path}: tabbing to primary and secondary buttons draws the outline`, async ({ page }) => {
    await page.goto(path)
    const primary = page.locator('form button[type="submit"]')
    const google = page.getByRole('button', { name: 'Continue with Google' })

    const resting = await focusLook(primary)
    expect(resting.style).toBe('none')

    for (const btn of [primary, google]) {
      await page.goto(path) // start each Tab walk from the top of the page
      // Tick the /signup age box so the walk matches a real sign-up.
      const age = page.getByRole('checkbox')
      if (await age.count()) await age.check()
      await tabTo(page, btn)
      const look = await focusLook(btn)
      expect(look.style).toBe('solid')
      expect(look.width).toBe('2px')
      expect(look.offset).toBe('2px')
      expect(look.color).toBe(IVY_600)
    }

    // Resting shadow is untouched when focused (done-when 6).
    const focusedShadow = (await focusLook(google)).shadow
    await page.locator('body').click({ position: { x: 1, y: 1 } })
    expect((await focusLook(google)).shadow).toBe(focusedShadow)
  })
}

test('/: an accent button (own box-shadow) draws the outline on keyboard focus', async ({ page }) => {
  await page.goto('/')
  const accent = page.locator('a.btn-accent').first()
  // A key press puts the page in keyboard mode, so a scripted focus() then
  // matches :focus-visible, the same as tabbing there.
  await page.keyboard.press('Tab')
  await accent.evaluate((el) => (el as HTMLElement).focus())
  expect(await accent.evaluate((el) => el.matches(':focus-visible'))).toBe(true)
  const look = await focusLook(accent)
  expect(look.style).toBe('solid')
  expect(look.color).toBe(IVY_600)
})

test('/login: a mouse click on a button does not draw the outline', async ({ page }) => {
  await page.route('**/auth/v1/**', (route) => route.abort())
  await page.goto('/login')
  // Press the mouse on the button without releasing: it takes focus from the
  // mouse, and nothing submits or navigates.
  const google = page.getByRole('button', { name: 'Continue with Google' })
  await google.hover()
  await page.mouse.down()
  expect(await google.evaluate((el) => el === document.activeElement)).toBe(true)
  expect((await focusLook(google)).style).toBe('none')
  await page.mouse.move(1, 1)
  await page.mouse.up()
})

test('/login: the brand-panel link uses the light outline on the dark panel', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
  await page.goto('/login')
  const link = page.locator('.auth-brand a').first()
  test.skip((await link.count()) === 0 || !(await link.isVisible()), 'no brand link at this size')
  await tabTo(page, link)
  const look = await focusLook(link)
  expect(look.style).toBe('solid')
  expect(look.color).toBe('rgb(250, 248, 243)') // paper #faf8f3
})
