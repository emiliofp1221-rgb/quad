/**
 * Item #136, done 7: the students marketing page's Today mock says what the real
 * Today says for the same case (Ms. Rivera left 6 pieces of feedback, 2 others
 * are waiting). The headline, the people item's body and its action label are
 * read from the rendered page and compared with composeBrief's output.
 *
 * The real body ends with one of three TURNS.yourCall lines picked by a seed;
 * the mock may use any of them, so the body must equal one of the three.
 * No backend: the marketing page is public.
 */
import { test, expect } from '@playwright/test'
import { composeBrief, type BriefInput } from '../src/lib/brief'
import { TURNS, cap } from '../src/lib/brief-copy'
import type { Essay, ListSchool } from '../src/lib/types'

const essay = (id: string): Essay => ({
  id, workspace_id: 'w', title: 'Why Tufts?', prompt: '', word_limit: 150,
  kind: 'supplement', list_school_id: 's1', status: 'drafting', content: '',
  last_edited_by: null, last_edited_at: null, active_draft_id: null,
  on_deck_at: null, due_date: null, activity_entry_id: null, activity_section: null,
  uc_piq_number: null, created_at: '', updated_at: '',
})

const input: BriefInput = {
  firstName: 'Jordan',
  schools: [{ id: 's1', workspace_id: 'w', name: 'Tufts', category: 'target', position: 0 } as unknown as ListSchool],
  essays: [essay('e1')],
  dated: [],
  incomingComments: [
    ...Array.from({ length: 6 }, () => ({ essayId: 'e1', author: 'Ms. Rivera', body: 'x', at: '' })),
    { essayId: 'e1', author: 'Dad', body: 'x', at: '' },
    { essayId: 'e1', author: 'Mr. Chen', body: 'x', at: '' },
  ],
  outgoingAsks: [],
  incomingAsks: 0,
  othersInWorkspace: 3,
  userId: 'u1',
  now: new Date('2026-10-14T18:00:00'),
  lastFlourishOn: null,
  gradYear: null,
  committed: false,
  unreadMessages: 0,
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

test('done 7: the marketing Today mock matches composeBrief for Ms. Rivera, 6 of 8', async ({ page }) => {
  const real = composeBrief(input)
  const people = real.items.find((i) => i.lane === 'people')!
  const realBody = people.body.join('')
  // Every body the real Today could show for this case, one per TURNS line.
  const turn = cap(TURNS.yourCall.find((t) => realBody.includes(cap(t)))!)
  const bodies = TURNS.yourCall.map((t) => squash(realBody.replace(turn, cap(t))))

  await page.goto('/')
  const screen = page.locator('figure.ed-screen').filter({ has: page.locator('.brief-headline') })
  await expect(screen.locator('.brief-headline')).toHaveCount(1)
  expect(squash((await screen.locator('.brief-headline').textContent())!)).toBe(real.headline)

  const item = screen.locator('.brief-item').first()
  expect(bodies).toContain(squash((await item.locator('p').first().textContent())!))
  await expect(item.locator('.act .btn')).toHaveText(people.action!.label)
})
