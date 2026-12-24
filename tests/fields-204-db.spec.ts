/**
 * Work item #204: the essay page's compact fields (status menu, comment box,
 * linked note) on touch and with a mouse. Real local database, because the
 * essay editor doesn't open on a stub. The rest is in fields-204.spec.ts.
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeEssay, openEssay } from './support/field-essay'
import { expectFocusOutline, expectTouchFields, fontSize, height } from './support/field-checks'

const essay = makeEssay(test)
test.setTimeout(120_000)

for (const width of [320, 1024]) {
  test.describe(`touch, ${width}px`, () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width, height: 812 } })
    test('status menu, comment box and note are finger-sized with 16px text', async ({ page }) => {
      await openEssay(page, essay)
      await expectTouchFields(page)
      const status = page.locator('.editor-tools .select')
      expect(await height(status)).toBe(44)
      // The longest status is set; the whole menu stays inside its column.
      const [menu, column] = [(await status.boundingBox())!, (await page.locator('.editor-tools').boundingBox())!]
      expect(menu.x + menu.width).toBeLessThanOrEqual(column.x + column.width + 0.5)
      for (const box of ['.composer-input', '.enote-body']) {
        await expect(page.locator(box).first(), box).toHaveCSS('min-height', '44px')
        expect(await fontSize(page.locator(box).first()), box).toBeGreaterThanOrEqual(16)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
      for (const f of ['.editor-tools .select', '.composer-input', '.enote-body']) {
        await expectFocusOutline(page, page.locator(f).first(), f)
      }
    })
  })
}

test.describe('mouse', () => {
  test.use({ viewport: { width: 1360, height: 900 } })
  test('compact sizes are as before, and the outline is whole', async ({ page }) => {
    await openEssay(page, essay)
    expect(await height(page.locator('.editor-tools .select'))).toBe(32)
    await expect(page.locator('.composer-input').first()).toHaveCSS('min-height', '42px')
    await expect(page.locator('.enote-body')).toHaveCSS('min-height', '44px')
    expect(await fontSize(page.locator('.enote-body'))).toBe(13)
    for (const f of ['.editor-tools .select', '.composer-input', '.enote-body']) {
      await expectFocusOutline(page, page.locator(f).first(), f)
    }
  })
})

test('no field sets its height inline, where the touch size could not reach it', () => {
  // Only one of the two essay status menus shows at a time, so check both here.
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const src = readFileSync(resolve(root, 'src/app/essays/workbench/EssayWorkbench.tsx'), 'utf8')
  const menus = [...src.matchAll(/<select\b[\s\S]*?aria-label="(Version|Essay) status"/g)].map((m) => m[0])
  expect(menus).toHaveLength(2)
  for (const m of menus) {
    expect(m).toContain('select-sm')
    expect(m).not.toMatch(/height/)
  }
})
