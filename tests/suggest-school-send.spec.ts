/**
 * Suggest a school: pick first, then send (work item #184).
 *
 * Invariant: in Suggest mode there is no path where a school_suggestions row is
 * inserted, or a notification sent, before the Suggest button (or Enter in the
 * note field) is used, and no path where one send makes two rows. Add mode
 * stays one click.
 *
 * The backend is a stubbed fake that keeps its rows in the test (pattern:
 * schools-add-refresh.spec.ts), so counts are of what the app really sent.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { SUGGEST_COPY } from '../src/lib/school-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const OWNER_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'suggest-send@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const MY_NAME = 'Daniel Ortiz'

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
  user_metadata: { name: MY_NAME },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: MY_NAME, email: EMAIL, role_hint: 'counselor', onboarded: true, created_at: NOW }

const CSULB = {
  id: 'cat-csulb',
  name: 'California State University-Long Beach',
  city: 'Long Beach',
  state: 'CA',
  data_tier: 'deep',
  acceptance_rate_overall: 0.4,
  sat_low: 1050,
  sat_high: 1270,
}
const HARVARD = {
  id: 'cat-harvard',
  name: 'Harvard University',
  city: 'Cambridge',
  state: 'MA',
  data_tier: 'deep',
  acceptance_rate_overall: 0.03,
  sat_low: 1500,
  sat_high: 1580,
}

type Role = 'student' | 'supporter'

function membershipFor(role: Role) {
  const owned = role === 'student'
  return {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: owned ? 'owner' : 'supporter',
    perms: owned ? {} : { schools: 'comment' },
    created_at: NOW,
    profile,
    workspace: {
      id: WS_ID,
      name: 'Suggest Test Workspace',
      owner_id: owned ? USER_ID : OWNER_ID,
      grad_year: 2027,
      home_state: null,
      created_at: NOW,
    },
  }
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

interface Fake {
  schools: Record<string, unknown>[]
  suggestions: Record<string, unknown>[]
  suggestionPosts: number
  notifications: Record<string, unknown>[]
  /** Fail this many suggestion inserts before succeeding. */
  failSuggest: number
  /** Hold each suggestion insert this long, so a second press lands while busy. */
  delayMs: number
}

async function stubBackend(page: Page, role: Role) {
  const fake: Fake = { schools: [], suggestions: [], suggestionPosts: 0, notifications: [], failSuggest: 0, delayMs: 0 }
  const membership = membershipFor(role)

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

  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const method = req.method()
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const path = url.pathname

    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/schools_catalog')) return json(route, [CSULB, HARVARD])

    if (path.endsWith('/list_schools')) {
      if (method === 'HEAD')
        return route.fulfill({ status: 200, headers: { 'content-range': `*/${fake.schools.length}` }, body: '' })
      if (method === 'POST') {
        const body = req.postDataJSON() as Record<string, unknown>
        const row = { id: `ls-${fake.schools.length + 1}`, created_at: NOW, hidden_at: null, category: null, ...body }
        fake.schools.push(row)
        return json(route, one ? row : [row], 201)
      }
      if (method === 'GET') {
        const list = [...fake.schools]
        return json(route, one ? (list[0] ?? null) : list, 200, { 'content-range': `0-${list.length - 1}/*` })
      }
    }

    if (path.endsWith('/school_suggestions')) {
      if (method === 'POST') {
        fake.suggestionPosts++
        if (fake.delayMs) await new Promise((r) => setTimeout(r, fake.delayMs))
        if (fake.failSuggest > 0) {
          fake.failSuggest--
          return json(route, { message: 'network trouble', code: '08006' }, 503)
        }
        const body = req.postDataJSON() as Record<string, unknown>
        fake.suggestions.push({ id: `sg-${fake.suggestions.length + 1}`, status: 'pending', created_at: NOW, ...body })
        return route.fulfill({ status: 201, body: '' })
      }
      if (method === 'GET') return json(route, [...fake.suggestions])
    }

    if (path.endsWith('/notifications') && method === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown> | Record<string, unknown>[]
      fake.notifications.push(...(Array.isArray(body) ? body : [body]))
      return route.fulfill({ status: 201, body: '' })
    }

    if (method === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [])
  })

  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
  return fake
}

