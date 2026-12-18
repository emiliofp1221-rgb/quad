/**
 * Recommender "Writing for" chips and UC campuses (work item #102).
 *
 * UC takes no letters of recommendation (src/lib/uc-facts.ts), but the
 * Add/Edit recommender dialog on Materials offered every UC campus as an
 * ordinary chip. Now it leaves UC campuses out, says once that UC doesn't take
 * letters, and still shows a UC campus the recommender was already saved with,
 * so nothing is dropped without the student unticking it.
 *
 * Backend: stubbed (pattern: psheet-table-scroll-shadow.spec.ts), with state,
 * so a save is read back on reload. No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { RECOMMENDER_UC_NO_LETTERS } from '../src/app/materials-copy'
import { RECOMMENDER_ROW_NAMES } from '../src/app/row-actions-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'rec-uc@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')

const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  app_metadata: { provider: 'email' },
  user_metadata: { name: 'Rec Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Rec Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Rec Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
}

const school = (id: string, name: string, position: number) => ({
  id,
  workspace_id: WS_ID,
  catalog_id: null,
  name,
  category: null,
  position,
  hidden_at: null,
  notes: null,
  created_at: NOW,
  state: 'CA',
  cost: 40000,
  cost_in_state: null,
  residency: null,
  cost_basis: null,
  app_fee: null,
  fee_waived: false,
  net_price: null,
})
// Catalog spellings, hyphenated, as the catalog import writes them.
const UCSD = school('00000000-0000-4000-8000-0000000000b1', 'University of California-San Diego', 1)
const UCI = school('00000000-0000-4000-8000-0000000000b2', 'University of California-Irvine', 2)
const SDSU = school('00000000-0000-4000-8000-0000000000b3', 'San Diego State University', 3)

type Rec = {
  id: string
  workspace_id: string
  name: string
  email: string | null
  relationship: string
  status: string
  notes: string
  school_ids: string[]
  created_at: string
}
const REC_ID = '00000000-0000-4000-8000-0000000000e1'
const rec = (school_ids: string[]): Rec => ({
  id: REC_ID,
  workspace_id: WS_ID,
  name: 'Ms. Quadtest',
  email: null,
  relationship: 'English 11 teacher',
  status: 'planned',
  notes: '',
  school_ids,
  created_at: NOW,
})

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Signs in over a stub whose recommenders table keeps state. Returns the
    write bodies the app sent, in order. */
async function openMaterials(page: Page, schools: unknown[], recs: Rec[]) {
  const writes: Array<{ method: string; body: Record<string, unknown> }> = []
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const rows = (all: unknown[]) =>
      req.method() === 'HEAD'
        ? route.fulfill({ status: 200, headers: { 'content-range': `*/${all.length}` }, body: '' })
        : json(route, one ? all[0] : all)
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/list_schools')) return rows(schools)
    if (path.endsWith('/recommenders')) {
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON() as Partial<Rec>
        writes.push({ method: 'PATCH', body })
        const id = new URL(req.url()).searchParams.get('id')?.replace(/^eq\./, '')
        const r = recs.find((x) => x.id === id)
        if (r) Object.assign(r, body)
        return route.fulfill({ status: 204, body: '' })
      }
      if (req.method() === 'POST') {
        const body = req.postDataJSON() as Partial<Rec>
        writes.push({ method: 'POST', body })
        recs.push({ ...rec([]), id: `00000000-0000-4000-8000-0000000000f${recs.length}`, ...body })
        return route.fulfill({ status: 201, body: '' })
      }
      return rows(recs)
    }
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/materials')
  await expect(page.getByRole('heading', { name: 'Recommenders' })).toBeVisible()
  return writes
}

const dialog = (page: Page) => page.getByRole('dialog')
const chip = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true })
/** Every "Writing for" chip in the dialog: the toggle buttons. */
const chips = (page: Page) => dialog(page).locator('button[aria-pressed]')

