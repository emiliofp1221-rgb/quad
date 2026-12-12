/**
 * Desktop brand link focus ring on /login and /signup (work item #37).
 *
 * The "Quad" link (.auth-brand-word) is a flex item of the column flex panel .auth-brand.
 * With the default align-items: stretch, the link box, and so its focus outline, was as
 * wide as the whole aside (~471px at 1360). The link must hug the logo and wordmark.
 * No backend is needed.
 */
import { test, expect, type Page } from '@playwright/test'

const PATHS = ['/login', '/signup'] as const

async function tabTo(page: Page, name: string) {
  const link = page.locator('.auth-brand').getByRole('link', { name, exact: true })
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('Tab')
    if (await link.evaluate((el) => el === document.activeElement)) return link
  }
  throw new Error(`Tab never reached the ${name} brand link`)
}

for (const path of PATHS) {
  test.describe(path, () => {
    test('at 1360 the focused Quad brand link hugs the logo and wordmark', async ({ page }) => {
      await page.setViewportSize({ width: 1360, height: 900 })
      await page.goto(path)
      const link = await tabTo(page, 'Quad')
      await expect(link).toBeFocused()

      const lb = (await link.boundingBox())!
      const ab = (await page.locator('.auth-brand').boundingBox())!
      expect(lb.width).toBeLessThan(200)
      expect(lb.width).toBeLessThan(ab.width / 2)

      // The link still sits at the panel's top-left, inside its 48px padding.
      expect(Math.round(lb.x - ab.x)).toBe(48)
      expect(Math.round(lb.y - ab.y)).toBe(48)

      // The ring is drawn, in paper on the dark panel (app.css .auth-brand :focus-visible).
      const ring = await link.evaluate((el) => {
        const s = getComputedStyle(el)
        const probe = document.createElement('span')
        probe.style.color = 'var(--paper)'
        document.body.appendChild(probe)
        const paper = getComputedStyle(probe).color
        probe.remove()
        return { style: s.outlineStyle, color: s.outlineColor, paper }
      })
      expect(ring.style).not.toBe('none')
      expect(ring.color).toBe(ring.paper)
    })
  })
}
