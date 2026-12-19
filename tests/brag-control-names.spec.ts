/**
 * Brag-sheet control names on Materials (work item #147).
 *
 * Every template card's button was named only "Start", every draft row repeated
 * "Continue"/"View" and "Delete brag sheet", and custom cards repeated "Edit
 * format"/"Delete format". Now each control's accessible name begins with its
 * visible word and names its card or sheet (BRAG_CONTROL_NAMES). Visible text
 * is unchanged.
 *
 * Backend: stubbed with state (pattern: recommender-uc-chips.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { BRAG_CONTROL_NAMES, bragSheetName } from '../src/app/materials-copy'
import { BUILTIN_BRAG_TEMPLATES } from '../src/lib/bragsheets'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'brag-names@quadtest.dev'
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
  user_metadata: { name: 'Brag Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Brag Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Brag Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
}

const HUMANITIES = BUILTIN_BRAG_TEMPLATES.find((t) => t.key === 'humanities')!
const STEM = BUILTIN_BRAG_TEMPLATES.find((t) => t.key === 'stem')!
const CLASSIC = BUILTIN_BRAG_TEMPLATES.find((t) => t.key === 'classic')!

const CUSTOM = {
  id: '00000000-0000-4000-8000-0000000000c1',
  workspace_id: WS_ID,
  name: 'Debate team',
  target: '',
  description: 'For Coach Ortiz',
  fields: [{ id: 'f1', label: 'Best round?', kind: 'long' }],
  created_by: USER_ID,
  created_at: NOW,
  updated_at: NOW,
}

type Sheet = {
  id: string
  workspace_id: string
  template_key: string | null
  template_id: string | null
  title: string
  target: string
  recommender: string
  fields: unknown[]
  answers: Record<string, string>
  status: 'draft' | 'submitted'
  document_id: string | null
  created_by: string
  submitted_at: string | null
  created_at: string
  updated_at: string
}
const sheet = (n: number, over: Partial<Sheet>): Sheet => ({
  id: `00000000-0000-4000-8000-0000000000d${n}`,
  workspace_id: WS_ID,
  template_key: null,
  template_id: null,
  title: '',
  target: '',
  recommender: '',
  fields: [],
  answers: {},
  status: 'draft',
  document_id: null,
  created_by: USER_ID,
  submitted_at: null,
  created_at: NOW,
  updated_at: NOW,
  ...over,
})

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Signs in over a stub whose brag_sheets table keeps state. */
async function openMaterials(page: Page, sheets: Sheet[]) {
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const rows = (all: unknown[]) =>
      req.method() === 'HEAD'
        ? route.fulfill({ status: 200, headers: { 'content-range': `*/${all.length}` }, body: '' })
        : json(route, one ? all[0] ?? null : all)
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/brag_sheet_templates')) return rows([CUSTOM])
    if (path.endsWith('/brag_sheets')) {
      const id = url.searchParams.get('id')?.replace(/^eq\./, '')
      if (req.method() === 'POST') {
        const body = req.postDataJSON() as Partial<Sheet>
        const row = sheet(9 - sheets.length, body)
        sheets.push(row)
        return json(route, one ? { id: row.id } : [{ id: row.id }], 201)
      }
      if (req.method() === 'DELETE') {
        const i = sheets.findIndex((s) => s.id === id)
        if (i >= 0) sheets.splice(i, 1)
        return route.fulfill({ status: 204, body: '' })
      }
      return rows(id ? sheets.filter((s) => s.id === id) : sheets)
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
  await expect(page.getByRole('heading', { name: 'Brag sheets' })).toBeVisible()
}

/** Two drafts from different built-ins (one with a recommender), one draft
    from the custom format, and one submitted sheet. */
const fixtures = () => [
  sheet(1, { template_key: HUMANITIES.key, title: HUMANITIES.name, recommender: 'Ms. Lee' }),
  sheet(2, { template_key: STEM.key, title: STEM.name }),
  sheet(3, { template_id: CUSTOM.id, title: CUSTOM.name, recommender: 'Coach Ortiz' }),
  sheet(4, { template_key: CLASSIC.key, title: CLASSIC.name, status: 'submitted', submitted_at: NOW }),
]

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true })

