/**
 * Planner > Schedule gets an "Add a date" button (#28).
 *
 * The Schedule view's empty state says "add a date"; the same screen must
 * carry the button that does it, in the header and in the empty state. Both
 * open the event dialog on today's date; saving puts the new date in the list
 * without a reload. Someone who can't edit planning sees no button and no
 * instruction. The Month view's Add is primary, not the reserved accent.
 *
 * Supabase is stubbed in the browser with page.route (pattern from
 * today-people-solo.spec.ts); no backend. The stub keeps an in-memory events
 * table so a POST shows up on the next GET.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { SCHEDULE_COPY, EVENT_KIND_LABEL, itemLabel, type DatedItem } from '../src/lib/deadlines-shape'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const USER_ID = '11111111-1111-4111-8111-111111111111'
const OWNER_ID = '22222222-2222-4222-8222-222222222222'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const NOW = '2026-12-11T00:00:00.000Z'

/** Today in the browser's local zone, as the app computes it (toDateOnly). */
const localToday = (page: Page) =>
  page.evaluate(() => {
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  })

async function setup(page: Page, opts: { readOnly?: boolean; events?: Record<string, unknown>[] } = {}) {
  const events: Record<string, unknown>[] = [...(opts.events ?? [])]
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'student@quadtest.dev',
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: NOW,
  }
  const profile = {
    id: USER_ID, name: 'Test Person', email: user.email,
    role_hint: opts.readOnly ? 'parent' : 'student', onboarded: true, created_at: NOW,
  }
  const ownerProfile = {
    id: OWNER_ID, name: 'Sam Owner', email: 'owner@quadtest.dev', role_hint: 'student', onboarded: true, created_at: NOW,
  }
  const workspace = {
    id: WS, name: 'My applications', owner_id: opts.readOnly ? OWNER_ID : USER_ID,
    grad_year: 2027, home_state: null, created_at: NOW,
  }
  // `viewer` is the role that can write nothing anywhere: canEdit('planning') is false.
  const mine = {
    workspace_id: WS, user_id: USER_ID, role: opts.readOnly ? 'viewer' : 'owner', perms: {}, title: null, created_at: NOW,
  }
  const members = opts.readOnly
    ? [
        { workspace_id: WS, user_id: OWNER_ID, role: 'owner', perms: {}, title: null, created_at: NOW, profile: ownerProfile },
        { ...mine, profile },
      ]
    : [{ ...mine, profile }]
  const session = {
    access_token: 'stub-access-token',
    refresh_token: 'stub-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600 * 24,
    user,
  }
  await page.addInitScript(
    ([key, value]) => {
      if (!sessionStorage.getItem('stub-seeded')) {
        localStorage.setItem(key, value)
        sessionStorage.setItem('stub-seeded', '1')
      }
    },
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )

  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()

    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})

    // The seeded user is a confirmed 13+ account (#13), so /app skips the age gate.
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)

    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (table === 'events' && method === 'POST') {
        const body = req.postDataJSON()
        const row = { id: `ev-${events.length + 1}`, created_at: NOW, ...(Array.isArray(body) ? body[0] : body) }
        events.push(row)
        return json(route, 201, [row])
      }
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : members
      } else if (table === 'events') rows = events
      const accept = req.headers()['accept'] ?? ''
      if (accept.includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  return { events }
}

const header = (page: Page) => page.locator('.ph-actions')
const empty = (page: Page) => page.locator('.empty')
const addIn = (scope: ReturnType<Page['locator']>) =>
  scope.getByRole('button', { name: SCHEDULE_COPY.add, exact: true })

