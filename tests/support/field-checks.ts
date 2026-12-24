/** Measurements shared by the two #204 field specs. */
import { expect, type Locator, type Page } from '@playwright/test'

export const FIELDS = '.input:visible, .select:visible, .textarea:visible'
/** Fields that are deliberately smaller than the standard one (#204, plan table 2). */
export const COMPACT = '.perm-row .select, .cost-input, .select-sm'

/** Laid-out height, so no transform or sub-pixel position changes it. */
export const height = (el: Locator) => el.evaluate((e: HTMLElement) => e.offsetHeight)
export const fontSize = (el: Locator) => el.evaluate((e) => parseFloat(getComputedStyle(e).fontSize))

export const isCoarse = (page: Page) => page.evaluate(() => matchMedia('(pointer: coarse)').matches)

/** What a colour token computes to at the top of the page. */
export const token = (page: Page, name: string) =>
  page.evaluate((name) => {
    if (!getComputedStyle(document.documentElement).getPropertyValue(name)) throw new Error(`no token ${name}`)
    const s = document.createElement('span')
    s.style.color = `var(${name})`
    document.documentElement.append(s)
    const c = getComputedStyle(s).color
    s.remove()
    return c
  }, name)

export const look = (el: Locator) =>
  el.evaluate((node) => {
    const s = getComputedStyle(node)
    return {
      outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`,
      border: `${s.borderTopWidth} ${s.borderTopColor}`,
      shadow: s.boxShadow,
      background: s.backgroundColor,
    }
  })

/** Every visible field on a touch screen: at least 48px (compact and multi-line ones 44px), text at least 16px. */
export async function expectTouchFields(page: Page) {
  expect(await isCoarse(page), 'pointer: coarse emulated').toBe(true)
  const found = await page.evaluate(({ fields, compact }) =>
    [...document.querySelectorAll<HTMLElement>(fields.replaceAll(':visible', ''))]
      .filter((e) => e.offsetParent)
      .map((e) => ({
        what: `${e.tagName} .${[...e.classList].join('.')}`,
        h: e.offsetHeight,
        min: e.matches(`${compact}, .textarea`) ? 44 : 48,
        font: parseFloat(getComputedStyle(e).fontSize),
      })), { fields: FIELDS, compact: COMPACT })
  expect(found.length, 'fields on the screen').toBeGreaterThan(0)
  expect(found.filter((f) => f.h < f.min || f.font < 16), 'fields under their touch height or 16px text').toEqual([])
}

/** The ancestors that cut off the element's outline, worst case named by side. */
export const clippedBy = (el: Locator) =>
  el.evaluate((node) => {
    const s = getComputedStyle(node)
    const grow = Math.max(0, parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset))
    const r = node.getBoundingClientRect()
    const cuts: string[] = []
    for (let a = node.parentElement; a && a !== document.body; a = a.parentElement) {
      const as = getComputedStyle(a)
      if (as.overflowX === 'visible' && as.overflowY === 'visible') continue
      const ar = a.getBoundingClientRect()
      const [top, left] = [ar.top + a.clientTop, ar.left + a.clientLeft]
      if (r.top - grow < top - 0.5) cuts.push(`${a.className}: top`)
      if (r.left - grow < left - 0.5) cuts.push(`${a.className}: left`)
      if (r.bottom + grow > top + a.clientHeight + 0.5) cuts.push(`${a.className}: bottom`)
      if (r.right + grow > left + a.clientWidth + 0.5) cuts.push(`${a.className}: right`)
    }
    return cuts
  })

/** Focused, a field has the whole 2px outline in --focus-color. */
export async function expectFocusOutline(page: Page, el: Locator, name: string) {
  await el.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await el.focus()
  await expect(el).toBeFocused()
  const ivy = await token(page, '--focus-color')
  await expect.poll(async () => (await look(el)).outline, { message: name }).toBe(`solid 2px ${ivy}`)
  expect(await clippedBy(el), `${name}: outline cut off by`).toEqual([])
}
