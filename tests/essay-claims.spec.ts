/**
 * Work item #1: the public pages must not say that nobody else can ever change
 * a student's essay. Invitees start at Comment on Essays, but the student can
 * raise anyone to Edit (PeoplePage), and Edit allows direct writes
 * (essay_doc_updates_insert). The true claim is "only if you give them Edit".
 *
 * Guest pages only, so no sign-up is needed.
 */
import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const ABSOLUTE = [
  /only you can change/i,
  /cannot overwrite/i,
  /can[’']t overwrite a draft\./i,
  /never changes under/i,
  /ever overwritten/i,
  /nothing you write moves a word of hers\./i,
  /\bNo\. Anyone you invite\b/,
]

async function bodyText(page: Page, path: string): Promise<string> {
  await page.goto(path)
  await expect(page.locator('h1').first()).toBeVisible()
  return (await page.locator('body').innerText()).replace(/\s+/g, ' ')
}

test('students page makes no absolute essay-edit claim', async ({ page }) => {
  const text = await bodyText(page, '/')
  for (const re of ABSOLUTE) expect(text, String(re)).not.toMatch(re)

  const faq = page.locator('.ed-faq-item', { hasText: 'Can my parents change my essay?' })
  await expect(faq).toContainText('Not unless you let them')
  await expect(faq).toContainText('starts at Comment')
  await expect(faq).toContainText('press Accept')
  await expect(faq).toContainText('Only you can give someone Edit')

  await expect(page.locator('.ed-aside', { hasText: 'whole model' })).toContainText(
    'only you can give someone Edit',
  )
  await expect(page.locator('.ed-card', { hasText: 'Students drive' })).toContainText(
    'unless you’ve given someone Edit',
  )
})

test('counselors page makes no absolute essay-edit claim', async ({ page }) => {
  const text = await bodyText(page, '/for-counselors')
  for (const re of ABSOLUTE) expect(text, String(re)).not.toMatch(re)

  expect(text).toContain('You can’t overwrite a draft unless they let you.')
  expect(text).toContain('until she accepts it')
  expect(text).toMatch(/only if they give you Edit/i)
})

/* Some counselor copy (feature tabs, story chapters) only renders after a
   click, so also scan the source of every marketing page that carries it. */
test('marketing source carries no absolute essay-edit claim', () => {
  for (const file of ['StudentsMarketing.tsx', 'CounselorsMarketing.tsx']) {
    const src = readFileSync(`src/marketing/${file}`, 'utf8').replace(/\s+/g, ' ')
    for (const re of ABSOLUTE) expect(src, `${file} ${re}`).not.toMatch(re)
  }
})
