/**
 * Work item #242: the sample Today on '/for-counselors' must add up the way the
 * app's own brief does. Its deck counts as "moving" only the students who neither
 * need a nudge nor are named in The quiet lane.
 *
 * Guest page only, so no sign-up and no backend are needed.
 */
import { test, expect } from '@playwright/test'
import { COUNSELOR_DECK } from '../src/lib/brief-copy'

test('#242 the sample deck leaves behind and quiet students out of "moving"', async ({ page }) => {
  await page.goto('/for-counselors')
  const board = page.locator('.ed-screen .cboard')
  await expect(board).toHaveCount(1)
  const figure = async (label: string) =>
    Number(await board.locator('.cfig', { hasText: label }).locator('.n').innerText())
  const lane = await board.locator('.clane', { hasText: 'The quiet' }).locator('p').innerText()
  const quiet = lane.split(/ have gone quiet/)[0].split(' and ')
  expect(quiet).toHaveLength(2)
  const moving = (await figure('Students')) - (await figure('Need you')) - quiet.length
  expect(moving).toBe(7)
  await expect(board.locator('.brief-deck')).toContainText(`, and ${COUNSELOR_DECK.othersMoving(moving)}.`)
})
