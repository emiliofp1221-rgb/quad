import { test, expect, type Page } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// #2: the public FAQs must not say a student's work survives the student's own
// account deletion. delete_account() deletes workspaces the user owns
// (supabase/migrations/20260718000010_account_settings.sql), and Settings says so.

const MARKETING_DIR = join(process.cwd(), 'src', 'marketing')
const read = (file: string) =>
  readFileSync(join(MARKETING_DIR, file), 'utf8').replace(/\s+/g, ' ')

async function faqAnswer(page: Page, question: string) {
  const item = page.locator('.ed-faq-item', { has: page.getByRole('heading', { name: question }) })
  await expect(item).toHaveCount(1)
  return (await item.locator('p').innerText()).replace(/\s+/g, ' ')
}

function expectHonestAnswer(answer: string) {
  // Still says a counselor leaving doesn't take the work.
  expect(answer).toMatch(/counselor/i)
  // Says plainly that a student's own deletion deletes the workspace.
  expect(answer).toMatch(/delet\w* (your|their) own account[^.]*delet/i)
  // Points to a copy from Settings, without promising it holds everything.
  expect(answer).toMatch(/download a copy of your data from Settings/i)
  expect(answer).not.toMatch(/export everything|everything in it is exported|full copy/i)
  // The old overclaims are gone.
  expect(answer).not.toMatch(/account being deleted/i)
  expect(answer).not.toMatch(/including if you delete your own account/i)
}

test('/pricing FAQ says a student deleting their own account deletes their workspace', async ({ page }) => {
  await page.goto('/pricing')
  const answer = await faqAnswer(page, 'What happens to my work if I stop paying — or stop using Quad?')
  expect(answer).toMatch(/plan ending/i)
  expectHonestAnswer(answer)
})

test('/ FAQ says the work stays when a counselor leaves, but not after your own deletion', async ({ page }) => {
  await page.goto('/')
  const answer = await faqAnswer(page, 'What if my counselor leaves?')
  expect(answer).toMatch(/stays/i)
  expectHonestAnswer(answer)
})

test('no marketing source claims work survives a student’s own deletion', () => {
  for (const file of readdirSync(MARKETING_DIR).filter((f) => f.endsWith('.tsx'))) {
    const src = read(file)
    // match()?.[0] keeps the failure output to the offending phrase, not the whole file.
    expect(src.match(/account being deleted/i)?.[0], file).toBeUndefined()
    expect(src.match(/including if you delete your own account/i)?.[0], file).toBeUndefined()
  }
})

test('/for-counselors still says the student keeps the work when a counselor deletes their account', async ({ page }) => {
  // Audited as supported: a counselor's deletion leaves the student's workspace in place.
  await page.goto('/for-counselors')
  const chapter = page.locator('.ed-num-item', { hasText: 'You can’t take the work with you.' })
  await expect(chapter).toHaveCount(1)
  const text = (await chapter.innerText()).replace(/\s+/g, ' ')
  expect(text).toMatch(/delete your account[^.]*the student keeps every draft/i)
})
