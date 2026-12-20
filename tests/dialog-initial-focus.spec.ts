/**
 * Dialog initial focus (work item #156).
 *
 * The shared Dialog (src/components/ui.tsx) must keep a child's autoFocus, and
 * when no child asks for focus it must start on the first control in the body
 * or footer, not on the header's Close button. Close gets focus only when it is
 * the only control; with nothing focusable at all, the title gets focus.
 *
 * Backend stubbed with page.route (pattern: dialog-focus.spec.ts). The signed-in
 * user owns the workspace, so every area is editable.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { PLANNER_LINKS } from '../src/lib/deadlines-shape'
import { SCORE_ROW_NAMES } from '../src/app/row-actions-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const TASK_ID = '00000000-0000-4000-8000-0000000000b1'
const EMAIL = 'dialog-focus@quadtest.dev'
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
  user_metadata: { name: 'Focus Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Focus Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Focus Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
}
const task = {
  id: TASK_ID,
  workspace_id: WS_ID,
  title: 'File the FAFSA',
  notes: '',
  assigned_to: null,
  due_date: null,
  list_school_id: null,
  done: false,
  status: 'todo',
  position: 0,
  created_by: USER_ID,
  created_at: NOW,
  updated_at: NOW,
}

const apScore = {
  id: '00000000-0000-4000-8000-0000000000c1',
  workspace_id: WS_ID,
  kind: 'ap',
  subject: 'Calculus BC',
  section1: 5,
  section2: null,
  test_date: null,
  planned: false,
  position: 0,
  created_at: NOW,
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** `rows` answers GETs on the named tables; everything else is empty. */
async function signIn(page: Page, rows: Record<string, unknown[]> = {}) {
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, {
        access_token: ACCESS_TOKEN,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: exp,
        refresh_token: 'refresh-token',
        user,
      })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const url = route.request().url()
    const one = (route.request().headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (url.includes('/rest/v1/rpc/age_confirmed')) return json(route, true)
    if (url.includes('/rest/v1/profiles')) return json(route, one ? profile : [profile])
    if (url.includes('/rest/v1/workspace_members')) return json(route, one ? membership : [membership])
    const table = new URL(url).pathname.replace('/rest/v1/', '')
    const list = rows[table]
    if (list && route.request().method() === 'GET') return json(route, one ? list[0] ?? {} : list)
    return json(route, one ? {} : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

/** What has focus, sampled right away and again after the app has settled. */
const active = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null
    const d = document.querySelector('[role=dialog]')
    return {
      inDialog: !!d && !!a && d.contains(a),
      isClose: a?.getAttribute('aria-label') === 'Close',
      tag: a?.tagName.toLowerCase() ?? '',
    }
  })

for (const width of [1360, 375]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('New task: focus is in the Task field, and typing goes into it (rule 1, 2)', async ({ page }) => {
      await signIn(page)
      await page.goto(PLANNER_LINKS.todos)
      const opener = page.getByRole('button', { name: 'New task' }).first()

      // By keyboard.
      await opener.focus()
      await page.keyboard.press('Enter')
      const dialog = page.getByRole('dialog')
      const field = dialog.getByRole('textbox', { name: 'Task' })
      await expect(field).toBeFocused()
      await page.waitForTimeout(300)
      await expect(field).toBeFocused()
      await page.keyboard.type('abc')
      await expect(field).toHaveValue('abc')
      await expect(dialog).toBeVisible()

      // Invariant 4: Escape closes, focus goes back to the opener.
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(opener).toBeFocused()

      // By mouse.
      await opener.click()
      await expect(field).toBeFocused()
      await page.waitForTimeout(300)
      await expect(field).toBeFocused()
      await page.keyboard.type('abc')
      await expect(field).toHaveValue('abc')
      await expect(dialog).toBeVisible()
    })

    test('Start your personal statement: focus is in the Title field (rule 2, second caller)', async ({ page }) => {
      await signIn(page)
      await page.goto('/app/essays')
      const opener = page.getByRole('button', { name: /Start (your|the) personal statement/ })
      await opener.click({ timeout: 20_000 })
      const dialog = page.getByRole('dialog')
      const field = dialog.getByRole('textbox', { name: 'Title' })
      await expect(field).toBeFocused()
      await page.waitForTimeout(300)
      await expect(field).toBeFocused()
      await page.keyboard.type('abc')
      await expect(field).toHaveValue(/abc$/)
    })

    test('existing task: focus starts on the first body control, not Close, and Tab still wraps (rules 3, 4, 5)', async ({ page }) => {
      await signIn(page, { tasks: [task] })
      await page.goto(PLANNER_LINKS.todos)
      await page.getByText(task.title).first().click({ timeout: 20_000 })
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await page.waitForTimeout(300)
      const first = await active(page)
      expect(first.inDialog).toBe(true)
      expect(first.isClose).toBe(false)
      // The first focusable in the body, whatever it is (here, the Task input).
      const bodyFirst = await page.evaluate(() => {
        const body = document.querySelector('[role=dialog] .dialog-body')!
        const el = body.querySelector<HTMLElement>('input, select, textarea, button, a[href], [tabindex]')
        return el === document.activeElement
      })
      expect(bodyFirst).toBe(true)
      // Rule 5: nothing typed by accident — the field still holds the task's title.
      await expect(dialog.getByRole('textbox', { name: 'Task' })).toHaveValue(task.title)

      for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Tab')
        expect((await active(page)).inDialog, `Tab #${i + 1} left the dialog`).toBe(true)
      }
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Shift+Tab')
        expect((await active(page)).inDialog, `Shift+Tab #${i + 1} left the dialog`).toBe(true)
      }
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    })

    test('editing an AP score: the autoFocus Subject field keeps focus, though the Test select comes first (rule 2)', async ({ page }) => {
      // The one caller whose autoFocus child is not the first control in the
      // body, so "start on the first body control" alone would put focus on
      // the Test select. Only a kept autoFocus passes.
      await signIn(page, { test_scores: [apScore] })
      await page.goto('/app/profile')
      // Without the score value: the accessible name contains this, plus the score.
      const edit = page.getByRole('button', { name: SCORE_ROW_NAMES.edit('AP', apScore.subject, '—') })
      await edit.focus({ timeout: 20_000 })
      await page.keyboard.press('Enter')
      const dialog = page.getByRole('dialog')
      const subject = dialog.getByRole('textbox', { name: 'Subject' })
      await expect(subject).toBeFocused()
      await page.waitForTimeout(300)
      await expect(subject).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    })
  })
}