async function openDialog(page: Page, role: Role) {
  const fake = await stubBackend(page, role)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/schools')
  if (role === 'student') await page.getByRole('button', { name: 'Add your first school' }).click()
  else await page.getByRole('button', { name: /Suggest/ }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  return fake
}

const dialog = (page: Page) => page.getByRole('dialog')
const searchBox = (page: Page) => dialog(page).locator('.school-search input')
const noteField = (page: Page) => dialog(page).getByLabel(SUGGEST_COPY.noteLabel)
const changeButton = (page: Page) => dialog(page).getByRole('button', { name: SUGGEST_COPY.change, exact: true })
const sendButton = (page: Page, name: string) =>
  dialog(page).getByRole('button', { name: `${SUGGEST_COPY.send} ${name}`, exact: true })
const csulbRow = (page: Page) => dialog(page).getByRole('button', { name: new RegExp(CSULB.name) })

async function selectCsulb(page: Page) {
  await searchBox(page).fill('long beach')
  await csulbRow(page).click()
  await expect(dialog(page).locator('.school-selected')).toContainText(CSULB.name)
}

/** Waits long enough for a stray request to have landed. */
const settle = (page: Page) => page.waitForTimeout(500)

test.describe('Add mode stays one click (C1)', () => {
  test('a catalog result adds at once and closes the dialog', async ({ page }) => {
    const fake = await openDialog(page, 'student')
    await searchBox(page).fill('harvard')
    await dialog(page).getByRole('button', { name: /Harvard University/ }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(fake.schools.map((s) => s.name)).toEqual([HARVARD.name])
    expect(fake.suggestionPosts).toBe(0)
  })

  test('the custom row adds at once and closes the dialog', async ({ page }) => {
    const fake = await openDialog(page, 'student')
    await searchBox(page).fill('Quadtest Hill College')
    await dialog(page).getByRole('button', { name: /Quadtest Hill College.*custom school/ }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(fake.schools.map((s) => s.name)).toEqual(['Quadtest Hill College'])
  })

  test('add mode shows no note field and no Suggest step', async ({ page }) => {
    await openDialog(page, 'student')
    await searchBox(page).fill('harvard')
    await expect(dialog(page).getByRole('button', { name: /Harvard University/ })).toBeVisible()
    await expect(noteField(page)).toHaveCount(0)
    await expect(dialog(page).locator('.school-selected')).toHaveCount(0)
  })
})

test.describe('Suggest mode: pick, then send', () => {
  test('clicking a result only selects it: no insert, no bell, focus on the labelled note (C2, C3, C4)', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    // State A: no note field and no send button yet.
    await expect(noteField(page)).toHaveCount(0)
    await expect(dialog(page).locator('.dialog-foot')).toHaveCount(0)

    await selectCsulb(page)
    await settle(page)
    expect(fake.suggestionPosts).toBe(0)
    expect(fake.notifications).toHaveLength(0)

    // State B: the results and search box are gone, one selected row + Change.
    await expect(searchBox(page)).toHaveCount(0)
    await expect(dialog(page).locator('.school-results')).toHaveCount(0)
    await expect(dialog(page).locator('.school-selected')).toContainText(CSULB.city)
    await expect(changeButton(page)).toBeVisible()
    // The note has a visible label (getByLabel), no placeholder, and focus.
    await expect(noteField(page)).toBeFocused()
    await expect(noteField(page)).not.toHaveAttribute('placeholder', /./)
    await expect(dialog(page).locator('label.field .field-label')).toHaveText(SUGGEST_COPY.noteLabel)
    // The send button's name includes the school; the visible word comes first.
    await expect(sendButton(page, CSULB.name)).toBeVisible()
    await expect(sendButton(page, CSULB.name)).toHaveText(new RegExp(`^${SUGGEST_COPY.send}`))
    // The selection is read with the note field.
    const described = await noteField(page).getAttribute('aria-describedby')
    expect(described).toBeTruthy()
    await expect(page.locator(`[id="${described}"]`)).toContainText(CSULB.name)
  })

  test('the note reaches both the row and the bell body; one press sends one of each (C2, C6)', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    await selectCsulb(page)
    await noteField(page).fill('  Close to home, and a real safety.  ')
    await sendButton(page, CSULB.name).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect.poll(() => fake.notifications.length).toBe(1)
    expect(fake.suggestionPosts).toBe(1)
    expect(fake.suggestions).toHaveLength(1)
    expect(fake.suggestions[0]).toMatchObject({
      catalog_id: CSULB.id,
      name: CSULB.name,
      note: 'Close to home, and a real safety.',
      suggested_by: USER_ID,
    })
    expect(fake.notifications[0]).toMatchObject({
      user_id: OWNER_ID,
      kind: 'suggestion',
      title: `${MY_NAME} suggested ${CSULB.name}`,
      body: 'Close to home, and a real safety.',
    })
    await expect(page.locator('.suggestion-card')).toContainText(CSULB.name)
  })

  test('an empty note sends a null bell body', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    await selectCsulb(page)
    await noteField(page).fill('   ')
    await sendButton(page, CSULB.name).click()
    await expect.poll(() => fake.notifications.length).toBe(1)
    expect(fake.suggestions[0]).toMatchObject({ note: '' })
    expect(fake.notifications[0].body).toBeNull()
  })

  test('Enter in the note field sends (C5)', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    await selectCsulb(page)
    await noteField(page).fill('Strong program')
    await noteField(page).press('Enter')
    await expect(dialog(page)).toHaveCount(0)
    await expect.poll(() => fake.notifications.length).toBe(1)
    expect(fake.suggestions.map((s) => s.note)).toEqual(['Strong program'])
  })

  test('a double click on Suggest inserts one row and sends one bell (C5)', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    fake.delayMs = 700
    await selectCsulb(page)
    await noteField(page).fill('Once')
    await sendButton(page, CSULB.name).dblclick()
    await expect(dialog(page)).toHaveCount(0)
    await settle(page)
    expect(fake.suggestionPosts).toBe(1)
    expect(fake.notifications).toHaveLength(1)
  })

  test('two clicks in the same tick insert one row and send one bell (C5, the ref guard)', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    await selectCsulb(page)
    await noteField(page).fill('Once')
    // No render can happen between these two clicks, so only a synchronous
    // guard (a ref, not React state) can stop the second send.
    await sendButton(page, CSULB.name).evaluate((b: HTMLButtonElement) => {
      b.click()
      b.click()
    })
    await expect(dialog(page)).toHaveCount(0)
    await settle(page)
    expect(fake.suggestionPosts).toBe(1)
    expect(fake.notifications).toHaveLength(1)
  })

  test('Enter and then a click while busy inserts one row and sends one bell (C5)', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    fake.delayMs = 700
    await selectCsulb(page)
    await noteField(page).fill('Once')
    await noteField(page).press('Enter')
    // Busy: still focusable (aria-disabled, not disabled), and a click does nothing.
    await expect(sendButton(page, CSULB.name)).toHaveAttribute('aria-disabled', 'true')
    // (Playwright counts aria-disabled as disabled, so check the attribute and
    // force the click past its actionability wait.)
    await expect(sendButton(page, CSULB.name)).not.toHaveAttribute('disabled', /.*/)
    await sendButton(page, CSULB.name).click({ force: true })
    await expect(dialog(page)).toHaveCount(0)
    await settle(page)
    expect(fake.suggestionPosts).toBe(1)
    expect(fake.notifications).toHaveLength(1)
  })

  test('Change brings the results back, focuses the search box, keeps the query and the note (C3)', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    await selectCsulb(page)
    await noteField(page).fill('Kept')
    await changeButton(page).click()
    await expect(searchBox(page)).toBeFocused()
    await expect(searchBox(page)).toHaveValue('long beach')
    await expect(csulbRow(page)).toBeVisible()
    await expect(dialog(page).locator('.school-selected')).toHaveCount(0)
    // Pick another school: the note is still there, and the new school is sent.
    await dialog(page).getByRole('button', { name: /Harvard University/ }).click()
    await expect(noteField(page)).toBeFocused()
    await expect(noteField(page)).toHaveValue('Kept')
    await sendButton(page, HARVARD.name).click()
    await expect.poll(() => fake.notifications.length).toBe(1)
    expect(fake.suggestions.map((s) => [s.name, s.note])).toEqual([[HARVARD.name, 'Kept']])
  })

  test('Escape closes the dialog before a school is selected, sending nothing', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    await searchBox(page).fill('long beach')
    await expect(csulbRow(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    await settle(page)
    expect(fake.suggestionPosts).toBe(0)
  })

  test('Escape closes the dialog after a school is selected, sending nothing', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    await selectCsulb(page)
    await noteField(page).fill('Never sent')
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    await settle(page)
    expect(fake.suggestionPosts).toBe(0)
    expect(fake.notifications).toHaveLength(0)
  })

  test('the custom row only selects, and its name is fixed when selected (C2, plan 4)', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    await searchBox(page).fill('Quadtest Foo')
    await dialog(page).locator('.school-result.custom').click()
    await settle(page)
    expect(fake.suggestionPosts).toBe(0)
    await expect(dialog(page).locator('.school-selected')).toContainText('Quadtest Foo')
    await expect(noteField(page)).toBeFocused()
    // Change, type another name: the earlier selection is gone, the new one is sent.
    await changeButton(page).click()
    await searchBox(page).fill('Quadtest Bar')
    await dialog(page).locator('.school-result.custom').click()
    await sendButton(page, 'Quadtest Bar').click()
    await expect.poll(() => fake.notifications.length).toBe(1)
    expect(fake.suggestions.map((s) => [s.name, s.catalog_id])).toEqual([['Quadtest Bar', null]])
  })

  test('a failed insert keeps the school and the note; the retry sends one row (C7)', async ({ page }) => {
    const fake = await openDialog(page, 'supporter')
    fake.failSuggest = 1
    await selectCsulb(page)
    await noteField(page).fill('Worth a look')
    await sendButton(page, CSULB.name).click()
    await expect(page.locator('.toast-region .toast-text')).toHaveCount(1)
    await expect(dialog(page)).toBeVisible()
    await expect(dialog(page).locator('.school-selected')).toContainText(CSULB.name)
    await expect(noteField(page)).toHaveValue('Worth a look')
    await expect(sendButton(page, CSULB.name)).not.toHaveAttribute('aria-disabled', 'true')
    expect(fake.notifications).toHaveLength(0)

    await sendButton(page, CSULB.name).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect.poll(() => fake.notifications.length).toBe(1)
    expect(fake.suggestionPosts).toBe(2)
    expect(fake.suggestions.map((s) => s.note)).toEqual(['Worth a look'])
    expect(fake.notifications[0].body).toBe('Worth a look')
  })

  for (const width of [320, 375, 430]) {
    test(`state B fits at ${width} px with no horizontal scroll (C9)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await openDialog(page, 'supporter')
      for (const [label, pickIt] of [
        ['csulb', async () => selectCsulb(page)],
        [
          'long-custom',
          async () => {
            await searchBox(page).fill('Quadtest ' + 'Longname'.repeat(7))
            await dialog(page).locator('.school-result.custom').click()
          },
        ],
      ] as const) {
        await pickIt()
        for (const el of [
          dialog(page).locator('.school-selected'),
          dialog(page).locator('label.field'),
          noteField(page),
          changeButton(page),
          dialog(page).locator('.dialog-foot .btn-primary'),
        ]) {
          await expect(el).toBeVisible()
          const box = (await el.boundingBox())!
          expect(box.x).toBeGreaterThanOrEqual(0)
          expect(box.x + box.width).toBeLessThanOrEqual(width)
        }
        const scroll = await page.evaluate(() => {
          const s = document.scrollingElement!
          const d = document.querySelector('.dialog-body') as HTMLElement
          return { doc: s.scrollWidth - s.clientWidth, body: d.scrollWidth - d.clientWidth }
        })
        expect(scroll).toEqual({ doc: 0, body: 0 })
        await page.screenshot({ path: `test-results/184-suggest-selected-${label}-${width}.png` })
        await changeButton(page).click()
      }
    })
  }
})
