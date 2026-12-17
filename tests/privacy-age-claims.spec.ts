import { test, expect } from '@playwright/test'

// #82: the privacy notice must describe the 13+ record Quad keeps for Google
// sign-ins (age_confirmations, #13) wherever it describes the age check, so the
// export section's "if you signed in with Google, the record of when you
// confirmed…" (#68) names something the categories already introduced.
// A claims spec: it scans the rendered notice for what it must and mustn't say.
// Guest page, no backend needed.

const textOf = async (loc: import('@playwright/test').Locator) =>
  ((await loc.textContent()) ?? '').replace(/\s+/g, ' ')

test.describe('/privacy: the Google 13+ record is disclosed', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/privacy')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  })

  test('the "Your age confirmation" category covers email sign-ups and Google sign-ins, and when Google users confirmed', async ({ page }) => {
    const item = page.locator('main li').filter({ has: page.locator('strong', { hasText: /^Your age confirmation\.$/ }) })
    await expect(item).toHaveCount(1)
    const text = await textOf(item)
    expect(text).toMatch(/email and password/i)
    expect(text).toMatch(/Google/)
    // The record the export section names: when you confirmed.
    expect(text).toMatch(/when you confirmed/i)
    expect(text).toMatch(/first sign-in/i)
  })

  test('the export section names no age record the categories section does not introduce', async ({ page }) => {
    const main = page.locator('main.mk-legal')
    const exportItem = main.locator('li', { hasText: /13 or older/ }).filter({ hasText: /Google/ })
    const categoryItem = main.locator('li').filter({ has: page.locator('strong', { hasText: /^Your age confirmation\.$/ }) })
    // Every left-out bullet about the age record is about Google sign-ins…
    const exportText = await textOf(exportItem.last())
    expect(exportText).toMatch(/when you confirmed/i)
    // …and the category introduces that same record, by the same name.
    const categoryText = await textOf(categoryItem)
    expect(categoryText).toMatch(/Google/)
    expect(categoryText).toMatch(/when you confirmed/i)
  })

  test('the Age section says Google sign-ins are asked, not only the sign-up form', async ({ page }) => {
    const section = page.locator('section', { has: page.locator('h2#age') })
    await expect(section).toHaveCount(1)
    const text = await textOf(section)
    expect(text).toMatch(/Google/)
    expect(text).toMatch(/before you can use Quad/i)
    expect(text).not.toMatch(/^Age ?Quad is for people 13 or older\. The sign-up form asks/)
  })

  test('the notice never claims to collect a birth date or exact age', async ({ page }) => {
    const text = await textOf(page.locator('main.mk-legal'))
    expect(text).not.toMatch(/birth ?(date|day)|date of birth|exact age|your age is/i)
  })
})
