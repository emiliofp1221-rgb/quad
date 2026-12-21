/**
 * Schools, brag sheet and Materials copy follows who is reading (work item #185).
 *
 * - Schools subtitle splits on isSupportingAdult (SCHOOLS_SUBTITLE).
 * - Suggestions caps line splits on `editable` = canEdit('schools') (SUGGESTIONS_HEADER),
 *   naming the student's first name, or THE STUDENT when there is none.
 * - Brag-sheet banner: "document vault" is a link only with canView('docs'); the
 *   "reopen" ending only with canEdit('planning') (BRAG_SUBMITTED_BANNER).
 * - Materials blurb and delete confirm say "the vault" for everyone.
 *
 * Copy is asserted through the constants, plus key facts (who is named, no
 * "you"/"reopen" where the viewer can't act). Backend: stubbed, no database.
 */
import { readFileSync } from 'node:fs'
import { test, expect, type Page, type Route } from '@playwright/test'
import {
  SCHOOLS_SUBTITLE,
  SUGGESTIONS_HEADER,
  firstNameUpper,
  schoolsSubtitle,
  suggestionsHeader,
} from '../src/lib/school-copy'
import {
  BRAG_DELETE_SHEET_MESSAGE,
  BRAG_SHEETS_BLURB,
  BRAG_SUBMITTED_BANNER,
  bragBannerEnding,
} from '../src/app/materials-copy'

/* ---------------- pure copy ---------------- */

test.describe('copy helpers', () => {
  test('firstNameUpper takes the first word, upper-cased, or null', () => {
    expect(firstNameUpper('Maya Ortiz')).toBe('MAYA')
    expect(firstNameUpper('  maya   ortiz ')).toBe('MAYA')
    expect(firstNameUpper('Maximilianalexandros')).toBe('MAXIMILIANALEXANDROS')
    expect(firstNameUpper(null)).toBeNull()
    expect(firstNameUpper(undefined)).toBeNull()
    expect(firstNameUpper('')).toBeNull()
    expect(firstNameUpper('   ')).toBeNull()
  })

  test('suggestions header: editors are told you, viewers are told who', () => {
    expect(suggestionsHeader(true, 'Maya')).toBe(SUGGESTIONS_HEADER.editor)
    expect(suggestionsHeader(true, null)).toBe(SUGGESTIONS_HEADER.editor)
    expect(suggestionsHeader(false, 'Maya')).toBe(SUGGESTIONS_HEADER.viewer('Maya'))
    expect(SUGGESTIONS_HEADER.editor).toMatch(/\bYOU ACCEPT$/)
    for (const name of ['Maya', 'Maya Ortiz', null, '', '   ']) {
      const line = suggestionsHeader(false, name)
      expect(line).not.toMatch(/\bYOU\b/)
      expect(line).toMatch(/ ACCEPTS$/)
      expect(line).toBe(line.toUpperCase())
    }
    expect(suggestionsHeader(false, 'Maya Ortiz')).toContain(' MAYA ACCEPTS')
    expect(suggestionsHeader(false, 'Maya Ortiz')).not.toContain('ORTIZ')
    for (const none of [null, undefined, '', '   ']) {
      expect(suggestionsHeader(false, none)).toContain(' THE STUDENT ACCEPTS')
    }
  })

  test('schools subtitle: the student keeps yours, an adult reads the third person', () => {
    expect(schoolsSubtitle(false, 'Maya')).toBe(SCHOOLS_SUBTITLE.student)
    expect(schoolsSubtitle(false, null)).toBe(SCHOOLS_SUBTITLE.student)
    expect(SCHOOLS_SUBTITLE.student).toMatch(/\byours\b/)
    expect(schoolsSubtitle(true, 'Maya')).toBe(SCHOOLS_SUBTITLE.supportingAdult('Maya'))
    expect(schoolsSubtitle(true, 'Maya')).toContain('Maya’s')
    expect(schoolsSubtitle(true, null)).toContain('this student’s')
    for (const name of ['Maya', null]) expect(schoolsSubtitle(true, name)).not.toMatch(/\byours?\b|\btheirs\b/i)
  })

  test('brag banner ending: only an editor is offered reopen; everyone can download', () => {
    expect(bragBannerEnding(true)).toBe(BRAG_SUBMITTED_BANNER.endingEditor)
    expect(bragBannerEnding(false)).toBe(BRAG_SUBMITTED_BANNER.endingViewer)
    expect(bragBannerEnding(true)).toMatch(/reopen/)
    expect(bragBannerEnding(false)).not.toMatch(/reopen/)
    for (const b of [true, false]) expect(bragBannerEnding(b)).toMatch(/^You can download it again/)
    for (const b of [true, false]) expect(bragBannerEnding(b)).toMatch(/\.$/)
  })

  test('vault lines are neutral, and the pages hold no literal "your vault"', () => {
    for (const s of [BRAG_SHEETS_BLURB, BRAG_DELETE_SHEET_MESSAGE, BRAG_SUBMITTED_BANNER.before]) {
      expect(s).not.toMatch(/\byour (document )?vault\b/i)
    }
    expect(BRAG_SHEETS_BLURB).toMatch(/\bthe vault\.$/)
    expect(BRAG_DELETE_SHEET_MESSAGE).toMatch(/\bthe vault stays\.$/)
    expect(`${BRAG_SUBMITTED_BANNER.before}${BRAG_SUBMITTED_BANNER.vault}`).toMatch(/\bthe document vault$/)
    const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const materials = strip(readFileSync('src/app/MaterialsPage.tsx', 'utf8'))
    expect(materials).not.toMatch(/your vault/i)
    const brag = strip(readFileSync('src/app/BragSheetPage.tsx', 'utf8'))
    // The :175 submit toast is out of scope (#185 C8); it is the only one left.
    expect(brag.match(/your (document )?vault/gi) ?? []).toHaveLength(1)
    expect(brag).toContain('saved to your document vault as a PDF')
  })
})

