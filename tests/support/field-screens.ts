/**
 * The screens with form fields, opened on invented data with a stubbed backend.
 * Used by fields-204.spec.ts and by the script that takes its before and after
 * pictures (docs/quad/revamp/fields-204/capture.ts), so both see the same rows.
 *
 * The essay page is not here: it needs a real backend (fields-204-db.spec.ts).
 */
import { expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const STAMP = '2026-09-01T14:00:00.000Z'
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const WS = uid(100)

/** `reader` is a parent who may look at money and decisions but not change them. */
export type Who = 'owner' | 'reader' | 'newcomer'

const people = [
  { id: uid(1), name: 'Nora Whitfield', role: 'owner', hint: 'student', perms: {} },
  { id: uid(2), name: 'Daniel Reyes', role: 'advisor', hint: 'counselor', perms: { planning: 'view' } },
  { id: uid(3), name: 'Ellen Whitfield', role: 'supporter', hint: 'parent', perms: { finance: 'view', decisions: 'view' } },
]
const profileOf = (p: (typeof people)[number]) => ({
  id: p.id, name: p.name, email: `${p.name.split(' ')[0].toLowerCase()}@example.test`, role_hint: p.hint, onboarded: true, created_at: STAMP,
})

const base = {
  workspace_id: WS, catalog_id: null, city: null, category: null, hidden_at: null, round: 'rd', round_date: null, app_status: 'decided',
  app_platform: null, notes: '', residency: null, cost_basis: null, fee_waived: false, net_price: null, app_fee: null,
  cost_in_state: null, created_at: STAMP, updated_at: STAMP,
}
export const SCHOOLS = [
  { ...base, id: uid(200), position: 0, name: 'Tufts University', state: 'MA', cost: 92000, app_fee: 75, net_price: 184250 },
  { ...base, id: uid(201), position: 1, name: 'Boston College', state: 'MA', cost: 91000 },
  { ...base, id: uid(202), position: 2, name: 'University of Vermont', state: 'VT', cost: 62000, cost_in_state: 38000, app_fee: 55 },
]
export const SCHOLARSHIP = 'Harborview Scholars'

const TABLES: Record<string, unknown[]> = {
  list_schools: SCHOOLS,
  decisions: [{
    list_school_id: uid(200), workspace_id: WS, outcome: 'accepted', decided_on: '2026-03-20', deposit_deadline: null,
    committed: false, notes: '', updated_at: STAMP,
  }],
  decision_aid: [{ list_school_id: uid(200), workspace_id: WS, coa: 184250, aid_grants: 41000, aid_work_study: null, aid_loans: 5500 }],
  scholarships: [{
    id: uid(700), workspace_id: WS, name: SCHOLARSHIP, amount: 20000, deadline: '2027-02-01', status: 'applying', url: null, notes: '',
    created_by: uid(1), created_at: STAMP, updated_at: STAMP,
  }],
  conversations: [{ id: uid(800), workspace_id: WS, kind: 'group', dm_key: null, created_by: uid(1), created_at: STAMP }],
  chat_messages: [{
    id: uid(810), conversation_id: uid(800), workspace_id: WS, author_id: uid(2),
    body: 'Your Tufts essay reads well. Can we look at the ending on Tuesday?', created_at: STAMP,
  }],
}

async function stub(page: Page, who?: Who) {
  const me = who === 'reader' ? people[2] : people[0]
  const fresh = who === 'newcomer'
  const profile = { ...profileOf(me), onboarded: !fresh, role_hint: fresh ? null : me.hint }
  const user = {
    id: me.id, aud: 'authenticated', role: 'authenticated', email: profile.email,
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: STAMP,
  }
  const workspace = { id: WS, name: 'Nora’s applications', owner_id: uid(1), grad_year: 2027, home_state: 'MA', created_at: STAMP }
  const members = people.map((p) => ({
    workspace_id: WS, user_id: p.id, role: p.role, perms: p.perms, title: null, created_at: STAMP, profile: profileOf(p), workspace,
  }))
  if (who) {
    const session = {
      access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
      expires_in: 86_400 * 400, expires_at: Math.floor(Date.now() / 1000) + 86_400 * 400, user,
    }
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEY, JSON.stringify(session)] as const)
  }
  await page.routeWebSocket(/realtime/, () => {})
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.route((u) => u.href.startsWith(SUPABASE_URL), (route) => {
    const req = route.request()
    const { pathname: path, searchParams } = new URL(req.url())
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path.endsWith('/rpc/age_confirmed')) return json(route, 200, true)
    if (path.endsWith('/rpc/chat_unread_total')) return json(route, 200, 0)
    if (path.endsWith('/rpc/get_invite_info'))
      return json(route, 200, { valid: true, workspace_name: 'Nora’s applications', inviter_name: 'Nora Whitfield', role: 'supporter' })
    if (path.endsWith('/rpc/get_counselor_invite_info')) return json(route, 200, { valid: true, counselor_name: 'Daniel Reyes' })
    if (!path.startsWith('/rest/v1/') || path.includes('/rpc/')) return json(route, 200, [])
    if (!['GET', 'HEAD'].includes(req.method())) return json(route, 200, [])
    const table = path.slice('/rest/v1/'.length)
    let rows = TABLES[table] ?? []
    if (table === 'profiles') rows = [profile]
    if (table === 'workspace_members') {
      rows = fresh ? [] : searchParams.has('user_id') ? members.filter((m) => m.user_id === me.id) : members
    }
    if ((req.headers().accept ?? '').includes('vnd.pgrst.object')) {
      return rows.length ? json(route, 200, rows[0]) : json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
    }
    return json(route, 200, rows, { 'content-range': `*/${rows.length}` })
  })
}

