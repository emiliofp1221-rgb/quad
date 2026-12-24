/**
 * Work item #204, slice 2 of the revamp: form fields follow the design rules
 * (docs/quad/design-rules.md, C2, C4, P1, P2) in the app.
 *
 * Sizes are written out on purpose: they are the rule, so a changed token must
 * fail. Colours are compared with the token they should come from.
 *
 * Backend: stubbed (support/field-screens.ts). The essay page's fields are measured in
 * fields-204-db.spec.ts, which needs the local database.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SCREENS, type Screen } from './support/field-screens'
import {
  FIELDS, clippedBy, expectFocusOutline, expectTouchFields, fontSize, height, isCoarse, look, token,
} from './support/field-checks'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
/** Width of text set in the element's own font. */
const textWidth = (el: Locator, text: string) =>
  el.evaluate((e, text) => {
    const c = document.createElement('canvas').getContext('2d')!
    const s = getComputedStyle(e)
    c.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
    return c.measureText(text).width
  }, text)

/** A field of this kind in an open dialog. */
async function inDialog(page: Page, kind: '.input' | '.select' | '.textarea') {
  await SCREENS[kind === '.select' ? 'materials' : 'dialog'](page)
  return page.getByRole('dialog').locator(kind).last()
}

const FORM_SCREENS: Screen[] = [
  'signup', 'join', 'counselor-invite', 'onboarding', 'profile', 'dialog', 'people', 'chat', 'aid', 'decisions', 'materials', 'settings',
]

for (const width of [320, 375, 1024]) {
  test.describe(`touch screen, ${width}px wide`, () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width, height: 812 } })
    for (const s of FORM_SCREENS) {
      test(`${s}: every field is finger-sized with 16px text, and nothing scrolls sideways`, async ({ page }) => {
        await SCREENS[s](page)
        await expectTouchFields(page)
        expect(await sideways(page)).toBe(0)
      })
    }

    test('permission menus: 44px, and "Comment" fits', async ({ page }) => {
      await SCREENS.people(page)
      const menu = page.locator('.perm-row .select').first()
      expect(await height(menu)).toBe(44)
      const room = await menu.evaluate((e) => {
        const s = getComputedStyle(e)
        return e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
      })
      expect(await textWidth(menu, 'Comment')).toBeLessThanOrEqual(room)
      // Neither the row nor its grid scrolls sideways.
      expect(await page.locator('.perm-grid, .perm-row').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).length)).toBe(0)
    })

    test('money fields show their edge at rest, and the $ clears the figure', async ({ page }) => {
      await SCREENS.decisions(page)
      const field = page.locator('.money-input').first()
      expect(await height(field)).toBe(44)
      const edge = await token(page, '--field-border')
      expect((await look(field)).border).toBe(`1px ${edge}`)
      expect((await look(field)).background).toBe(await token(page, '--surface'))
      const gap = await page.locator('.money-field').first().evaluate((f) => {
        const input = f.querySelector('input')!
        const figure = input.getBoundingClientRect().left + input.clientLeft + parseFloat(getComputedStyle(input).paddingLeft)
        return figure - f.querySelector('.money-prefix')!.getBoundingClientRect().right
      })
      expect(gap).toBeGreaterThanOrEqual(0)
      // "True net / yr" sits in the same row and matches.
      expect(await height(page.locator('.sat-total').first())).toBe(44)

      await SCREENS.aid(page)
      expect((await look(page.locator('.aid-costs .cost-input').first())).border).toBe(`1px ${edge}`)
    })

    if (width < 768) {
      test('Aid: the three labels in a row line up, and the switch is level with the fields', async ({ page }) => {
        await SCREENS.aid(page)
        const row = page.locator('.aid-costs tbody tr').first()
        const tops = await row.locator('.aid-fee-cell, .aid-waived-cell, .aid-net-cell').locator('.aid-cell-label')
          .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top))
        expect(tops).toHaveLength(3)
        expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1)
        const mid = async (l: Locator) => { const b = (await l.boundingBox())!; return b.y + b.height / 2 }
        expect(Math.abs((await mid(row.locator('.switch'))) - (await mid(row.locator('.cost-input').first())))).toBeLessThanOrEqual(1)
      })
    }

    test('a one-line message box and Send are the same height', async ({ page }) => {
      await SCREENS.chat(page)
      expect(await height(page.locator('.chat-composer .textarea'))).toBe(44)
      expect(await height(page.locator('.chat-composer .btn'))).toBe(44)
    })
  })
}