test.describe('at 375px', () => {
  test.use({ viewport: { width: 375, height: 800 } })

  test('Add recommender offers SDSU but no UC campus, and says once that UC takes no letters', async ({ page }) => {
    await openMaterials(page, [UCSD, UCI, SDSU], [])
    await page.getByRole('button', { name: 'Add recommender' }).click()
    await expect(dialog(page)).toBeVisible()

    await expect(chip(page, SDSU.name)).toBeVisible()
    await expect(chip(page, UCSD.name)).toHaveCount(0)
    await expect(chip(page, UCI.name)).toHaveCount(0)
    await expect(chips(page)).toHaveCount(1)
    // Once for the list, not once per campus.
    await expect(dialog(page).getByText(RECOMMENDER_UC_NO_LETTERS, { exact: true })).toHaveCount(1)
  })

  test('with no UC campus on the list there is no UC line', async ({ page }) => {
    await openMaterials(page, [SDSU], [])
    await page.getByRole('button', { name: 'Add recommender' }).click()
    await expect(chip(page, SDSU.name)).toBeVisible()
    await expect(dialog(page).getByText(RECOMMENDER_UC_NO_LETTERS)).toHaveCount(0)
  })

  test('with only UC campuses there is no chip row, the UC line shows, and Save works with a name only', async ({ page }) => {
    const writes = await openMaterials(page, [UCSD, UCI], [])
    await page.getByRole('button', { name: 'Add recommender' }).click()
    await expect(dialog(page).getByText(RECOMMENDER_UC_NO_LETTERS, { exact: true })).toBeVisible()
    await expect(chips(page)).toHaveCount(0)
    // No empty chip row left behind under the label.
    await expect(dialog(page).locator('.u-row:empty')).toHaveCount(0)

    await dialog(page).getByLabel('Name').fill('Ms. Alvarez')
    await dialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(writes).toHaveLength(1)
    expect(writes[0].method).toBe('POST')
    expect(writes[0].body.school_ids).toEqual([])
  })

  test('a saved UC campus still shows as a pressed chip, and opening and saving keeps it', async ({ page }) => {
    const recs = [rec([UCSD.id, SDSU.id])]
    const writes = await openMaterials(page, [UCSD, UCI, SDSU], recs)
    await page.getByRole('button', { name: RECOMMENDER_ROW_NAMES.edit('Ms. Quadtest'), exact: true }).click()

    await expect(chip(page, UCSD.name)).toHaveAttribute('aria-pressed', 'true')
    await expect(chip(page, SDSU.name)).toHaveAttribute('aria-pressed', 'true')
    // A UC campus it was never saved with is still not offered.
    await expect(chip(page, UCI.name)).toHaveCount(0)
    await expect(dialog(page).getByText(RECOMMENDER_UC_NO_LETTERS, { exact: true })).toHaveCount(1)

    // No path where opening and saving silently drops a school.
    await dialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(writes).toHaveLength(1)
    expect([...(writes[0].body.school_ids as string[])].sort()).toEqual([UCSD.id, SDSU.id].sort())
    expect(recs[0].school_ids.sort()).toEqual([UCSD.id, SDSU.id].sort())
  })

  test('unticking a saved UC campus and saving takes it off the card; SDSU stays', async ({ page }) => {
    const recs = [rec([UCSD.id, SDSU.id])]
    const writes = await openMaterials(page, [UCSD, UCI, SDSU], recs)
    const card = page.locator('.rec-card').filter({ hasText: 'Ms. Quadtest' })
    await expect(card.getByText(UCSD.name, { exact: true })).toBeVisible()

    await page.getByRole('button', { name: RECOMMENDER_ROW_NAMES.edit('Ms. Quadtest'), exact: true }).click()
    await chip(page, UCSD.name).click()
    // Still on screen while the dialog is open, so the student can tick it back.
    await expect(chip(page, UCSD.name)).toHaveAttribute('aria-pressed', 'false')
    await dialog(page).getByRole('button', { name: 'Save' }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(writes.at(-1)!.body.school_ids).toEqual([SDSU.id])

    await page.reload()
    await expect(card.getByText(SDSU.name, { exact: true })).toBeVisible()
    await expect(card.getByText(UCSD.name, { exact: true })).toHaveCount(0)
  })
})

/**
 * Work item #105: the recommender card's Edit button drew a Plus rotated 45°,
 * which reads as × beside the Delete trash can. It now draws lucide's Pencil,
 * like the format card's Edit. Checked at phone width and on desktop.
 */
for (const width of [375, 1280]) {
  test.describe(`recommender row icons at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('Edit draws a pencil (no plus or x, nothing rotated); Delete is still the trash can', async ({ page }) => {
      await openMaterials(page, [SDSU], [rec([SDSU.id])])
      const edit = page.getByRole('button', { name: RECOMMENDER_ROW_NAMES.edit('Ms. Quadtest'), exact: true })
      const remove = page.getByRole('button', { name: RECOMMENDER_ROW_NAMES.remove('Ms. Quadtest'), exact: true })
      await expect(edit).toBeVisible()

      await expect(edit.locator('svg')).toHaveCount(1)
      await expect(edit.locator('svg.lucide-pencil')).toHaveCount(1)
      await expect(edit.locator('svg.lucide-plus, svg.lucide-x')).toHaveCount(0)
      expect(await edit.locator('svg').evaluate((el) => getComputedStyle(el).transform)).toBe('none')

      await expect(remove.locator('svg')).toHaveCount(1)
      await expect(remove.locator('svg.lucide-trash-2')).toHaveCount(1)

      // No other rotated plus or x in the row's actions.
      const card = page.locator('.rec-card').filter({ hasText: 'Ms. Quadtest' })
      await expect(card.locator('svg.lucide-plus, svg.lucide-x')).toHaveCount(0)

      // Edit still opens the dialog with this recommender filled in.
      await edit.click()
      await expect(dialog(page).getByLabel('Name')).toHaveValue('Ms. Quadtest')
      await expect(chip(page, SDSU.name)).toHaveAttribute('aria-pressed', 'true')
    })
  })
}
