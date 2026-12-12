/**
 * Work item #20: on '/', the "Tour stops" dots (role="tablist") sit inside
 * `.ed-dock`, which is keyed on the active stop. Each pick remounted the dots,
 * so keyboard focus fell to <body> (the same mechanism as #17 on
 * /for-counselors). These specs pin that focus stays on the picked dot, that
 * Tab moves on from there, and that scene picks keep their own focus.
 *
 * Guest page only, so no sign-up and no backend are needed.
 */
import { test, expect, type Page } from '@playwright/test'

const WIDTHS = [320, 1280]

async function openTour(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/')
  const tabs = page.getByRole('tablist', { name: 'Tour stops' }).getByRole('tab')
  await expect(tabs).toHaveCount(6)
  return tabs
}

/** Index of the last tab that is not selected (always >= 1, so a dot sits before it). */
async function unselectedIndex(page: Page): Promise<number> {
  const tabs = page.getByRole('tablist', { name: 'Tour stops' }).getByRole('tab')
  const n = await tabs.count()
  for (let i = n - 1; i >= 0; i--) {
    if ((await tabs.nth(i).getAttribute('aria-selected')) !== 'true') return i
  }
  throw new Error('every tab selected')
}

async function activeInfo(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return {
      tag: el?.tagName ?? null,
      role: el?.getAttribute('role') ?? null,
      label: el?.getAttribute('aria-label') ?? null,
      selected: el?.getAttribute('aria-selected') ?? null,
      focusVisible: el ? el.matches(':focus-visible') : false,
    }
  })
}

for (const width of WIDTHS) {
  for (const key of ['Enter', ' '] as const) {
    test(`${width}px: ${key === ' ' ? 'Space' : 'Enter'} on a tour dot keeps focus on that dot`, async ({
      page,
    }) => {
      const tabs = await openTour(page, width)
      const i = await unselectedIndex(page)
      const target = tabs.nth(i)
      const label = await target.getAttribute('aria-label')

      // Reach it by keyboard: focus the dot before it, then Tab onto it.
      await tabs.nth(i - 1).focus()
      await page.keyboard.press('Tab')
      await expect(target).toBeFocused()
      await page.keyboard.press(key)

      await expect(target).toHaveAttribute('aria-selected', 'true')
      // The place name in the dock shows the picked stop.
      await expect(page.locator('.ed-place')).toContainText(label!)
      const info = await activeInfo(page)
      expect(info.tag, 'focus fell off the tab').toBe('BUTTON')
      expect(info.role).toBe('tab')
      expect(info.label).toBe(label)
      expect(info.selected).toBe('true')
      expect(info.focusVisible, 'focus ring should stay visible').toBe(true)
    })
  }

  test(`${width}px: Tab after a pick moves to the next dot, not the top of the page`, async ({
    page,
  }) => {
    const tabs = await openTour(page, width)
    // Pick the first dot so there is a "next" one after it.
    await tabs.nth(0).focus()
    // The auto-tour may already sit on stop 0; pick 1 first, then 0, so a real change happens.
    await tabs.nth(1).press('Enter')
    await tabs.nth(0).focus()
    await page.keyboard.press('Enter')
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Tab')
    const next = await tabs.nth(1).getAttribute('aria-label')
    const info = await activeInfo(page)
    expect(info.role).toBe('tab')
    expect(info.label).toBe(next)
  })
}

for (const width of WIDTHS) {
  // Reviews #121/#122: the auto-tour ticks every 5.2 s until the visitor picks
  // something. Focusing a dot is not a pick, so a tick used to remount the
  // keyed dock under a keyboard user resting on a dot.
  test(`${width}px: the auto-tour does not pull focus off a dot that only has focus`, async ({
    page,
  }) => {
    await page.clock.install()
    const tabs = await openTour(page, width)
    // Pin the dot by its label: attribute-filtered locators re-resolve.
    const label = (await tabs.nth(2).getAttribute('aria-label'))!
    const target = page.getByRole('tab', { name: label, exact: true })
    await tabs.nth(1).focus()
    await page.keyboard.press('Tab')
    await expect(target).toBeFocused()
    // textContent, not innerText: .ed-place is uppercased by CSS.
    const place = (await page.locator('.ed-place').textContent())!

    await page.clock.runFor(5200 * 3 + 600)

    const info = await activeInfo(page)
    expect(info.tag, 'focus fell off the tab').toBe('BUTTON')
    expect(info.role).toBe('tab')
    expect(info.label).toBe(label)
    // Focusing alone is not a pick: the stop and the scene hint stay as they were.
    await expect(page.locator('.ed-place')).toHaveText(place)
    await expect(page.locator('.mk-scene-hint')).toBeVisible()
  })
}

test('the auto-tour still advances while focus is outside the tour', async ({ page }) => {
  await page.clock.install()
  await openTour(page, 1280)
  const place = (await page.locator('.ed-place').textContent())!
  await page.clock.runFor(5200 + 300)
  await expect(page.locator('.ed-place')).not.toHaveText(place)
})

test('clicking a dot still updates the place, title, blurb and mock', async ({ page }) => {
  const tabs = await openTour(page, 1280)
  const i = await unselectedIndex(page)
  const before = {
    title: await page.locator('.ed-dock-copy h3').innerText(),
    blurb: await page.locator('.ed-dock-blurb').innerText(),
    mock: await page.locator('.ed-dock-mock').innerHTML(),
  }
  await tabs.nth(i).click()
  await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.ed-place')).toContainText((await tabs.nth(i).getAttribute('aria-label'))!)
  await expect(page.locator('.ed-dock-copy h3')).not.toHaveText(before.title)
  await expect(page.locator('.ed-dock-blurb')).not.toHaveText(before.blurb)
  expect(await page.locator('.ed-dock-mock').innerHTML()).not.toBe(before.mock)
  // Exactly one selected tab.
  await expect(page.locator('.ed-dots [role="tab"][aria-selected="true"]')).toHaveCount(1)
})

test('re-picking the selected dot, then a scene spot, leaves focus on the scene spot', async ({
  page,
}) => {
  const tabs = await openTour(page, 1280)
  const i = await unselectedIndex(page)
  await tabs.nth(i).focus()
  await page.keyboard.press('Enter')
  await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true')
  // Press Enter again on the already-selected dot: no change happens.
  await page.keyboard.press('Enter')

  // A scene spot (role="button" <g>) other than the current stop.
  const spotId = await page
    .locator('.mk-scene [data-spot][aria-pressed="false"]')
    .first()
    .getAttribute('data-spot')
  const spot = page.locator(`.mk-scene [data-spot="${spotId}"]`)
  const current = await page.locator('.ed-place').innerText()
  await spot.focus()
  await page.keyboard.press('Enter')
  await expect(spot).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.ed-place')).not.toHaveText(current)
  const info = await activeInfo(page)
  expect(info.role, 'focus was pulled onto a tab').not.toBe('tab')
  await expect(spot).toBeFocused()
})