test.describe('sign-up on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } })
  test('the 13+ row is 44px and its words tick the box; the Terms line stays above Create account', async ({ page }) => {
    await SCREENS.signup(page)
    const row = page.locator('.field-check')
    expect(await height(row)).toBeGreaterThanOrEqual(44)
    const box = (await row.boundingBox())!
    // The far end of the row, near its top edge: still part of the target.
    await page.touchscreen.tap(box.x + box.width - 6, box.y + 4)
    await expect(row.getByRole('checkbox')).toBeChecked()

    const terms = (await page.locator('p').filter({ has: page.locator('a[href="/terms"]') }).boundingBox())!
    const create = (await page.locator('button[type="submit"]').boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(terms.y)
    expect(terms.y + terms.height).toBeLessThanOrEqual(create.y)
  })
})

test.describe('narrow window with a mouse', () => {
  test.use({ viewport: { width: 700, height: 812 } })
  test('fields keep 16px text, at mouse height', async ({ page }) => {
    await SCREENS.profile(page)
    expect(await isCoarse(page)).toBe(false)
    const input = page.locator('.profile-fields .input').first()
    expect(await fontSize(input)).toBe(16)
    expect(await height(input)).toBe(44)
  })
})

test.describe('mouse, 1360px', () => {
  test.use({ viewport: { width: 1360, height: 900 } })

  test('field heights', async ({ page }) => {
    expect(await height(await inDialog(page, '.input'))).toBe(44)
    expect(await isCoarse(page)).toBe(false)
    expect(await height(await inDialog(page, '.textarea'))).toBeGreaterThanOrEqual(88)
    expect(await height(await inDialog(page, '.select'))).toBe(44)

    await SCREENS.people(page)
    expect(await height(page.locator('.perm-row .select').first())).toBe(30)
    await SCREENS.settings(page)
    expect(await height(page.locator('.set-team-row .input').first())).toBe(44)
    await SCREENS.chat(page)
    await expect(page.locator('.chat-composer .textarea')).toHaveCSS('min-height', '42px')
    await SCREENS.aid(page)
    expect(await height(page.locator('.aid-costs .cost-input').first())).toBe(30)
    expect(await height(page.locator('.sch-row .select'))).toBe(32)
  })

  test('money fields: no edge at rest, the field edge on hover, and none on a read-only one', async ({ page }) => {
    await SCREENS.decisions(page)
    const field = page.locator('.money-input').first()
    const edge = await token(page, '--field-border')
    await expect(field).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')
    await field.hover()
    await expect(field).toHaveCSS('border-top-color', edge)

    await SCREENS['decisions-read-only'](page)
    const locked = page.locator('.money-input').first()
    await locked.hover({ force: true })
    await page.waitForTimeout(400) // past the edge's fade
    await expect(locked).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')
  })

  test('Materials: each question number lines up with its first field', async ({ page }) => {
    await SCREENS.materials(page)
    const off = await page.locator('.brag-q-row').first().evaluate((row) => {
      const range = document.createRange()
      range.selectNodeContents(row.querySelector('.brag-q-num')!)
      const mid = (r: DOMRect) => r.top + r.height / 2
      return mid(range.getBoundingClientRect()) - mid(row.querySelector('.input')!.getBoundingClientRect())
    })
    expect(Math.abs(off)).toBeLessThanOrEqual(1.5)
  })
})