/** Each opens its screen and returns once the fields on it are ready. */
export const SCREENS = {
  signup: async (page: Page) => {
    await stub(page)
    await page.goto('/signup')
    await expect(page.locator('.field-check')).toBeVisible()
  },
  join: async (page: Page) => {
    await stub(page)
    await page.goto('/join/invented-token')
    await expect(page.locator('.field-check')).toBeVisible()
  },
  'counselor-invite': async (page: Page) => {
    await stub(page)
    await page.goto('/counselor-invite/invented-token')
    await expect(page.locator('.field-check')).toBeVisible()
  },
  onboarding: async (page: Page) => {
    await stub(page, 'newcomer')
    await page.goto('/onboarding')
    await page.getByRole('button', { name: /Student/ }).first().click()
    await expect(page.locator('.select').first()).toBeVisible()
  },
  profile: async (page: Page) => {
    await stub(page, 'owner')
    await page.goto('/app/profile')
    await expect(page.locator('.profile-fields .input').first()).toBeVisible()
  },
  dialog: async (page: Page) => {
    await SCREENS.profile(page)
    await page.getByRole('button', { name: 'Add activity' }).click()
    await expect(page.getByRole('dialog').locator('.textarea')).toBeVisible()
  },
  people: async (page: Page) => {
    await stub(page, 'owner')
    await page.goto('/app/people')
    const access = page.getByRole('button', { name: 'Access', exact: true })
    await expect(access).toHaveCount(2)
    await access.first().click()
    await access.first().click()
    await expect(page.locator('.perm-grid')).toHaveCount(2)
  },
  chat: async (page: Page) => {
    await stub(page, 'owner')
    await page.goto('/app/chat')
    // Phones open on the list of conversations.
    const box = page.locator('.chat-composer .textarea')
    const list = page.locator('.chat-convos button').first()
    await expect(list.or(box).first()).toBeVisible()
    if (!(await box.isVisible())) await list.click()
    await expect(box).toBeVisible()
  },
  aid: async (page: Page) => {
    await stub(page, 'owner')
    await page.goto('/app/aid')
    await expect(page.locator('.aid-costs .cost-input').first()).toBeVisible()
    await expect(page.locator('.sch-row .select')).toBeVisible()
  },
  'aid-read-only': async (page: Page) => {
    await stub(page, 'reader')
    await page.goto('/app/aid')
    await expect(page.locator('.aid-costs .cost-input').first()).toBeDisabled()
  },
  decisions: async (page: Page) => {
    await stub(page, 'owner')
    await page.goto('/app/decisions')
    await expect(page.locator('.money-input').first()).toBeVisible()
  },
  'decisions-read-only': async (page: Page) => {
    await stub(page, 'reader')
    await page.goto('/app/decisions')
    await expect(page.locator('.money-input').first()).toBeDisabled()
  },
  materials: async (page: Page) => {
    await stub(page, 'owner')
    await page.goto('/app/materials')
    await page.getByRole('button', { name: 'Create a format' }).click()
    await expect(page.locator('.brag-q-row')).not.toHaveCount(0)
  },
  settings: async (page: Page) => {
    await stub(page, 'owner')
    await page.goto('/app/settings')
    await page.getByRole('tab', { name: 'Workspace' }).click()
    await expect(page.locator('.set-team-row .input').first()).toBeVisible()
  },
} satisfies Record<string, (page: Page) => Promise<void>>
export type Screen = keyof typeof SCREENS