/* ---------------- rendered pages (stubbed backend) ---------------- */

const USER_ID = '00000000-0000-4000-8000-000000000001'
const OWNER_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const SHEET_ID = '00000000-0000-4000-8000-0000000000d1'
const EMAIL = 'viewer-voice@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const LONG_FIRST = 'Maximilianalexandros' // 20 characters (C6)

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
  user_metadata: { name: 'Viewer Tester' },
  identities: [],
  created_at: NOW,
}

type Setup = {
  /** 'owner' = the student; 'supporter' = a supporting adult. */
  role: 'owner' | 'supporter'
  perms: Record<string, string>
  /** The student's profile name when the viewer is an adult (null = no name). */
  ownerName?: string | null
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function signIn(page: Page, s: Setup) {
  const myProfile = { id: USER_ID, name: 'Viewer Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
  const workspace = {
    id: WS_ID,
    name: 'Voice Workspace',
    owner_id: s.role === 'owner' ? USER_ID : OWNER_ID,
    grad_year: 2027,
    home_state: 'CA',
    created_at: NOW,
  }
  const me = { workspace_id: WS_ID, user_id: USER_ID, role: s.role, perms: s.perms, created_at: NOW, profile: myProfile, workspace }
  const ownerProfile = { id: OWNER_ID, name: s.ownerName ?? '', email: 'owner@quadtest.dev', role_hint: 'student', onboarded: true, created_at: NOW }
  const owner = { workspace_id: WS_ID, user_id: OWNER_ID, role: 'owner', perms: {}, created_at: NOW, profile: ownerProfile, workspace }
  const members = s.role === 'owner' ? [me] : [owner, me]
  const school = { id: 'ls-1', workspace_id: WS_ID, name: 'Harvard University', position: 0, created_at: NOW, hidden_at: null, category: null }
  const suggestion = { id: 'sg-1', workspace_id: WS_ID, name: 'California State University Long Beach', status: 'pending', suggested_by: USER_ID, note: null, created_at: NOW }
  const sheet = {
    id: SHEET_ID, workspace_id: WS_ID, template_key: 'classic', template_id: null, title: 'Classic brag sheet', target: '',
    recommender: '', fields: [], answers: {}, status: 'submitted', document_id: null, created_by: OWNER_ID,
    submitted_at: NOW, created_at: NOW, updated_at: NOW,
  }
  const draft = { ...sheet, id: '00000000-0000-4000-8000-0000000000d2', status: 'draft', submitted_at: null, title: 'Humanities brag sheet', template_key: 'humanities' }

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
        : json(route, one ? (all[0] ?? null) : all, 200, { 'content-range': `0-${Math.max(all.length - 1, 0)}/${all.length}` })
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) {
      const id = url.searchParams.get('id')?.replace(/^eq\./, '')
      const p = id === OWNER_ID ? ownerProfile : myProfile
      return json(route, one ? p : [p])
    }
    if (path.endsWith('/workspace_members')) {
      if (url.searchParams.get('user_id')) return rows([me])
      return rows(members)
    }
    if (path.endsWith('/list_schools')) return rows([school])
    if (path.endsWith('/school_suggestions')) return rows([suggestion])
    if (path.endsWith('/brag_sheets')) {
      const id = url.searchParams.get('id')?.replace(/^eq\./, '')
      const all = [sheet, draft]
      return rows(id ? all.filter((x) => x.id === id) : all)
    }
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return rows([])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

const header = (page: Page) => page.locator('.rule-head', { hasText: 'Suggested for the list' })

test.describe('Schools', () => {
  test('student (editor): unchanged subtitle and "you" header, Add it shown', async ({ page }) => {
    await signIn(page, { role: 'owner', perms: {} })
    await page.goto('/app/schools')
    await expect(page.locator('.ph-sub')).toHaveText(SCHOOLS_SUBTITLE.student)
    await expect(header(page).locator('.quiet')).toHaveText(SUGGESTIONS_HEADER.editor)
    await expect(page.getByRole('button', { name: 'Add it' })).toBeVisible()
  })

  test('adult who can only suggest: third-person subtitle, header names the student, no Add it', async ({ page }) => {
    await signIn(page, { role: 'supporter', perms: { schools: 'comment' }, ownerName: 'Maya Ortiz' })
    await page.goto('/app/schools')
    await expect(page.locator('.ph-sub')).toHaveText(SCHOOLS_SUBTITLE.supportingAdult('Maya'))
    await expect(header(page).locator('.quiet')).toHaveText(SUGGESTIONS_HEADER.viewer('Maya'))
    await expect(page.locator('.suggestion-card')).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Add it' })).toHaveCount(0)
  })

  test('adult who can edit: third-person subtitle, but the action line stays "you"', async ({ page }) => {
    await signIn(page, { role: 'supporter', perms: { schools: 'edit' }, ownerName: 'Maya Ortiz' })
    await page.goto('/app/schools')
    await expect(page.locator('.ph-sub')).toHaveText(SCHOOLS_SUBTITLE.supportingAdult('Maya'))
    await expect(header(page).locator('.quiet')).toHaveText(SUGGESTIONS_HEADER.editor)
    await expect(page.getByRole('button', { name: 'Add it' })).toBeVisible()
  })

  test('student with no name: header falls back to THE STUDENT', async ({ page }) => {
    await signIn(page, { role: 'supporter', perms: { schools: 'view' }, ownerName: null })
    await page.goto('/app/schools')
    await expect(page.locator('.ph-sub')).toHaveText(SCHOOLS_SUBTITLE.supportingAdult(null))
    await expect(header(page).locator('.quiet')).toHaveText(SUGGESTIONS_HEADER.viewer(null))
  })

  for (const width of [320, 375, 430]) {
    test(`a 20-character first name fits the header at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await signIn(page, { role: 'supporter', perms: { schools: 'view' }, ownerName: `${LONG_FIRST} Ortiz` })
      await page.goto('/app/schools')
      const quiet = header(page).locator('.quiet')
      await expect(quiet).toHaveText(SUGGESTIONS_HEADER.viewer(LONG_FIRST))
      const label = header(page).locator('span').first()
      const [a, b, head] = await Promise.all([label.boundingBox(), quiet.boundingBox(), header(page).boundingBox()])
      const overlap = !(a!.x + a!.width <= b!.x || b!.x + b!.width <= a!.x || a!.y + a!.height <= b!.y || b!.y + b!.height <= a!.y)
      expect(overlap, 'header text overlaps "Suggested for the list"').toBe(false)
      expect(b!.x + b!.width).toBeLessThanOrEqual(head!.x + head!.width + 0.5)
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(scroll).toBeLessThanOrEqual(0)
      // The name is never broken mid-word.
      expect(await quiet.evaluate((el) => getComputedStyle(el).overflowWrap)).not.toBe('anywhere')
      await page.screenshot({ path: `test-results/185-header-${width}.png`, fullPage: false })
    })
  }
})

test.describe('Brag sheet banner', () => {
  const banner = (page: Page) => page.locator('.brag-done-banner p')
  const cases = [
    { name: 'can edit and see the vault', perms: {}, link: true, edit: true },
    { name: 'can edit, cannot see the vault', perms: { docs: 'none' }, link: false, edit: true },
    { name: 'can see the vault, cannot edit', perms: { planning: 'view' }, link: true, edit: false },
    { name: 'can neither edit nor see the vault', perms: { planning: 'view', docs: 'none' }, link: false, edit: false },
  ]
  for (const c of cases) {
    test(`viewer who ${c.name}`, async ({ page }) => {
      await signIn(page, { role: 'owner', perms: c.perms })
      await page.goto(`/app/brag-sheets/${SHEET_ID}`)
      const expected = `${BRAG_SUBMITTED_BANNER.before}${BRAG_SUBMITTED_BANNER.vault}${BRAG_SUBMITTED_BANNER.after}${bragBannerEnding(c.edit)}`
      await expect(banner(page)).toHaveText(expected)
      const link = banner(page).getByRole('link', { name: BRAG_SUBMITTED_BANNER.vault, exact: true })
      if (c.link) await expect(link).toHaveAttribute('href', '/app/materials')
      else {
        await expect(banner(page).locator('a')).toHaveCount(0)
        await expect(banner(page)).toContainText(BRAG_SUBMITTED_BANNER.vault)
      }
      // The banner offers reopen only when a Reopen control is really there.
      await expect(page.getByRole('button', { name: /reopen/i })).toHaveCount(c.edit ? 1 : 0)
    })
  }
})

test.describe('Materials', () => {
  test('brag blurb and delete confirm say the vault', async ({ page }) => {
    await signIn(page, { role: 'owner', perms: {} })
    await page.goto('/app/materials')
    await expect(page.getByText(BRAG_SHEETS_BLURB, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /^Delete Humanities brag sheet/ }).click()
    await expect(page.getByRole('dialog')).toContainText(BRAG_DELETE_SHEET_MESSAGE)
  })
})
