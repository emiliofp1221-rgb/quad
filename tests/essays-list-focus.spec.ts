/**
 * Item #212: on /app/essays, using a row's or the desk's controls by keyboard
 * keeps your place in the list. Focus never falls to the page body.
 *
 * Before the fix every render of the page rebuilt every row, so the button that
 * opened Adapt was gone when the dialog closed; and nothing moved focus when
 * "+ desk" or "put back" removed the focused button.
 *
 * Backend: stubbed (pattern: essay-row-layout.spec.ts). No database.
 */
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'essays-list-focus@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')
const user = {
  id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
  app_metadata: { provider: 'email' }, user_metadata: { name: 'Focus Tester' }, identities: [], created_at: NOW,
}
const profile = { id: USER_ID, name: 'Focus Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

/* ---------------- the essays ---------------- */

type Seed = { title: string; kind?: string; piq?: number; desk?: boolean }
const seeds: Seed[] = [
  { title: 'Personal statement', kind: 'personal' },
  { title: 'UC question one', piq: 1 },
  { title: 'UC question two', piq: 2 },
  { title: 'Why this college' },
  { title: 'Community essay' },
  { title: 'Roommate letter' },
  { title: 'Desk first', desk: true },
  { title: 'Desk second', desk: true },
]
const build = (list: Seed[]) =>
  list.map((s, i) => ({
    id: `00000000-0000-4000-8001-${String(i).padStart(12, '0')}`, workspace_id: WS_ID, title: s.title, prompt: '',
    word_limit: 350, kind: s.kind ?? 'supplement', list_school_id: null, status: 'drafting', content: 'some words',
    last_edited_by: null, last_edited_at: null, active_draft_id: null,
    on_deck_at: s.desk ? new Date().toISOString() : null as string | null, due_date: null,
    activity_entry_id: null, activity_section: null, uc_piq_number: s.piq ?? null, created_at: NOW, updated_at: NOW,
  }))

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

/** Opens the Essays page. `saved` lists the desk saves; `hold()` keeps them waiting until its result is called. */
async function openEssays(page: Page, extra: Seed[] = []) {
  const essays = build([...seeds, ...extra])
  const saved: Array<{ title: string; onDesk: boolean }> = []
  let gate: Promise<void> = Promise.resolve()
  const hold = () => {
    let release!: () => void
    gate = new Promise((r) => { release = r })
    return release
  }
  const membership = {
    workspace_id: WS_ID, user_id: USER_ID, role: 'owner', perms: {}, created_at: NOW, profile,
    workspace: { id: WS_ID, name: 'Focus Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
  }
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/essays') && req.method() === 'PATCH') {
      const essay = essays.find((e) => `eq.${e.id}` === url.searchParams.get('id'))!
      const { on_deck_at } = req.postDataJSON() as { on_deck_at: string | null }
      await gate
      essay.on_deck_at = on_deck_at
      saved.push({ title: essay.title, onDesk: on_deck_at !== null })
      return route.fulfill({ status: 204, body: '' })
    }
    if (path.endsWith('/essays') && req.method() === 'GET') return json(route, one ? essays[0] : essays)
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
  await expect(page.locator('main .rows .row')).toHaveCount(essays.length)
  return { saved, hold }
}

const titleIn = (scope: Locator, title: string) => scope.getByRole('link', { name: title, exact: true })
const rowOf = (page: Page, title: string) =>
  page.locator('main .rows .row').filter({ has: page.getByRole('link', { name: title, exact: true }) })
const deskItem = (page: Page, title: string) =>
  page.locator('.desk-item').filter({ has: page.getByRole('link', { name: title, exact: true }) })
const addIn = (page: Page, title: string) => rowOf(page, title).locator('.desk-add')
const adaptIn = (page: Page, title: string) => rowOf(page, title).locator('.essay-reuse')
const putBackIn = (page: Page, title: string) => deskItem(page, title).getByRole('button')
const pick = (page: Page) => page.locator('.pile-acts').getByRole('button')
const toasts = (page: Page) => page.locator('.toast')

/** Reaches a row's control the way a keyboard user does: Tab from the row's title. */
async function tabTo(page: Page, title: string, control: Locator) {
  await titleIn(rowOf(page, title), title).focus()
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Tab')
    if (await control.evaluate((el) => el === document.activeElement)) return
  }
  await expect(control).toBeFocused()
}

/** Activates a control without touching focus, as someone who has already moved on would see it. */
const activate = (control: Locator) => control.evaluate((el: HTMLElement) => el.click())

