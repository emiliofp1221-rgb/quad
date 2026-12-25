/**
 * Work item #230: on phones, the spreadsheet comparison on /for-counselors was
 * wider than the screen, and `.mk` clips sideways overflow, so the ends of both
 * captions, the last spreadsheet column and the roster card could not be read.
 *
 * Everything here measures the elements and their text. The page's scroll width
 * says nothing: the clipping keeps it equal to the screen even when words are lost.
 *
 * Guest page only, so no sign-up and no backend are needed.
 */
import { test, expect, type Page } from '@playwright/test'

const STACKED = [320, 375, 390, 430, 880]
const SIDE_BY_SIDE = [881, 1280]

async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/for-counselors')
  await expect(page.locator('.cm-vs')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/** Every way the comparison can lose words at the current width, in plain text. */
function problems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const SLACK = 0.5 // sub-pixel rounding
    const out: string[] = []
    const vs = document.querySelector<HTMLElement>('.cm-vs')!
    const wrap = vs.closest<HTMLElement>('.ed-wrap')!
    const limit = wrap.getBoundingClientRect().right - parseFloat(getComputedStyle(wrap).paddingRight)

    /** The boxes the text itself paints, one per line, whatever its element's size. */
    const lines = (el: Element) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return [...range.getClientRects()].filter((r) => r.width > 0)
    }
    const name = (el: Element) => `"${el.textContent!.trim().slice(0, 30)}"`
    const all = (selector: string, count: number) => {
      const found = [...vs.querySelectorAll<HTMLElement>(selector)]
      if (found.length !== count) out.push(`${selector}: found ${found.length}, expected ${count}`)
      return found
    }

    const boxes: [string, HTMLElement][] = [['.cm-vs', vs]]
    for (const [selector, count] of [['figure', 2], ['.cm-sheet', 1], ['.ed-surface', 1]] as const) {
      for (const el of all(selector, count)) boxes.push([selector, el])
    }
    for (const [label, el] of boxes) {
      const { right } = el.getBoundingClientRect()
      if (right > limit + SLACK) out.push(`${label} ends at ${right}, limit ${limit}`)
    }

    for (const caption of all('figcaption', 2)) {
      for (const line of lines(caption)) {
        if (line.right > limit + SLACK) out.push(`caption ${name(caption)} line ends at ${line.right}, limit ${limit}`)
      }
    }

    const sheet = vs.querySelector<HTMLElement>('.cm-sheet')!
    const inner = sheet.getBoundingClientRect().left + sheet.clientLeft + sheet.clientWidth
    const table = sheet.querySelector('table')!.getBoundingClientRect()
    if (table.right > inner + SLACK) out.push(`table ends at ${table.right}, its frame at ${inner}`)
    for (const cell of all('.cm-sheet th, .cm-sheet td', 20)) {
      const box = cell.getBoundingClientRect()
      for (const line of lines(cell)) {
        if (line.left < box.left - SLACK || line.right > box.right + SLACK || line.bottom > box.bottom + SLACK) {
          out.push(`cell ${name(cell)} spills out of its box`)
        }
      }
    }

    const card = vs.querySelector<HTMLElement>('.ed-surface')!.getBoundingClientRect()
    for (const row of all('.ed-surface .row', 4)) {
      const parts = [...row.children].map((el) => ({ el, rects: lines(el) }))
      parts.forEach(({ el, rects }, i) => {
        for (const a of rects) {
          if (a.left < card.left - SLACK || a.right > card.right + SLACK) out.push(`roster ${name(el)} leaves the card`)
          for (const later of parts.slice(i + 1)) {
            for (const b of later.rects) {
              const x = Math.min(a.right, b.right) - Math.max(a.left, b.left)
              const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
              if (x > SLACK && y > SLACK) out.push(`roster ${name(el)} overlaps ${name(later.el)}`)
            }
          }
        }
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') {
          out.push(`roster ${name(el)} is cut off`)
        }
      })
    }
    return out
  })
}

for (const width of [...STACKED, 1280]) {
  test(`${width}px: the spreadsheet, the roster card and both captions show whole`, async ({ page }) => {
    await open(page, width)
    expect(await problems(page)).toEqual([])
  })
}

for (const width of SIDE_BY_SIDE) {
  test(`${width}px: two equal columns, with one-line spreadsheet cells`, async ({ page }) => {
    await open(page, width)
    const got = await page.locator('.cm-vs').evaluate((vs) => {
      const [a, b] = [...vs.querySelectorAll('figure')].map((f) => f.getBoundingClientRect())
      const cells = [...vs.querySelectorAll('.cm-sheet th, .cm-sheet td')]
      return {
        sameTop: Math.abs(a.top - b.top) < 1,
        sameWidth: Math.abs(a.width - b.width) < 1,
        beside: b.left > a.right,
        paddings: [...new Set(cells.map((c) => getComputedStyle(c).padding))],
        mostLines: Math.max(
          ...cells.map((c) => {
            const range = document.createRange()
            range.selectNodeContents(c)
            return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
          }),
        ),
      }
    })
    expect(got).toEqual({ sameTop: true, sameWidth: true, beside: true, paddings: ['6px 9px'], mostLines: 1 })
  })
}
