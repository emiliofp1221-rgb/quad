/**
 * Work item #36: below 900px, ui.css turns every `.row` into a wrapping flex
 * row and gives its first child `flex: 1 1 100%`. On the marketing pages the
 * mock rows lead with a round `.ed-ava`, so the avatar grew into a full-width
 * bar 24px tall above the name instead of a 24px circle beside it.
 *
 * These specs measure every row-leading avatar in the tour mocks on '/'
 * (Student Center, Bulletin Board) and on '/for-counselors' (every desk stop,
 * plus the static roster figure): a 24x24 circle on the same line as, and to
 * the left of, the name that follows it. 1360px is the regression guard.
 *
 * Guest pages only, so no sign-up and no backend are needed.
 */
import { test, expect, type Page, type Locator } from '@playwright/test'

const WIDTHS = [320, 375, 1360]

const PAGES = [
  { path: '/', tabs: 'Tour stops', stops: ['Student Center', 'The Bulletin Board'] },
  {
    path: '/for-counselors',
    tabs: 'Desk stops',
    stops: ['The folders', 'In the margins', 'The letter tray', 'The calendar', 'The note card'],
  },
]

type Measure = {
  ava: { x: number; y: number; width: number; height: number }
  name: { x: number; y: number; width: number; height: number }
  radius: number
  label: string
}

/** Measure every `.ed-ava` that leads a `.row` inside `scope`, with the element after it. */
async function measureRows(scope: Locator): Promise<Measure[]> {
  return scope.evaluate((root) => {
    const out: Measure[] = []
    for (const ava of root.querySelectorAll<HTMLElement>('.row > .ed-ava:first-child')) {
      const name = ava.nextElementSibling as HTMLElement
      const a = ava.getBoundingClientRect()
      const n = name.getBoundingClientRect()
      out.push({
        ava: { x: a.x, y: a.y, width: a.width, height: a.height },
        name: { x: n.x, y: n.y, width: n.width, height: n.height },
        radius: parseFloat(getComputedStyle(ava).borderTopLeftRadius),
        label: `${ava.textContent?.trim()} / ${name.textContent?.trim().slice(0, 30)}`,
      })
    }
    return out
  })
}

function expectCircleBesideName(rows: Measure[], where: string) {
  expect(rows.length, `${where}: no avatar rows found`).toBeGreaterThan(0)
  for (const r of rows) {
    const at = `${where} [${r.label}]`
    expect(Math.abs(r.ava.width - 24), `${at} width ${r.ava.width}`).toBeLessThanOrEqual(1)
    expect(Math.abs(r.ava.height - 24), `${at} height ${r.ava.height}`).toBeLessThanOrEqual(1)
    expect(r.radius, `${at} border-radius`).toBeGreaterThanOrEqual(12)
    // Same line: the avatar starts above the name's bottom edge and the name
    // starts above the avatar's bottom edge.
    expect(r.ava.y, `${at} avatar is below the name`).toBeLessThan(r.name.y + r.name.height)
    expect(r.name.y, `${at} name is below the avatar`).toBeLessThan(r.ava.y + r.ava.height)
    // Beside it, to the left.
    expect(r.ava.x + r.ava.width, `${at} avatar overlaps the name`).toBeLessThanOrEqual(r.name.x + 0.5)
  }
}

async function open(page: Page, path: string, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await page.goto(path)
  await expect(page.locator('h1').first()).toBeVisible()
}

for (const width of WIDTHS) {
  for (const p of PAGES) {
    test(`${width}px ${p.path}: tour avatars are 24px circles beside the name`, async ({ page }) => {
      await open(page, p.path, width)
      const tabs = page.getByRole('tablist', { name: p.tabs })
      for (const stop of p.stops) {
        // Clicking a dot focuses it, which also holds the auto-tour still.
        const tab = tabs.getByRole('tab', { name: stop, exact: true })
        await tab.click()
        await expect(tab).toHaveAttribute('aria-selected', 'true')
        const mock = page.locator('.ed-dock-mock')
        const rows = await measureRows(mock)
        if (rows.length === 0) continue // a stop whose mock has no avatar rows
        expectCircleBesideName(rows, `${p.path} ${stop}`)
      }
    })
  }

  test(`${width}px /for-counselors: avatar rows outside the tour are 24px circles beside the name`, async ({
    page,
  }) => {
    await open(page, '/for-counselors', width)
    const rows = await measureRows(page.locator('main, body').first())
    const outside = await page.evaluate(
      () =>
        [...document.querySelectorAll('.row > .ed-ava:first-child')].filter(
          (el) => !el.closest('.ed-dock-mock'),
        ).length,
    )
    expect(outside, 'expected the static roster figure').toBeGreaterThan(0)
    expectCircleBesideName(rows, '/for-counselors page')
  })
}

test('every tour page above has at least one avatar row in the stops listed', async ({ page }) => {
  // Guards the `continue` above: the student stops must really hold avatar rows.
  await open(page, '/', 375)
  const tabs = page.getByRole('tablist', { name: 'Tour stops' })
  for (const stop of ['Student Center', 'The Bulletin Board']) {
    await tabs.getByRole('tab', { name: stop, exact: true }).click()
    expect((await measureRows(page.locator('.ed-dock-mock'))).length, stop).toBe(3)
  }
})