/* ---------------- done 1: the Adapt dialog ---------------- */

for (const title of ['Personal statement', 'Community essay']) {
  for (const how of ['Escape', 'the Close button'] as const) {
    test(`done 1: closing Adapt with ${how} returns to Adapt on the same row (${title})`, async ({ page }) => {
      await openEssays(page)
      await tabTo(page, title, adaptIn(page, title))
      await page.keyboard.press('Enter')
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      if (how === 'Escape') await page.keyboard.press('Escape')
      else await dialog.getByRole('button', { name: 'Close', exact: true }).press('Enter')
      await expect(dialog).toHaveCount(0)
      await expect(adaptIn(page, title)).toBeFocused()
    })
  }
}

/* ---------------- done 2: rows survive a render ---------------- */

test('done 2: a change elsewhere keeps every row in the page and focus where it was', async ({ page }) => {
  const { saved } = await openEssays(page)
  await tabTo(page, 'Community essay', adaptIn(page, 'Community essay'))
  const before = await page.locator('main .rows .row').elementHandles()

  await activate(addIn(page, 'Why this college'))
  await activate(putBackIn(page, 'Desk first'))
  await expect.poll(() => saved.length).toBe(2)
  await expect(addIn(page, 'Why this college')).toHaveCount(0)

  expect(await Promise.all(before.map((row) => row.evaluate((el) => el.isConnected)))).toEqual(seeds.map(() => true))
  await expect(adaptIn(page, 'Community essay')).toBeFocused()
})

/* ---------------- done 3: + desk ---------------- */

for (const title of ['Community essay', 'UC question one', 'Personal statement']) {
  test(`done 3: Enter on + desk moves to that row's title (${title})`, async ({ page }) => {
    const { saved } = await openEssays(page)
    await tabTo(page, title, addIn(page, title))
    await page.keyboard.press('Enter')
    await expect(addIn(page, title)).toHaveCount(0)
    await expect(titleIn(rowOf(page, title), title)).toBeFocused()
    await expect(deskItem(page, title)).toHaveCount(1)
    await expect.poll(() => saved).toEqual([{ title, onDesk: true }])
    await expect(page).toHaveURL(/\/app\/essays$/)
  })
}

/* ---------------- done 4: put back ---------------- */

