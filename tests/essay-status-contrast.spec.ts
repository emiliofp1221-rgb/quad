/**
 * #228: the "Drafting" status reads at 4.5:1 or more where it really renders,
 * on the Essays list and on the activity writing page, wide and narrow.
 * The stylesheet-wide check is in contrast-108.spec.ts.
 *
 * Backend: stubbed (pattern: essay-row-layout.spec.ts). No database.
 */
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const ENTRY_ID = '00000000-0000-4000-8000-0000000000bb'
const EMAIL = 'essay-status-contrast@quadtest.dev'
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
  app_metadata: { provider: 'email' }, user_metadata: { name: 'Tag Tester' }, identities: [], created_at: NOW,
}
const profile = { id: USER_ID, name: 'Tag Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID, user_id: USER_ID, role: 'owner', perms: {}, created_at: NOW, profile,
  workspace: { id: WS_ID, name: 'Tag Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
}
const entry = {
  id: ENTRY_ID, workspace_id: WS_ID, kind: 'activity', title: 'Robotics captain', organization: 'School', description: 'Builds robots',
  grades: '11', hours_per_week: 5, weeks_per_year: 30, uc_category: null, position: 0, created_at: NOW, updated_at: NOW,
}
const essay = (n: number, section: 'position' | 'description' | null) => ({
  id: `00000000-0000-4000-8001-00000000000${n}`, workspace_id: WS_ID, title: section ? 'Robotics captain' : 'Personal statement',
  prompt: '', word_limit: 650, kind: section ? 'activity' : 'personal_statement', list_school_id: null, status: 'drafting',
  content: 'A few words', last_edited_by: null, last_edited_at: null, active_draft_id: `00000000-0000-4000-8002-00000000000${n}`,
  on_deck_at: null, due_date: null, activity_entry_id: section ? ENTRY_ID : null, activity_section: section,
  uc_piq_number: null, created_at: NOW, updated_at: NOW,
})
const essays = [essay(1, null), essay(2, 'position'), essay(3, 'description')]
const drafts = essays.map((e) => ({
  id: e.active_draft_id, essay_id: e.id, workspace_id: WS_ID, draft_number: 1, name: null, status: 'drafting',
  content: '', content_rich: null, frozen: false, frozen_at: null, created_at: NOW,
}))

const json = (route: Route, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function signIn(page: Page) {
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    return json(route, url.includes('/user') ? user : {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const url = new URL(route.request().url())
    const one = (route.request().headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const answer = (rows: object[]) => json(route, one ? rows[0] ?? null : rows, { 'content-range': `*/${rows.length}` })
    if (url.pathname.endsWith('/rpc/age_confirmed')) return json(route, true)
    if (url.pathname.endsWith('/profiles')) return answer([profile])
    if (url.pathname.endsWith('/workspace_members')) return answer([membership])
    if (url.pathname.endsWith('/activities_entries')) return answer([entry])
    if (url.pathname.endsWith('/essay_drafts')) return answer(drafts)
    if (url.pathname.endsWith('/essays'))
      return answer(url.searchParams.has('activity_entry_id') ? essays.filter((e) => e.activity_entry_id) : essays)
    return answer([])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

/** WCAG contrast of an element's own computed text and background colours (both opaque). */
const contrast = (el: Locator) =>
  el.evaluate((node) => {
    const cs = getComputedStyle(node)
    const lum = (c: string) => {
      const m = c.match(/^rgb\((\d+), (\d+), (\d+)\)$/)
      if (!m) throw new Error(`not an opaque rgb colour: ${c}`)
      const [r, g, b] = m.slice(1).map((v) => {
        const x = Number(v) / 255
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [a, b] = [lum(cs.color), lum(cs.backgroundColor)]
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  })

const SCREENS = [
  { name: 'Essays list', path: '/app/essays', tag: 'main .rows .tag-sun' },
  { name: 'activity writing page', path: `/app/essays/activity/${ENTRY_ID}`, tag: 'main .st-chip.st-drafting' },
]

for (const width of [1280, 320])
  for (const { name, path, tag } of SCREENS)
    test(`${name}, ${width}px: the drafting status reads at 4.5:1 or more`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await signIn(page)
      await page.goto(path)
      const status = page.locator(tag).first()
      await expect(status).toBeVisible()
      // The list can redraw while it loads; a node that has left the page has no colours, so measure again.
      let measured = 0
      await expect(async () => { measured = await contrast(status) }).toPass({ timeout: 10_000 })
      console.log(`${name} ${width}px: ${measured.toFixed(2)}:1`)
      expect(measured).toBeGreaterThanOrEqual(4.5)
    })
