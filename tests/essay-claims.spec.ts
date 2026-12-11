/**
 * Work item #1: the public pages must not say that nobody else can ever change
 * a student's essay. Invitees start at Comment on Essays, but the student can
 * raise a member to Edit (PeoplePage), and Edit allows direct writes
 * (essay_doc_updates_insert). Observers start at View, so the true floor is
 * "no one starts above Comment". Anyone with Edit can also create an edit
 * share link (essay_shares_manage), so the copy must not claim the student
 * alone controls who gets Edit.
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
  /only you can give someone Edit/i,
  /everyone (you invite )?starts at Comment/i,
  /not (good manners|politeness|etiquette)/i,
  /rather than etiquette/i,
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
  await expect(faq).toContainText('No one you invite starts above Comment')
  await expect(faq).toContainText('press Accept')
  await expect(faq).toContainText('Only you can give the people you invite Edit')
  // Anyone with Edit can create an edit share (essay_shares_manage), so the
  // FAQ must say so rather than claim exclusive control.
  await expect(faq).toContainText('share an edit link')

  await expect(page.locator('.ed-aside', { hasText: 'whole model' })).toContainText(
    'no one gets Edit unless you grant it',
  )
  await expect(page.locator('.ed-card', { hasText: 'Students drive' })).toContainText(
    'unless you’ve given someone Edit',
  )
})

test('counselors page makes no absolute essay-edit claim', async ({ page }) => {
  const text = await bodyText(page, '/for-counselors')
  for (const re of ABSOLUTE) expect(text, String(re)).not.toMatch(re)

  expect(text).toContain('You can’t overwrite a draft unless they let you.')
  expect(text).toMatch(/only if they give you Edit/i)

  const chapter = page.locator('.ed-num-item', { hasText: '12:40 PM' })
  await expect(chapter).toContainText('until she accepts it')

  // The margins blurb only renders once its desk stop is picked.
  await page.getByRole('tab', { name: 'In the margins' }).click()
  const blurb = page.locator('.ed-dock-blurb')
  await expect(blurb).toContainText('only if they give you Edit')
  await expect(blurb).toContainText('enforces the level they chose')
  const marginsText = (await blurb.innerText()).replace(/\s+/g, ' ')
  for (const re of ABSOLUTE) expect(marginsText, String(re)).not.toMatch(re)
})

/* Some counselor copy (feature tabs, story chapters) only renders after a
   click, so also scan the source of every marketing page that carries it. */
test('marketing source carries no absolute essay-edit claim', () => {
  for (const file of ['StudentsMarketing.tsx', 'CounselorsMarketing.tsx']) {
    const src = readFileSync(`src/marketing/${file}`, 'utf8').replace(/\s+/g, ' ')
    for (const re of ABSOLUTE) expect(src.match(re)?.[0], `${file} ${re}`).toBeUndefined()
  }
})