test.describe('edge, focus and errors', () => {
  test('the edge token is at least 3:1 on white and on the page colour', () => {
    const css = readFileSync(resolve(root, 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const hex = (name: string): string => {
      const v = css.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1].trim()
      const ref = v?.match(/^var\((--[\w-]+)\)$/)
      if (ref) return hex(ref[1])
      expect(v, name).toMatch(/^#[0-9a-f]{6}$/i)
      return v!
    }
    const lum = (h: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(h.slice(i, i + 2), 16) / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const edge = lum(hex('--field-border'))
    for (const on of ['--surface', '--surface-page']) {
      expect((lum(hex(on)) + 0.05) / (edge + 0.05), on).toBeGreaterThanOrEqual(3)
    }
  })

  test('at rest every kind of field has the edge; a disabled one keeps the light edge', async ({ page }) => {
    for (const kind of ['.input', '.select', '.textarea'] as const) {
      const field = await inDialog(page, kind)
      expect((await look(field)).border, kind).toBe(`1px ${await token(page, '--field-border')}`)
    }
    await SCREENS.settings(page)
    await page.getByRole('tab', { name: 'Profile' }).click()
    const off = page.locator('.set-fields .input:disabled').first()
    expect((await look(off)).border).toBe(`1px ${await token(page, '--border-default')}`)
  })

  for (const [s, width] of [['signup', 375], ['dialog', 320], ['dialog', 1360], ['people', 320], ['chat', 375], ['aid', 320], ['aid', 1360], ['decisions', 375], ['materials', 320], ['settings', 375]] as [Screen, number][]) {
    test(`${s} at ${width}px: every focused field has a whole 2px outline`, async ({ page }) => {
      await page.setViewportSize({ width, height: 812 })
      await SCREENS[s](page)
      // A dialog keeps focus inside itself, so only its own fields can be focused.
      const open = page.getByRole('dialog')
      const fields = ((await open.count()) ? open : page).locator(FIELDS)
      const n = await fields.count()
      let seen = 0
      for (let i = 0; i < n; i++) {
        const f = fields.nth(i)
        if (await f.isDisabled()) continue
        seen++
        await expectFocusOutline(page, f, `${s} field ${i + 1} of ${n} (${await f.getAttribute('class')})`)
      }
      expect(seen).toBeGreaterThan(0)
    })
  }

  test('a menu opened with the mouse shows the outline too', async ({ page }) => {
    const menu = await inDialog(page, '.select')
    await menu.dispatchEvent('mousedown')
    await menu.focus()
    await page.mouse.move(0, 0)
    expect((await look(menu)).outline).toBe(`solid 2px ${await token(page, '--focus-color')}`)
    expect(await clippedBy(menu)).toEqual([])
  })

  test('an error is a thicker edge, not only another colour, at rest and focused', async ({ page }) => {
    for (const kind of ['.input', '.select', '.textarea'] as const) {
      const field = await inDialog(page, kind)
      const red = await token(page, '--danger')
      const other = page.getByRole('button', { name: 'Cancel' })
      await other.focus()
      const plain = await look(field)
      await field.focus()
      const plainFocused = await look(field)
      await field.evaluate((e) => e.setAttribute('aria-invalid', 'true'))
      for (const [state, before] of [['focused', plainFocused], ['at rest', plain]] as const) {
        if (state === 'at rest') await other.focus()
        await expect(field, `${kind} ${state}`).toHaveCSS('border-top-color', red)
        const now = await look(field)
        expect(before.shadow, `${kind} ${state}`).toBe('none')
        expect(now.shadow, `${kind} ${state}`).toBe(`${red} 0px 0px 0px 1px inset`)
        expect(now.outline, `${kind} ${state}: outline as without the error`).toBe(before.outline)
      }
    }
  })

  test('onboarding with no grade chosen shows the thicker edge and its message', async ({ page }) => {
    await SCREENS.onboarding(page)
    await page.getByRole('button', { name: 'Create workspace' }).click()
    const bad = page.locator('.select[aria-invalid="true"]')
    await expect(bad).toBeVisible()
    await expect.poll(async () => (await look(bad)).shadow).toContain('inset')
    await expect(page.locator('.field-error').first()).toBeVisible()
  })

  test('labels and the 13+ line use the main text colour at their old size', async ({ page }) => {
    await SCREENS.signup(page)
    const ink = await token(page, '--text-primary')
    for (const cls of ['.field-label', '.field-check']) {
      await expect(page.locator(cls).first()).toHaveCSS('color', ink)
      await expect(page.locator(cls).first()).toHaveCSS('font-size', '13px')
    }
  })
})

test('no field sets its height inline, where the touch size could not reach it', () => {
  // Only one of the two essay status menus shows at a time, so read both in the
  // source. Here, not in the db spec, so it runs without a database.
  const src = readFileSync(resolve(root, 'src/app/essays/workbench/EssayWorkbench.tsx'), 'utf8')
  const menus = [...src.matchAll(/<select\b[\s\S]*?aria-label="(Version|Essay) status"/g)].map((m) => m[0])
  expect(menus).toHaveLength(2)
  for (const m of menus) {
    expect(m).toContain('select-sm')
    expect(m).not.toMatch(/height/)
  }
})