for (const size of [{ width: 1360, height: 900 }, { width: 375, height: 740 }]) {
  test.describe(`at ${size.width}px`, () => {
    test.use({ viewport: size })

    test('empty + editable: both Add a date buttons are on screen without scrolling', async ({ page }) => {
      await setup(page)
      await page.goto('/app/planner')
      await expect(empty(page)).toContainText(SCHEDULE_COPY.emptyEditable)
      await expect(addIn(header(page))).toBeInViewport()
      await expect(addIn(empty(page))).toBeInViewport()
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
    })

    for (const where of ['header', 'empty state'] as const) {
      test(`the ${where} button opens the dialog on today, and a save lists the date without a reload`, async ({ page }) => {
        const { events } = await setup(page)
        await page.goto('/app/planner')
        await page.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true))
        const button = addIn(where === 'header' ? header(page) : empty(page))
        await button.click()
        const dialog = page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        await expect(dialog.locator('input[type="date"]')).toHaveValue(await localToday(page))

        await dialog.getByRole('textbox').first().fill('SAT')
        await dialog.locator('.dialog-foot .btn-primary').click()
        await expect(dialog).toBeHidden()
        expect(events).toHaveLength(1)
        await expect(page.locator('.rows')).toContainText('SAT')
        await expect(empty(page)).toHaveCount(0)
        expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true)
        // The empty-state button is gone after the first save; focus lands on the header one.
        await expect(addIn(header(page))).toBeFocused()
      })
    }

    test('cancel gives focus back to the button that opened the dialog', async ({ page }) => {
      await setup(page)
      await page.goto('/app/planner')
      for (const scope of [header(page), empty(page)]) {
        await addIn(scope).focus()
        await page.keyboard.press('Enter')
        await expect(page.getByRole('dialog')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toBeHidden()
        await expect(addIn(scope)).toBeFocused()
      }
    })

    test('a full schedule still has the header button', async ({ page }) => {
      await setup(page, {
        events: [{ id: 'ev-x', workspace_id: WS, title: 'ACT', kind: 'test', date: '2099-01-10', notes: '', list_school_id: null, created_by: USER_ID, created_at: NOW }],
      })
      await page.goto('/app/planner')
      await expect(page.locator('.rows')).toContainText('ACT')
      await expect(addIn(header(page))).toBeInViewport()
      await expect(empty(page)).toHaveCount(0)
    })

    test('read-only: no Add a date anywhere, and no instruction to add one', async ({ page }) => {
      await setup(page, { readOnly: true })
      await page.goto('/app/planner')
      await expect(empty(page)).toContainText(SCHEDULE_COPY.emptyReadOnly)
      await expect(empty(page)).not.toContainText(/add a date/i)
      await expect(page.getByRole('button', { name: SCHEDULE_COPY.add })).toHaveCount(0)
    })

    test('Month and To-dos show no header add; Month Add is primary, not accent', async ({ page }) => {
      await setup(page)
      await page.goto('/app/planner')
      await header(page).getByRole('button', { name: 'Month' }).click()
      await expect(addIn(header(page))).toHaveCount(0)
      const monthAdd = page.locator('.cal-bar').getByRole('button', { name: 'Add' })
      await expect(monthAdd).toHaveClass(/\bbtn-primary\b/)
      await expect(monthAdd).not.toHaveClass(/\bbtn-accent\b/)
      await header(page).getByRole('button', { name: 'To-dos' }).click()
      await expect(addIn(header(page))).toHaveCount(0)
    })

    test('read-only Month view has no Add', async ({ page }) => {
      await setup(page, { readOnly: true })
      await page.goto('/app/planner?view=month')
      await expect(page.locator('.cal-bar')).toBeVisible()
      await expect(page.locator('.cal-bar').getByRole('button', { name: 'Add' })).toHaveCount(0)
    })
  })
}

/* #114: the Type picker and the Planner use one word per events.kind. The
   picker's options come from EVENT_KIND_LABEL, so the option a person picks is
   the word the Schedule row and the Month day sheet show for the saved date. */
test.describe('#114 Type picker words match the Planner', () => {
  test.use({ viewport: { width: 375, height: 740 } })

  const kinds = Object.keys(EVENT_KIND_LABEL) as (keyof typeof EVENT_KIND_LABEL)[]

  test('each option equals itemLabel() for a saved row of that kind; order and default unchanged', async ({ page }) => {
    await setup(page)
    await page.goto('/app/planner')
    await addIn(header(page)).click()
    const select = page.getByRole('dialog').getByRole('combobox').first()
    await expect(select).toHaveValue('other')
    const options = await select.locator('option').evaluateAll((els) =>
      els.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent })),
    )
    // Order as shipped before #114, default first.
    expect(options.map((o) => o.value)).toEqual(['other', 'deadline', 'test', 'visit', 'aid'])
    // Built from the record: same set of kinds, no second list.
    expect(options.map((o) => o.value)).toEqual(kinds)
    for (const o of options) {
      const k = o.value as keyof typeof EVENT_KIND_LABEL
      const saved: DatedItem = {
        id: `event:${k}`, kind: 'event', eventKind: k, title: 'x', date: '2099-01-10', link: '/app/planner',
      } as DatedItem
      expect(o.text).toBe(itemLabel(saved))
    }
  })

  for (const k of ['other', 'deadline', 'test', 'visit', 'aid'] as const) {
    test(`a date added as ${k} shows the picked word on the Schedule row and the Month day sheet`, async ({ page }) => {
      const { events } = await setup(page)
      await page.goto('/app/planner')
      await addIn(header(page)).click()
      const dialog = page.getByRole('dialog')
      const select = dialog.getByRole('combobox').first()
      if (k !== 'other') await select.selectOption(k)
      const picked = (await select.locator('option:checked').textContent())!
      await dialog.getByRole('textbox').first().fill('Meet Mr. Ortiz')
      await dialog.locator('.dialog-foot .btn-primary').click()
      await expect(dialog).toBeHidden()
      expect(events[0].kind).toBe(k)

      const scheduleTag = page.locator('.rows .row', { hasText: 'Meet Mr. Ortiz' }).locator('.tag')
      await expect(scheduleTag).toHaveText(picked.toLowerCase())
      // The tag is lower-cased in markup and capitalised by CSS: same word, letter for letter.
      expect((await scheduleTag.textContent())!.toUpperCase()).toBe(picked.toUpperCase())

      await header(page).getByRole('button', { name: 'Month' }).click()
      await page.locator('.cal-cell.today').click()
      const sheet = page.getByRole('dialog')
      const sheetTag = sheet.locator('.row', { hasText: 'Meet Mr. Ortiz' }).locator('.tag')
      await expect(sheetTag).toHaveText(picked.toLowerCase())
    })
  }
})
