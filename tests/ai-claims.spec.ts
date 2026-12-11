/**
 * Work item #6: the public pages may say Quad makes no model calls today
 * (true: none in src/ or supabase/functions), but must not promise it about
 * the future. Nobody can check a promise like "never will be".
 *
 * Guest pages only, so no sign-up is needed.
 */
import { test, expect, type Page } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const FUTURE = [
  /never will be/i,
  /not going to be/i,
  /never will\b/i,
  /there never will/i,
]

async function bodyText(page: Page, path: string): Promise<string> {
  await page.goto(path)
  await expect(page.locator('h1').first()).toBeVisible()
  return (await page.locator('body').innerText()).replace(/\s+/g, ' ')
}

test('students caption says no model today, with no future promise', async ({ page }) => {
  const text = await bodyText(page, '/')
  for (const re of FUTURE) expect(text, String(re)).not.toMatch(re)

  const caption = page.locator('figcaption', { hasText: 'first screen' })
  await expect(caption).toContainText('no model behind it')
  await expect(caption).toContainText('human-written line chosen by arithmetic')
})

test('counselors AI FAQ opens with No and makes no future promise', async ({ page }) => {
  const text = await bodyText(page, '/for-counselors')
  for (const re of FUTURE) expect(text, String(re)).not.toMatch(re)

  const answer = page
    .locator('.ed-faq-item', { hasText: 'Is there AI feedback on essays?' })
    .locator('p')
  await expect(answer).toHaveText(/^\s*No\.\s/)
  await expect(answer).toContainText('Quad makes no model calls')
  await expect(answer).toContainText('comes from a human')
})

test('marketing sources carry no future AI promise', () => {
  const dir = 'src/marketing'
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.tsx') && !name.endsWith('.ts')) continue
    const src = readFileSync(join(dir, name), 'utf8').replace(/\s+/g, ' ')
    for (const re of FUTURE) expect(src.match(re)?.[0], `${name} ${re}`).toBeUndefined()
  }
})
