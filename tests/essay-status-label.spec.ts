/**
 * #225: an essay nobody has written in reads "Not started", not "Drafting", on
 * the Essays list, the student file and the activity writing page.
 *
 * The database gives every new essay a first version whose status is
 * "drafting", so an untouched essay is `not_started` WITH a `drafting` version.
 * That pair is what these screens got wrong.
 *
 * Backend: stubbed. tests/essay-status-label-db.spec.ts walks the same screens
 * with essays the real app and database made.
 */
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import type { Essay, EssayDraft } from '../src/lib/types'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const NOW = '2026-01-01T00:00:00.000Z'
const ME = '11111111-1111-4111-8111-111111111111'
const STUDENT = '22222222-2222-4222-8222-000000000001'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'
const ENTRY = 'cccccccc-cccc-4ccc-8ccc-000000000001'

type EssayStatus = Essay['status']
type VersionStatus = EssayDraft['status']
type Labels = { essay: Record<EssayStatus, string>; version: Record<VersionStatus, string> }

/** The app's own label lists. essays.ts opens the Supabase client, so the browser loads it. */
const labels = (page: Page): Promise<Labels> =>
  page.evaluate(async () => {
    // @ts-ignore: a dev-server path, resolved by Vite
    const m = await import('/src/lib/essays.ts')
    return { essay: m.ESSAY_STATUS_LABELS, version: m.DRAFT_STATUS_LABELS }
  })

/* ---------------- the shared function ---------------- */

test('every essay status with every version status and no version, blank and with words', async ({ page }) => {
  await page.goto('/login')
  const { essay, version } = await labels(page)
  const essayStatuses = Object.keys(essay) as EssayStatus[]
  const versionStatuses = Object.keys(version) as VersionStatus[]
  expect(essayStatuses).toHaveLength(4)
  expect(versionStatuses).toHaveLength(4)

  const contents = ['', ' \n\n ', 'My first sentence.']
  const pairs = essayStatuses.flatMap((e) =>
    [null, ...versionStatuses].flatMap((v) => contents.map((content) => ({ e, v, content }))))
  const got = await page.evaluate(async (all) => {
    // @ts-ignore: a dev-server path, resolved by Vite
    const m = await import('/src/lib/essays.ts')
    return all.map(({ e, v, content }) => m.essayStatusLabel({ status: e, content }, v && { status: v }))
  }, pairs)

  // The version's label wins, as it always has, except on an essay with no words.
  const want = pairs.map(({ e, v, content }) =>
    v === null || (e === 'not_started' && v === 'drafting' && !content.trim()) ? essay[e] : version[v])
  const show = (xs: string[]) => pairs.map(({ e, v, content }, i) => `${e} + ${v ?? 'no version'} + ${JSON.stringify(content)}: ${xs[i]}`)
  expect(show(got)).toEqual(show(want))
})

/* ---------------- the three screens ---------------- */

type Case = { title: string; essay: EssayStatus; version: VersionStatus | null; content?: string; want: (l: Labels) => string }
const CASES: Case[] = [
  { title: 'Untouched', essay: 'not_started', version: 'drafting', want: (l) => l.essay.not_started },
  { title: 'No version', essay: 'not_started', version: null, want: (l) => l.essay.not_started },
  { title: 'Begun', essay: 'drafting', version: 'drafting', want: (l) => l.version.drafting },
  // Done 5: a version that has moved on is never hidden behind "Not started".
  { title: 'Unstarted, awaiting', essay: 'not_started', version: 'awaiting_feedback', want: (l) => l.version.awaiting_feedback },
  { title: 'Unstarted, feedback in', essay: 'not_started', version: 'feedback_in', want: (l) => l.version.feedback_in },
  { title: 'Unstarted, final', essay: 'not_started', version: 'final', want: (l) => l.version.final },
  // Switching version right after typing saves the words but not the status.
  { title: 'Words, status behind', essay: 'not_started', version: 'drafting', content: 'My first sentence.', want: (l) => l.version.drafting },
  { title: 'Only blank lines', essay: 'not_started', version: 'drafting', content: ' \n\n ', want: (l) => l.essay.not_started },
]

const id = (kind: string, i: number) => `00000000-0000-4000-${kind}-${String(i + 1).padStart(12, '0')}`

function seed(cases: Case[], activity: boolean) {
  const essays = cases.map((c, i) => ({
    id: id('8001', i), workspace_id: WS, title: c.title, prompt: '', word_limit: 650,
    kind: activity ? 'activity' : 'supplement', list_school_id: null, status: c.essay, content: c.content ?? '',
    last_edited_by: null, last_edited_at: null, active_draft_id: c.version && id('8002', i),
    on_deck_at: null, due_date: null, uc_piq_number: null,
    activity_entry_id: activity ? ENTRY : null, activity_section: activity ? (['position', 'description'] as const)[i] : null,
    created_at: NOW, updated_at: NOW,
  }))
  const drafts = cases.flatMap((c, i) => c.version
    ? [{ id: id('8002', i), essay_id: id('8001', i), workspace_id: WS, draft_number: 1, name: null, status: c.version,
        content: c.content ?? '', content_rich: null, frozen: false, frozen_at: null, created_at: NOW }]
    : [])
  return { essays, drafts }
}

