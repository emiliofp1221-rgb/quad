/**
 * Essays, no essays yet: "Start your/the personal statement" opens New essay
 * with Title prefilled from the shared constant and fully selected (#168).
 * Every other opener keeps its old Title, and Type never rewrites Title.
 *
 * Backend: stubbed (pattern: essays-empty-uc.spec.ts). The essays POST is
 * captured so the saved title is what the insert really sent.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { ESSAY_KIND_LABELS, PERSONAL_STATEMENT_TITLE } from '../src/lib/essay-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'essay-start-title@quadtest.dev'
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
  user_metadata: { name: 'Essay Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Essay Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

type Who = { role: 'owner' | 'supporter'; perms: Record<string, string> }
const STUDENT: Who = { role: 'owner', perms: {} }
const ADULT: Who = { role: 'supporter', perms: { essays: 'edit' } }

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

type Inserted = { title: string; kind: string }

async function openEssays(page: Page, who: Who = STUDENT) {
  const inserts: Inserted[] = []
  const membership = {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: who.role,
    perms: who.perms,
    created_at: NOW,
    profile,
    workspace: { id: WS_ID, name: 'Essay Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
  }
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
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/essays') && req.method() === 'POST') {
      const body = req.postDataJSON() as Inserted
      inserts.push(body)
      const row = { id: '00000000-0000-4000-8000-0000000000e9', created_at: NOW, updated_at: NOW, ...body }
      return json(route, one ? row : [row], 201)
    }
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/essays')
  await expect(page.getByRole('heading', { level: 1, name: 'Essays' })).toBeVisible()
  await expect(page.locator('main .empty').first()).toBeVisible()
  return inserts
}

const startButton = (page: Page) => page.locator('main .empty').getByRole('button')
const dialog = (page: Page) => page.getByRole('dialog')
const titleBox = (page: Page) => dialog(page).getByRole('textbox').first()
const typeSelect = (page: Page) => dialog(page).getByRole('combobox').first()
const createButton = (page: Page) => dialog(page).getByRole('button', { name: 'Create', exact: true })

const selection = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLInputElement | null
    return {
      isInput: el?.tagName === 'INPUT',
      value: el?.value ?? null,
      start: el?.selectionStart ?? null,
      end: el?.selectionEnd ?? null,
    }
  })

test('the prefill and the Type option read one constant', () => {
  expect(PERSONAL_STATEMENT_TITLE).toBe(ESSAY_KIND_LABELS.personal)
})

test.describe('phone width', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  for (const [label, who] of [['student', STUDENT], ['supporting adult', ADULT]] as const) {
    test(`${label}: Start opens with Title prefilled, selected, Type personal, Create enabled`, async ({ page }) => {
      await openEssays(page, who)
      await startButton(page).click()
      await expect(titleBox(page)).toHaveValue(PERSONAL_STATEMENT_TITLE)
      await expect(titleBox(page)).toBeFocused()
      await expect(typeSelect(page)).toHaveValue('personal')
      await expect(createButton(page)).toBeEnabled()
      const sel = await selection(page)
      expect(sel).toEqual({ isInput: true, value: PERSONAL_STATEMENT_TITLE, start: 0, end: PERSONAL_STATEMENT_TITLE.length })
    })
  }

  test('typing replaces the prefill: the saved title is exactly what was typed', async ({ page }) => {
    const inserts = await openEssays(page)
    await startButton(page).click()
    await expect(titleBox(page)).toBeFocused()
    await page.keyboard.type('X')
    await expect(titleBox(page)).toHaveValue('X')
    await createButton(page).click()
    await expect.poll(() => inserts.length).toBe(1)
    expect(inserts[0].title).toBe('X')
    expect(inserts[0].kind).toBe('personal')
  })

  test('Create with no typing saves exactly the prefill', async ({ page }) => {
    const inserts = await openEssays(page)
    await startButton(page).click()
    await expect(titleBox(page)).toHaveValue(PERSONAL_STATEMENT_TITLE)
    await createButton(page).click()
    await expect.poll(() => inserts.length).toBe(1)
    expect(inserts[0].title).toBe(PERSONAL_STATEMENT_TITLE)
  })

  test('clearing the prefill disables Create again; whitespace never saves', async ({ page }) => {
    const inserts = await openEssays(page)
    await startButton(page).click()
    await expect(titleBox(page)).toBeFocused()
    await page.keyboard.press('Backspace')
    await expect(titleBox(page)).toHaveValue('')
    await expect(createButton(page)).toBeDisabled()
    await page.keyboard.type('   ')
    await expect(createButton(page)).toBeDisabled()
    await createButton(page).click({ force: true })
    await page.waitForTimeout(300)
    expect(inserts).toHaveLength(0)
  })

  test('changing Type never rewrites the prefilled Title', async ({ page }) => {
    await openEssays(page)
    await startButton(page).click()
    await typeSelect(page).selectOption('supplement')
    await expect(titleBox(page)).toHaveValue(PERSONAL_STATEMENT_TITLE)
    await typeSelect(page).selectOption('personal')
    await expect(titleBox(page)).toHaveValue(PERSONAL_STATEMENT_TITLE)
  })

  test('plain New essay still opens with an empty Title, and Type never fills it', async ({ page }) => {
    await openEssays(page)
    await page.getByRole('button', { name: 'New essay' }).click()
    await expect(titleBox(page)).toBeFocused()
    await expect(titleBox(page)).toHaveValue('')
    await expect(createButton(page)).toBeDisabled()
    await typeSelect(page).selectOption('personal')
    await expect(titleBox(page)).toHaveValue('')
    await expect(createButton(page)).toBeDisabled()
  })
})

test('wiring: only the empty-state opener passes the prefill, and the dialog never derives it from defaultKind', async () => {
  const { readFileSync } = await import('fs')
  const page = readFileSync(new URL('../src/app/essays/EssaysPage.tsx', import.meta.url), 'utf8')
  const dlg = readFileSync(new URL('../src/app/essays/EssayInfoDialog.tsx', import.meta.url), 'utf8')
  const school = readFileSync(new URL('../src/app/schools/SchoolDetailPage.tsx', import.meta.url), 'utf8')
  // Exactly one setDialog carries a title, and it is the constant.
  expect(page.match(/setDialog\(\{[^}]*title:/g)).toEqual(["setDialog({ kind: 'personal', title:"])
  expect(page).toContain('title: PERSONAL_STATEMENT_TITLE')
  expect(school).not.toMatch(/defaultTitle/)
  expect(dlg).not.toMatch(/defaultKind[^\n]*defaultTitle|defaultTitle[^\n]*defaultKind/)
  // No second spelling of the label anywhere in src.
  expect(dlg).not.toContain("'Personal statement'")
  expect(dlg).not.toContain('>Personal statement<')
})
