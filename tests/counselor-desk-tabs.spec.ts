/**
 * Work item #17: the "Desk stops" tabs on /for-counselors sat inside the
 * keyed `.ed-dock`, so every pick remounted the dock and dropped keyboard
 * focus to <body>. These checks hold the tab pattern in place: focus stays on
 * the chosen tab, arrows/Home/End move and select, one tab stop, a named
 * tabpanel, and a hit area of at least 24x24 px.
 *
 * Guest page only, so no sign-up is needed.
 */
import { test, expect, type Page } from '@playwright/test'

const STOPS = ['The folders', 'In the margins', 'The letter tray', 'The calendar', 'The note card']

async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/for-counselors')
  const list = page.getByRole('tablist', { name: 'Desk stops' })
  await list.scrollIntoViewIfNeeded()
  await expect(list.getByRole('tab')).toHaveCount(5)
  return list
}

const activeInfo = (page: Page) =>
  page.evaluate(() => ({
    tag: document.activeElement?.tagName,
    role: document.activeElement?.getAttribute('role'),
    label: document.activeElement?.getAttribute('aria-label'),
  }))

for (const width of [320, 1280]) {
  test.describe(`at ${width}px`, () => {
    test('Enter, Space and click keep focus on the chosen tab', async ({ page }) => {
      const list = await open(page, width)
      const labels = await list.getByRole('tab').evaluateAll((els) =>
        els.map((e) => e.getAttribute('aria-label')),
      )
      expect(labels.length).toBe(5)

      for (const [i, key] of [
        [1, 'Enter'],
        [3, 'Space'],
      ] as const) {
        const tab = list.getByRole('tab', { name: labels[i]! })
        await tab.focus()
        await page.keyboard.press(key)
        await expect(tab).toHaveAttribute('aria-selected', 'true')
        expect(await activeInfo(page)).toMatchObject({ role: 'tab', label: labels[i] })
      }

      const clicked = list.getByRole('tab', { name: labels[4]! })
      await clicked.click()
      await expect(clicked).toHaveAttribute('aria-selected', 'true')
      expect(await activeInfo(page)).toMatchObject({ role: 'tab', label: labels[4] })
    })

    test('arrow keys, Home and End move focus and selection', async ({ page }) => {
      const list = await open(page, width)
      const labels = (await list.getByRole('tab').evaluateAll((els) =>
        els.map((e) => e.getAttribute('aria-label')),
      )) as string[]

      await list.getByRole('tab', { name: labels[0] }).focus()
      const steps: Array<[string, number]> = [
        ['ArrowRight', 1],
        ['ArrowRight', 2],
        ['ArrowLeft', 1],
        ['ArrowLeft', 0],
        ['ArrowLeft', 4], // wraps to the last
        ['ArrowRight', 0], // wraps to the first
        ['End', 4],
        ['Home', 0],
      ]
      for (const [key, want] of steps) {
        await page.keyboard.press(key)
        const tab = list.getByRole('tab', { name: labels[want] })
        await expect(tab, `${key} -> ${labels[want]}`).toHaveAttribute('aria-selected', 'true')
        const info = await activeInfo(page)
        expect(info.tag, `${key} kept focus`).not.toBe('BODY')
        expect(info).toMatchObject({ role: 'tab', label: labels[want] })
      }
    })

    test('only the selected tab is in the Tab order', async ({ page }) => {
      const list = await open(page, width)
      const tabs = list.getByRole('tab')
      await tabs.nth(2).click()
      const indexes = await tabs.evaluateAll((els) => els.map((e) => (e as HTMLElement).tabIndex))
      expect(indexes).toEqual([-1, -1, 0, -1, -1])

      await page.keyboard.press('Tab')
      const info = await activeInfo(page)
      expect(info.tag).not.toBe('BODY')
      expect(info.role).not.toBe('tab')
    })

    test('the dock is a tabpanel named by the selected tab', async ({ page }) => {
      const list = await open(page, width)
      const tabs = list.getByRole('tab')
      await tabs.nth(1).click()

      const panel = page.getByRole('tabpanel')
      await expect(panel).toHaveCount(1)
      const panelId = await panel.getAttribute('id')
      expect(panelId).toBeTruthy()

      const wiring = await tabs.evaluateAll((els) =>
        els.map((e) => ({
          id: e.id,
          controls: e.getAttribute('aria-controls'),
          selected: e.getAttribute('aria-selected'),
        })),
      )
      for (const w of wiring) {
        expect(w.id).toBeTruthy()
        expect(w.controls).toBe(panelId)
      }
      expect(wiring.filter((w) => w.selected === 'true')).toHaveLength(1)
      expect(new Set(wiring.map((w) => w.id)).size).toBe(5)

      const name = await tabs.nth(1).getAttribute('aria-label')
      await expect(panel).toHaveAttribute('aria-labelledby', wiring[1].id)
      await expect(page.getByRole('tabpanel', { name: name! })).toBeVisible()
    })

    test('each tab target is at least 24x24 px', async ({ page }) => {
      const list = await open(page, width)
      const tabs = list.getByRole('tab')
      for (let i = 0; i < 5; i++) {
        const box = await tabs.nth(i).boundingBox()
        expect(box, `tab ${i}`).not.toBeNull()
        expect(box!.width, `tab ${i} width`).toBeGreaterThanOrEqual(24)
        expect(box!.height, `tab ${i} height`).toBeGreaterThanOrEqual(24)
      }
    })
  })
}