for (const title of ['Desk first', 'Desk second']) {
  test(`done 4: Enter on put back moves to Pick one for me (${title})`, async ({ page }) => {
    const { saved } = await openEssays(page)
    await titleIn(deskItem(page, title), title).focus()
    await page.keyboard.press('Tab')
    await expect(putBackIn(page, title)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(deskItem(page, title)).toHaveCount(0)
    await expect(pick(page)).toBeFocused()
    await expect.poll(() => saved).toEqual([{ title, onDesk: false }])
  })
}

/* ---------------- done 5: never take focus from someone who moved on ---------------- */

const REMOVALS = [
  { name: '+ desk', control: (p: Page) => addIn(p, 'Community essay'), next: (p: Page) => titleIn(rowOf(p, 'Community essay'), 'Community essay') },
  { name: 'put back', control: (p: Page) => putBackIn(p, 'Desk first'), next: pick },
]
for (const { name, control, next } of REMOVALS) {
  test(`done 5: ${name} leaves focus alone when it was somewhere else`, async ({ page }) => {
    const { saved } = await openEssays(page)
    const elsewhere = adaptIn(page, 'Roommate letter')
    await elsewhere.focus()
    await activate(control(page))
    await expect(control(page)).toHaveCount(0)
    await expect.poll(() => saved.length).toBe(1)
    await expect(toasts(page)).toHaveCount(1)
    await expect(elsewhere).toBeFocused()
  })

  test(`done 5: ${name} moves focus before the save, and not again after it`, async ({ page }) => {
    const { saved, hold } = await openEssays(page)
    const release = hold()
    await control(page).focus()
    await page.keyboard.press('Enter')
    // Asked once, with no waiting: focus moves when the button goes.
    expect(await next(page).evaluate((el) => el === document.activeElement)).toBe(true)
    expect(saved).toEqual([])

    const elsewhere = adaptIn(page, 'Roommate letter')
    await elsewhere.focus()
    release()
    await expect(toasts(page)).toHaveCount(1)
    await expect(elsewhere).toBeFocused()
  })

  test(`${name}: holding Enter down does not also press what focus lands on`, async ({ page }) => {
    const { saved } = await openEssays(page)
    await control(page).focus()
    // A second down with no up between is what a held key sends.
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter')
    await expect(next(page)).toBeFocused()
    await page.keyboard.up('Enter')
    await expect(toasts(page)).toHaveCount(1)
    expect(saved).toHaveLength(1)
    await expect(page).toHaveURL(/\/app\/essays$/)

    // A fresh press works as usual.
    await page.keyboard.press('Enter')
    if (name === 'put back') await expect.poll(() => saved.length).toBe(2)
    else await expect(page).toHaveURL(/\/app\/essays\/.+/)
  })
}

/* ---------------- #235: a click or tap leaves the page where it was ---------------- */

const LONG_DESK: Seed[] = Array.from({ length: 10 }, (_, i) => ({ title: `Long desk ${i + 1}`, desk: true }))
// Wraps to many lines on a phone, so its top can be off screen while "+ desk" is still in reach.
const TALL = 'Tell us about a place that shaped you and what you would bring from it to our campus '.repeat(4).trim()
const TALL_LIST: Seed[] = [...LONG_DESK, { title: TALL }, ...Array.from({ length: 8 }, (_, i) => ({ title: `After ${i + 1}` }))]

const topOf = (el: Locator) => el.evaluate((n) => n.getBoundingClientRect().top)

/** Scrolls at once so the middle of `el` is `y` px down the screen. */
const placeAt = (el: Locator, y: number) =>
  el.evaluate((n, to) => {
    const r = n.getBoundingClientRect()
    window.scrollBy({ top: r.top + r.height / 2 - to, behavior: 'instant' })
  }, y)

/** The furthest `el` gets from `from` over 700 ms: the page scrolls smoothly, so one look can be too early. */
const drift = (el: Locator, from: number) =>
  el.evaluate(async (n, start) => {
    let most = 0
    const end = performance.now() + 700
    while (performance.now() < end) {
      most = Math.max(most, Math.abs(n.getBoundingClientRect().top - start))
      await new Promise(requestAnimationFrame)
    }
    return most
  }, from)

/** All of `el` is on screen and below the sticky masthead. */
const expectFullyInView = (el: Locator) =>
  expect(async () => {
    const box = await el.evaluate((n) => {
      const r = n.getBoundingClientRect()
      const chrome = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--chrome-h'))
      return { above: chrome - r.top, below: r.bottom - window.innerHeight }
    })
    expect(box.above).toBeLessThanOrEqual(0)
    expect(box.below).toBeLessThanOrEqual(0)
  }).toPass({ timeout: 5_000 })

const SCROLLS = [
  {
    name: 'put back', extra: LONG_DESK,
    control: (p: Page) => putBackIn(p, 'Long desk 8'),
    next: pick,
    // The desk item just above the one that goes.
    still: (p: Page) => deskItem(p, 'Long desk 7'),
  },
  {
    name: '+ desk', extra: TALL_LIST,
    control: (p: Page) => addIn(p, TALL),
    next: (p: Page) => titleIn(rowOf(p, TALL), TALL),
    still: (p: Page) => titleIn(rowOf(p, TALL), TALL),
  },
]

test.describe('#235 at 320 px', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true })

  for (const { name, extra, control, next, still } of SCROLLS) {
    /** Opens the page with the control in reach and the place focus goes to off the top. */
    async function openScrolled(page: Page) {
      const opened = await openEssays(page, extra)
      await placeAt(control(page), 200)
      expect(await topOf(next(page))).toBeLessThan(0)
      return opened
    }

    for (const how of ['click', 'tap'] as const) {
      test(`${name}: a ${how} does not scroll the page, and focus still moves on`, async ({ page }) => {
        const { saved, hold } = await openScrolled(page)
        const release = hold()
        const before = await topOf(still(page))
        await control(page)[how]()
        await expect(control(page)).toHaveCount(0)
        expect(await drift(still(page), before)).toBeLessThanOrEqual(1)
        await expect(next(page)).toBeFocused()

        expect(saved).toEqual([])
        release()
        await expect(toasts(page)).toHaveCount(1)
        expect(await drift(still(page), before)).toBeLessThanOrEqual(1)
        await expect(next(page)).toBeFocused()
      })
    }

    test(`${name}: Enter brings what focus lands on fully into view`, async ({ page }) => {
      await openScrolled(page)
      await control(page).evaluate((el: HTMLElement) => el.focus({ preventScroll: true }))
      await page.keyboard.press('Enter')
      await expect(next(page)).toBeFocused()
      await expectFullyInView(next(page))
    })
  }
})