test.describe('at 375px', () => {
  test.use({ viewport: { width: 375, height: 800 } })

  test('every brag-sheet control names its card or sheet, and no bare name is left', async ({ page }) => {
    await openMaterials(page, fixtures())

    // (a) One Start per card, each with its own name that begins with "Start".
    const cardNames = [...BUILTIN_BRAG_TEMPLATES.map((t) => t.name), CUSTOM.name]
    const startButtons = page.locator('.brag-templates button.btn-primary')
    await expect(startButtons).toHaveCount(cardNames.length)
    const startNames = cardNames.map((n) => BRAG_CONTROL_NAMES.start(n))
    expect(new Set(startNames).size).toBe(startNames.length)
    for (let i = 0; i < cardNames.length; i++) {
      await expect(startButtons.nth(i)).toHaveAccessibleName(startNames[i])
      await expect(startButtons.nth(i)).toHaveText('Start')
    }
    // Never "… brag sheet brag sheet"; the custom name gets the suffix.
    for (const n of startNames) expect(n).not.toMatch(/brag sheet brag sheet/i)
    expect(BRAG_CONTROL_NAMES.start(CUSTOM.name)).toBe(`Start ${bragSheetName(CUSTOM.name)}`)

    // (b) Row links and delete buttons name the sheet, plus the recommender when set.
    const rows = fixtures()
    const deleteNames: string[] = []
    for (const s of rows) {
      const verb = s.status === 'submitted' ? 'View' : 'Continue'
      const l = link(page, BRAG_CONTROL_NAMES.open(verb, s.title, s.recommender))
      await expect(l).toHaveCount(1)
      await expect(l).toContainText(verb)
      const name = BRAG_CONTROL_NAMES.deleteSheet(s.title, s.recommender)
      if (s.recommender) expect(name).toContain(s.recommender)
      deleteNames.push(name)
      await expect(button(page, name)).toHaveCount(1)
    }
    expect(new Set(deleteNames).size).toBe(deleteNames.length)

    // Custom card's icons name the format.
    await expect(button(page, BRAG_CONTROL_NAMES.editFormat(CUSTOM.name))).toHaveCount(1)
    await expect(button(page, BRAG_CONTROL_NAMES.deleteFormat(CUSTOM.name))).toHaveCount(1)

    // (c) No control on the page has only a bare name.
    for (const bare of ['Start', 'Delete brag sheet', 'Edit format', 'Delete format']) {
      await expect(button(page, bare)).toHaveCount(0)
    }
    for (const bare of ['Continue', 'View']) {
      await expect(link(page, bare)).toHaveCount(0)
    }
  })

  test('renamed controls still act: Delete confirms and removes that sheet only', async ({ page }) => {
    const sheets = fixtures()
    await openMaterials(page, sheets)
    const stemDelete = button(page, BRAG_CONTROL_NAMES.deleteSheet(STEM.name))
    await stemDelete.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(sheets.map((s) => s.title)).toEqual([HUMANITIES.name, CUSTOM.name, CLASSIC.name])
  })

  test('renamed controls still act: Continue opens that sheet', async ({ page }) => {
    await openMaterials(page, fixtures())
    await link(page, BRAG_CONTROL_NAMES.open('Continue', HUMANITIES.name, 'Ms. Lee')).click()
    await page.waitForURL(/\/app\/brag-sheets\/00000000-0000-4000-8000-0000000000d1$/)
  })

  test('renamed controls still act: Start creates a sheet from that template', async ({ page }) => {
    const sheets = fixtures()
    await openMaterials(page, sheets)
    await button(page, BRAG_CONTROL_NAMES.start(HUMANITIES.name)).click()
    await page.waitForURL(/\/app\/brag-sheets\/[0-9a-f-]+$/)
    expect(sheets).toHaveLength(5)
    expect(sheets[4].template_key).toBe(HUMANITIES.key)
    expect(sheets[4].title).toBe(HUMANITIES.name)

    await page.goto('/app/materials')
    await button(page, BRAG_CONTROL_NAMES.start(CUSTOM.name)).click()
    await page.waitForURL(/\/app\/brag-sheets\/[0-9a-f-]+$/)
    expect(sheets).toHaveLength(6)
    expect(sheets[5].template_id).toBe(CUSTOM.id)
  })
})

test('copy: names begin with the visible word and never double the suffix', () => {
  expect(bragSheetName('Humanities brag sheet')).toBe('Humanities brag sheet')
  expect(bragSheetName('  ')).toBe('brag sheet')
  expect(BRAG_CONTROL_NAMES.start('Debate team').startsWith('Start ')).toBe(true)
  expect(BRAG_CONTROL_NAMES.open('View', 'STEM brag sheet', '').startsWith('View ')).toBe(true)
  expect(BRAG_CONTROL_NAMES.open('Continue', 'STEM brag sheet', ' ')).not.toContain(' for ')
  expect(BRAG_CONTROL_NAMES.deleteSheet('Debate team', 'Coach Ortiz').startsWith('Delete ')).toBe(true)
  expect(BRAG_CONTROL_NAMES.editFormat('Debate team').startsWith('Edit format')).toBe(true)
  expect(BRAG_CONTROL_NAMES.deleteFormat('').startsWith('Delete format')).toBe(true)
})
