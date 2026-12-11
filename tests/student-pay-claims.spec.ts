/**
 * Work item #4: the public pages must not promise that no student will ever
 * pay. Student self-pay is built and only switched off (STUDENT_PLUS_FREE in
 * src/lib/billing-prices.ts), and the Pricing FAQ says so. What stays true is
 * the counselor path: a student a counselor adds is covered by that counselor.
 *
 * Guest pages only, so no sign-up is needed.
 */
import { test, expect, type Page } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'

const ABSOLUTE = [/(?<!your )students never pay/i, /no student ever pays/i, /never pay to apply/i]

async function bodyText(page: Page, path: string): Promise<string> {
  await page.goto(path)
  await expect(page.locator('h1').first()).toBeVisible()
  return (await page.locator('body').innerText()).replace(/\s+/g, ' ')
}

test('pricing page heading makes no forever promise to students', async ({ page }) => {
  const text = await bodyText(page, '/pricing')
  for (const re of ABSOLUTE) expect(text, String(re)).not.toMatch(re)

  await expect(page.locator('h2', { hasText: 'Students don’t pay to apply.' })).toBeVisible()

  // The FAQ about the dormant self-pay price stays as it is.
  const faq = page.locator('.ed-faq-item', { hasText: 'Will students ever be charged?' })
  await expect(faq).toContainText('A self-pay price for Quad Plus exists in the code')
  await expect(faq).toContainText('never billed directly')
})

test('counselors page scopes the no-pay claim to the counselor’s students', async ({ page }) => {
  const text = await bodyText(page, '/for-counselors')
  for (const re of ABSOLUTE) expect(text, String(re)).not.toMatch(re)

  await expect(page.locator('.ed-fine', { hasText: 'your students never pay' })).toBeVisible()

  const faq = page.locator('.ed-faq-item', { hasText: 'Do my students pay anything?' })
  await expect(faq).toContainText('every student you add gets Quad Plus with you covering it')
})

/* The counselor pricing blurb only renders after its desk stop is picked, so
   also scan the source of every marketing page. */
test('marketing source carries no claim that no student ever pays', () => {
  const counselors = readFileSync('src/marketing/CounselorsMarketing.tsx', 'utf8')
  expect(counselors).toContain(
    'Your students don’t pay. Every student you add gets Quad Plus, on you. Counselors are free',
  )
  for (const file of readdirSync('src/marketing').filter((f) => f.endsWith('.tsx'))) {
    const src = readFileSync(`src/marketing/${file}`, 'utf8').replace(/\s+/g, ' ')
    for (const re of ABSOLUTE) expect(src.match(re)?.[0], `${file} ${re}`).toBeUndefined()
  }
})