test('picking a spot on the desk still updates the dock and the selected tab', async ({
  page,
}) => {
  const list = await open(page, 1280)
  const labels = (await list.getByRole('tab').evaluateAll((els) =>
    els.map((e) => e.getAttribute('aria-label')),
  )) as string[]
  expect(labels).toEqual(STOPS)

  const blurb = page.locator('.ed-dock-blurb')
  const before = await blurb.innerText()
  await page.locator('.mk-scene').getByRole('button', { name: 'In the margins', exact: true }).first().click()
  await expect(list.getByRole('tab', { name: 'In the margins' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(blurb).not.toHaveText(before)
  const info = await activeInfo(page)
  expect(info.role, 'focus stayed on the desk spot').not.toBe('tab')
  expect(info.label).toBe('In the margins')
})

test('re-picking the selected tab does not pull focus off a later desk pick', async ({ page }) => {
  // Review #99: Enter on the already-selected tab left a stale "focus the tab"
  // flag, so the next desk pick yanked focus from the desk onto the tab.
  const list = await open(page, 1280)
  const margins = list.getByRole('tab', { name: 'In the margins' })
  await margins.click()
  await expect(margins).toHaveAttribute('aria-selected', 'true')
  await margins.focus()
  await page.keyboard.press('Enter')
  await expect(margins).toHaveAttribute('aria-selected', 'true')

  const spot = page.locator('.mk-scene').getByRole('button', { name: 'The calendar', exact: true }).first()
  await spot.click()
  await expect(list.getByRole('tab', { name: 'The calendar' })).toHaveAttribute('aria-selected', 'true')
  const info = await activeInfo(page)
  expect(info.role, 'focus stayed off the tabs').not.toBe('tab')
  expect(info.label).toBe('The calendar')
})

test('arrow keys with Alt, Ctrl or Meta are left to the browser', async ({ page }) => {
  const list = await open(page, 1280)
  const folders = list.getByRole('tab', { name: 'The folders' })
  await folders.click()
  for (const key of ['Alt+ArrowRight', 'Control+ArrowRight', 'Meta+End']) {
    await page.keyboard.press(key)
    await expect(folders, key).toHaveAttribute('aria-selected', 'true')
  }
})

test('Enter on the initially selected tab, then Enter on a desk spot, keeps focus on the spot', async ({
  page,
}) => {
  // Review #108: keyboard-only path for the stale-flag regression.
  const list = await open(page, 1280)
  const selected = list.locator('[role="tab"][aria-selected="true"]')
  await expect(selected).toHaveCount(1)
  const startLabel = await selected.getAttribute('aria-label')
  await selected.focus()
  await page.keyboard.press('Enter')
  await expect(list.getByRole('tab', { name: startLabel! })).toHaveAttribute('aria-selected', 'true')

  const target = STOPS.find((s) => s !== startLabel)!
  const blurb = page.locator('.ed-dock-blurb')
  const before = await blurb.innerText()
  const spot = page.locator('.mk-scene').getByRole('button', { name: target, exact: true }).first()
  await spot.focus()
  await page.keyboard.press('Enter')
  await expect(list.getByRole('tab', { name: target })).toHaveAttribute('aria-selected', 'true')
  await expect(blurb).not.toHaveText(before)
  const info = await activeInfo(page)
  expect(info.role, 'focus stayed off the tabs').not.toBe('tab')
  expect(info.label).toBe(target)
})
