/**
 * Dialog keyboard focus (work item #26, WCAG 2.4.3 / 2.1.2).
 *
 * The shared Dialog (src/components/ui.tsx) must move focus in on open, keep
 * Tab and Shift+Tab inside, give focus back to the opener on close, and a busy
 * button must never drop focus to <body>.
 *
 * The Supabase backend is stubbed with page.route (pattern: auth-errors.spec.ts),
 * so no account is created and no backend is needed. Sign-in is a stubbed token
 * grant; the REST calls the app shell makes get one profile and one workspace.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const OWNER_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'focus@quadtest.dev'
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

const profile = {
  id: USER_ID,
  name: 'Focus Tester',
  email: EMAIL,
  role_hint: 'student',
  onboarded: true,
  created_at: NOW,
}

// Joined, not owned: deleting the account then sweeps no files and goes
// straight to the delete_account RPC, which the test makes fail.
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'student',
  perms: {},
  created_at: NOW,
  workspace: {
    id: WS_ID,
    name: 'Focus Test Workspace',
    owner_id: OWNER_ID,
    grad_year: 2027,
    home_state: null,
    created_at: NOW,
  },
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function stubBackend(page: Page) {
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
    // An email account confirmed 13+ at sign-up (#13).
    if (url.includes('/rest/v1/rpc/age_confirmed')) return json(route, true)
    if (url.includes('/rest/v1/rpc/delete_account'))
      // Slow enough that the busy state is observable, then a failure.
      return new Promise<void>((r) => setTimeout(r, 400)).then(() =>
        json(route, { message: 'Simulated failure', code: 'XX000' }, 500),
      )
    if (url.includes('/rest/v1/profiles')) return json(route, one ? profile : [profile])
    if (url.includes('/rest/v1/workspace_members')) return json(route, one ? membership : [membership])
    return json(route, one ? {} : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
}

async function openSettings(page: Page, tab = 'Your data') {
  await stubBackend(page)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/settings')
  await page.getByRole('tab', { name: tab }).click({ timeout: 20_000 })
}

/** Is document.activeElement inside the open [role=dialog]? */
const focusInDialog = (page: Page) =>
  page.evaluate(() => {
    const d = document.querySelector('[role=dialog]')
    return !!d && d.contains(document.activeElement)
  })

const activeDesc = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement
    if (!a || a === document.body) return 'body'
    return `${a.tagName.toLowerCase()}:${(a.getAttribute('aria-label') ?? a.textContent ?? '').trim()}`
  })

test('delete-account dialog: focus moves in, is trapped, and returns to the opener', async ({ page }) => {
  await openSettings(page)
  const opener = page.getByRole('button', { name: 'Delete account…' })
  await opener.focus()
  await page.keyboard.press('Enter')

  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  // 5: named by its visible title.
  await expect(dialog).toHaveAccessibleName('Delete your account')
  // 1: focus is inside the dialog straight away.
  expect(await focusInDialog(page)).toBe(true)

  // 2: Tab and Shift+Tab never leave; they wrap.
  const forward: string[] = []
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    expect(await focusInDialog(page), `Tab #${i + 1} left the dialog`).toBe(true)
    forward.push(await activeDesc(page))
  }
  // Close (X) and the confirm input are the only enabled controls besides Cancel,
  // so eight presses must have wrapped and revisited one.
  expect(new Set(forward).size).toBeLessThan(forward.length)
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Shift+Tab')
    expect(await focusInDialog(page), `Shift+Tab #${i + 1} left the dialog`).toBe(true)
  }

  // 3: Escape closes and focus goes back to the opener.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()

  // 3: the Close (X) button, from the keyboard.
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close' }).focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()

  // 3: Cancel.
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()
})

test('delete-account dialog: a failed delete keeps focus in the dialog, never on <body>', async ({ page }) => {
  await openSettings(page)
  await page.getByRole('button', { name: 'Delete account…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').fill('delete')
  const confirm = dialog.getByRole('button', { name: /Delete my account|Deleting…/ })
  await confirm.focus()
  await page.keyboard.press('Enter')

  // While busy: still focused, and a second press does nothing.
  await expect(confirm).toHaveText('Deleting…')
  expect(await activeDesc(page)).not.toBe('body')
  expect(await focusInDialog(page)).toBe(true)

  // 4: after the failure, focus is still inside the dialog.
  await expect(dialog.locator('.field-error')).toBeVisible()
  await expect(confirm).toHaveText('Delete my account')
  expect(await activeDesc(page)).not.toBe('body')
  expect(await focusInDialog(page)).toBe(true)
  await page.keyboard.press('Tab')
  expect(await focusInDialog(page)).toBe(true)
})

test('delete-account dialog: a busy confirm button cannot be pressed twice', async ({ page }) => {
  await openSettings(page)
  let calls = 0
  page.on('request', (r) => {
    if (r.url().includes('/rest/v1/rpc/delete_account')) calls++
  })
  await page.getByRole('button', { name: 'Delete account…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').fill('delete')
  const confirm = dialog.getByRole('button', { name: /Delete my account|Deleting…/ })
  await confirm.click()
  await expect(confirm).toHaveText('Deleting…')
  await confirm.click({ force: true })
  await page.keyboard.press('Enter')
  await expect(dialog.locator('.field-error')).toBeVisible()
  expect(calls).toBe(1)
})

test('backdrop click still closes the dialog', async ({ page }) => {
  await openSettings(page)
  await page.getByRole('button', { name: 'Delete account…' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.mouse.click(5, 5)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('ConfirmDialog: focus moves in, is trapped, returns to the opener, and stays in while busy', async ({ page }) => {
  await openSettings(page, 'Security')
  // Hold the global sign-out request open so the busy state can be inspected.
  // (Supabase clears the local session after any sign-out, so the test stops
  // at the busy check rather than waiting for the dialog to close.)
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  await page.route('**/auth/v1/logout**', async (route) => {
    await held
    await json(route, { message: 'Simulated failure' }, 500).catch(() => {})
  })
  // The page's button comes before the dialog's, which is portalled to the end of <body>.
  const opener = page.getByRole('button', { name: 'Sign out everywhere' }).first()
  await opener.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveAccessibleName('Sign out everywhere?')
  expect(await focusInDialog(page)).toBe(true)

  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Shift+Tab')
    expect(await focusInDialog(page), `Shift+Tab #${i + 1} left the dialog`).toBe(true)
  }
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab')
    expect(await focusInDialog(page), `Tab #${i + 1} left the dialog`).toBe(true)
  }

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()

  await page.keyboard.press('Enter')
  const confirm = dialog.getByRole('button', { name: 'Sign out everywhere' })
  await confirm.focus()
  const signingOut = page.waitForRequest('**/auth/v1/logout**')
  await page.keyboard.press('Enter')
  await signingOut
  // Busy: focus has not fallen to <body>, and Tab stays inside.
  expect(await activeDesc(page)).not.toBe('body')
  expect(await focusInDialog(page)).toBe(true)
  await page.keyboard.press('Tab')
  expect(await focusInDialog(page)).toBe(true)
  release()
})
