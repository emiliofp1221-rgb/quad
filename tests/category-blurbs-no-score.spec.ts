import { test, expect, type Page } from '@playwright/test'

/**
 * #183: the Reach / Target / Safety definitions (CATEGORY_BLURBS) must work
 * for a student with no SAT/ACT and for a school that shows no mid-50%
 * (test-blind, e.g. UC). Copy is owned by the copywriter, so this spec reads
 * the constant itself and asserts limits, key facts and banned phrases only,
 * never the literal strings.
 *
 * schools.ts imports the Supabase client (import.meta.env), so the module is
 * loaded through the Vite dev server in the browser rather than in Node.
 */

// Today's longest blurb before #183 (safety) was 167 characters. Hard-coded on
// purpose (condition 7): the limit must not move when the copy does.
const MAX_BLURB_CHARS = 167

async function loadBlurbs(page: Page): Promise<Record<string, string>> {
  await page.goto('/')
  return page.evaluate(async () => {
    const mod = await import('/src/lib/schools.ts')
    return mod.CATEGORY_BLURBS as Record<string, string>
  })
}

test.describe('CATEGORY_BLURBS (#183)', () => {
  let blurbs: Record<string, string>

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage()
    blurbs = await loadBlurbs(page)
    await page.close()
  })

  test('there are exactly reach, target and safety', () => {
    expect(Object.keys(blurbs).sort()).toEqual(['reach', 'safety', 'target'])
  })

  test('no blurb is longer than 167 characters', () => {
    for (const [k, v] of Object.entries(blurbs)) {
      expect(v.length, `${k} length`).toBeLessThanOrEqual(MAX_BLURB_CHARS)
    }
  })

  test('no blurb mentions GPA or grades', () => {
    for (const [k, v] of Object.entries(blurbs)) {
      expect(v, k).not.toMatch(/GPA|grade/i)
      expect(v, k).not.toMatch(/typical admit/i)
    }
  })

  test('no blurb opens with an unconditional score comparison', () => {
    // The defect: "Your scores sit below/inside/above its middle-50%" told a
    // student with no score, or one looking at a UC, to compare against
    // something she does not have.
    for (const [k, v] of Object.entries(blurbs)) {
      expect(v, k).not.toMatch(/your scores sit/i)
      // The label a student sees on screen is "mid-50%", never "middle-50%".
      expect(v, k).not.toMatch(/middle-50/i)
    }
  })

  test('target hands off to a counselor without assuming she has one', () => {
    expect(blurbs.target).toMatch(/\ba counselor\b/i)
    for (const [k, v] of Object.entries(blurbs)) {
      expect(v, k).not.toMatch(/your counselor/i)
    }
    // Target never rests on admit rate: it names no rate test at all.
    expect(blurbs.target).not.toMatch(/admits|admit rate|acceptance/i)
  })

  test('reach keeps its admit-rate path; safety keeps would-go and can-afford', () => {
    expect(blurbs.reach).toMatch(/admits so few/i)
    expect(blurbs.safety).toMatch(/\bAND\b/)
    expect(blurbs.safety).toMatch(/glad to go/i)
    expect(blurbs.safety).toMatch(/afford/i)
    expect(blurbs.safety).toMatch(/not a safety/i)
  })

  test('every blurb describes overlap, never odds', () => {
    for (const [k, v] of Object.entries(blurbs)) {
      expect(v, k).not.toMatch(/likely|chance|odds|guarantee/i)
      // The only "%" allowed is inside "mid-50%".
      expect(v.replace(/mid-50%/g, ''), k).not.toMatch(/%/)
    }
  })
})
