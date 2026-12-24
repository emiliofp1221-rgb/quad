/**
 * Before and after pictures for work item #204 (fields). Nothing in the app
 * loads this file, and the test suite doesn't run it. To take a set:
 *
 *   cp docs/quad/revamp/fields-204/capture.ts tests/zz-204-capture.spec.ts
 *   SHOTS=<outDir> npx playwright test tests/zz-204-capture.spec.ts --retries=0
 *   rm tests/zz-204-capture.spec.ts
 *
 * Everyone here is invented. The "essay" pictures need the local test database.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SCREENS, type Screen } from './support/field-screens'
import { makeEssay, openEssay } from './support/field-essay'

const OUT = resolve(process.env.SHOTS ?? 'test-results/shots-204')
mkdirSync(OUT, { recursive: true })

/** The window is stretched to the page: `fullPage` turns touch off. */
async function shoot(page: Page, name: string, whole = true) {
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.evaluate(async () => { await document.fonts.ready })
  const { width } = page.viewportSize()!
  if (whole) {
    const h = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.setViewportSize({ width, height: Math.min(Math.max(h, 600), 16000) })
  }
  await page.waitForTimeout(400)
  let last = await page.screenshot()
  for (let i = 0; i < 4; i++) {
    const next = await page.screenshot()
    if (next.equals(last)) break
    last = next
  }
  writeFileSync(join(OUT, `${name}.png`), last)
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  console.log(`${name}: sideways ${over}`)
}

const ALL: Screen[] = ['signup', 'onboarding', 'profile', 'dialog', 'people', 'chat', 'aid', 'decisions', 'materials']
const LOOKS: { width: number; touch: boolean; screens: Screen[] }[] = [
  { width: 320, touch: true, screens: [...ALL, 'aid-read-only', 'decisions-read-only'] },
  { width: 375, touch: true, screens: [...ALL, 'join', 'counselor-invite', 'settings'] },
  { width: 1024, touch: true, screens: ['people'] },
  { width: 1360, touch: false, screens: [...ALL, 'settings'] },
]

for (const { width, touch, screens } of LOOKS) {
  test.describe(`${width}`, () => {
    test.use({
      viewport: { width, height: width < 600 ? 812 : 900 }, hasTouch: touch, isMobile: touch,
      locale: 'en-US', timezoneId: 'America/New_York', reducedMotion: 'reduce',
    } as Parameters<typeof test.use>[0])
    test.beforeEach(async ({ page }) => page.clock.setFixedTime(new Date('2026-12-27T15:00:00-05:00')))

    for (const s of screens) {
      test(`${s}`, async ({ page }) => {
        await SCREENS[s](page)
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch)
        await shoot(page, `${s}-${width}`, !['dialog', 'materials', 'chat'].includes(s))
      })
    }

    if (width === 375) {
      test('signup-error', async ({ page }) => {
        await SCREENS.signup(page)
        await page.locator('form').first().evaluate((f: HTMLFormElement) => { f.noValidate = true })
        for (const f of await page.locator('.auth-card .input').all()) {
          const type = await f.getAttribute('type')
          await f.fill(type === 'email' ? 'nora@example.test' : type === 'password' ? 'invented-pass-1' : 'Nora Whitfield')
        }
        await page.getByRole('button', { name: 'Create account' }).click()
        await expect(page.locator('.field-check + .field-error')).toBeVisible()
        await shoot(page, 'signup-error-375')
      })
    }

    if (width === 375 || width === 1360) {
      for (const [name, path] of [['home', '/'], ['counselors', '/for-counselors'], ['pricing', '/pricing']]) {
        test(`web-${name}`, async ({ page }) => {
          test.setTimeout(240_000)
          await page.goto(path)
          await page.locator('.mk .btn:visible').first().waitFor()
          // Scroll through once so sections that appear on scroll have appeared.
          await page.evaluate(async () => {
            for (let y = 0; y < document.documentElement.scrollHeight; y += 400) {
              window.scrollTo({ top: y, behavior: 'instant' })
              await new Promise((r) => setTimeout(r, 60))
            }
            window.scrollTo({ top: 0, behavior: 'instant' })
          })
          await shoot(page, `web-${name}-${width}`)
        })
      }
    }
  })
}

test('states', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 })
  await SCREENS.profile(page)
  const names = ['Rest', 'Hover', 'Focused', 'Invalid', 'Invalid-focused', 'Disabled']
  await page.evaluate((names) => {
    const field = (kind: string, s: string, on: string) => {
      const at = `id="${on}-${kind}-${s}" class="${kind}" ${s.startsWith('Invalid') ? 'aria-invalid="true"' : ''} ${s === 'Disabled' ? 'disabled' : ''}`
      const el = kind === 'select' ? `<select ${at}><option>Drafting</option></select>`
        : kind === 'textarea' ? `<textarea ${at}>Two lines of notes</textarea>` : `<input ${at} value="Nora Whitfield">`
      return `<label class="field"><span class="field-label">${s.replace('-', ', ')}</span>${el}</label>`
    }
    document.body.innerHTML = ['surface', 'surface-page'].map((on) =>
      `<div style="background:var(--${on});padding:28px;display:grid;gap:22px 18px;grid-template-columns:repeat(6,1fr)">${
        ['input', 'select', 'textarea'].map((k) => names.map((s) => field(k, s, on)).join('')).join('')}</div>`).join('')
  }, names)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument')
  for (const on of ['surface', 'surface-page']) for (const kind of ['input', 'select', 'textarea']) {
    for (const [s, forced] of [['Hover', ['hover']], ['Focused', ['focus', 'focus-visible']], ['Invalid-focused', ['focus', 'focus-visible']]] as const) {
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `#${on}-${kind}-${s}` })
      await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [...forced] })
    }
  }
  await shoot(page, 'states')
})

test.describe('essay', () => {
  const essay = makeEssay(test)
  for (const [width, touch] of [[320, true], [375, true], [1360, false]] as const) {
    test.describe(`${width}`, () => {
      test.use({ viewport: { width, height: width < 600 ? 812 : 900 }, hasTouch: touch, isMobile: touch })
      test('page', async ({ page }) => {
        test.setTimeout(100_000)
        await openEssay(page, essay)
        await shoot(page, `essay-${width}`)
      })
    })
  }
})