async function open(page: Page, path: string, role: 'owner' | 'advisor', cases: Case[]) {
  const { essays, drafts } = seed(cases, path.includes('/activity/'))
  const uid = role === 'owner' ? STUDENT : ME
  const user = {
    id: uid, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const person = (pid: string, name: string, role_hint: string) =>
    ({ id: pid, name, email: null, role_hint, onboarded: true, created_at: NOW })
  const student = person(STUDENT, 'Ana Reyes', 'student')
  const profile = role === 'owner' ? student : person(ME, 'Luis Ortiz', 'counselor')
  const workspace = { id: WS, name: "Ana Reyes's College App", owner_id: STUDENT, grad_year: 2027, home_state: null, created_at: NOW }
  const me = { workspace_id: WS, user_id: uid, role, perms: {}, title: null, created_at: NOW }
  const members = [
    { ...me, profile },
    ...(role === 'owner' ? [] : [{ ...me, user_id: STUDENT, role: 'owner', profile: student }]),
  ]
  const entry = {
    id: ENTRY, workspace_id: WS, kind: 'activity', title: '', organization: '', description: '', grades: '',
    hours_per_week: null, weeks_per_year: null, uc_category: null, position: 0, created_at: NOW, updated_at: NOW,
  }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(([key, value, ws]) => {
    localStorage.setItem(key, value)
    localStorage.setItem('quad:ws', ws)
  }, [STORAGE_KEY, JSON.stringify(session), WS] as const)

  const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.routeWebSocket(/realtime/, () => {})
  await page.route(`${SUPABASE_URL}/**`, (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204 })
    if (url.pathname.startsWith('/auth/v1/user')) return json(route, user)
    if (url.pathname === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (!url.pathname.startsWith('/rest/v1/') || url.pathname.includes('/rpc/')) return json(route, [])
    if (!['GET', 'HEAD'].includes(req.method())) return json(route, [])
    const tables: Record<string, unknown[]> = {
      profiles: [profile],
      workspace_members: url.searchParams.has('user_id') ? [{ ...me, workspace }] : members,
      // No essay here is dated, so the "Up next" query (due_date not null) gets none.
      essays: url.searchParams.has('due_date') ? [] : essays,
      essay_drafts: drafts, activities_entries: [entry],
    }
    const rows = tables[url.pathname.slice('/rest/v1/'.length)] ?? []
    if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object'))
      return rows.length
        ? json(route, rows[0])
        : json(route, { code: 'PGRST116', message: 'no rows', details: null, hint: null }, 406)
    return json(route, rows, 200, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
  })
  await page.goto(path)
}

/** Every case's label on a screen, read together so a failure shows them all. */
async function expectLabels(page: Page, cases: Case[], labelOf: (c: Case, i: number) => Locator) {
  const l = await labels(page)
  for (const [i, c] of cases.entries()) await expect(labelOf(c, i)).toBeVisible({ timeout: 15_000 })
  const read = () => Promise.all(cases.map(async (c, i) => `${c.title}: ${await labelOf(c, i).textContent()}`))
  await expect.poll(read).toEqual(cases.map((c) => `${c.title}: ${c.want(l)}`))
}

test('Essays list: an untouched essay reads "Not started"', async ({ page }) => {
  await open(page, '/app/essays', 'owner', CASES)
  await expectLabels(page, CASES, (c) =>
    page.locator('main .row').filter({ has: page.getByRole('link', { name: c.title, exact: true }) }).locator('.essay-actions .tag'))
})

test('Student file: a counselor sees "Not started" on an untouched essay', async ({ page }) => {
  await open(page, `/app/students/${WS}`, 'advisor', CASES)
  await expectLabels(page, CASES, (_, i) => page.locator(`.detail-essay[href$="${id('8001', i)}"] .chip`))
})

/* The page has two boxes, so the cases go in pairs. */
for (const [n, cases] of [CASES.slice(0, 2), CASES.slice(2, 4), CASES.slice(4, 6), CASES.slice(6, 8)].entries())
  test(`Activity writing page: ${cases.map((c) => c.title).join(' / ')}`, async ({ page }) => {
    await open(page, `/app/essays/activity/${ENTRY}`, n === 1 ? 'advisor' : 'owner', cases)
    await expectLabels(page, cases, (_, i) => page.locator(`.aw-box[href$="${id('8001', i)}"] .chip`))
  })
