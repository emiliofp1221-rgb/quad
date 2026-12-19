/**
 * Document vault "Upload file" from the keyboard (work item #134).
 *
 * It was a <label class="btn"> wrapping <input type="file" hidden>: the label
 * can't take focus and the hidden input is out of the tab order, so a keyboard
 * or switch user could never upload. It is now a real button that opens the
 * picker.
 *
 * Backend: stubbed (pattern: recommender-uc-chips.spec.ts), with a stateful
 * documents table and a recorded vault bucket. No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { BRAG_CONTROL_NAMES } from '../src/app/materials-copy'
import { BUILTIN_BRAG_TEMPLATES } from '../src/lib/bragsheets'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const OTHER_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'vault-kbd@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const FILE_NAME = 'Quadtest_Transcript.pdf'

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
  user_metadata: { name: 'Vault Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Vault Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

type Who = 'owner' | 'advisor-view' | 'advisor-edit'
function membershipFor(who: Who) {
  const owner = who === 'owner'
  return {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: owner ? 'owner' : 'advisor',
    perms: owner ? {} : { docs: who === 'advisor-view' ? 'view' : 'edit' },
    created_at: NOW,
    profile: owner ? profile : { ...profile, role_hint: 'counselor' },
    workspace: { id: WS_ID, name: 'Vault Workspace', owner_id: owner ? USER_ID : OTHER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
  }
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

type Doc = { id: string; workspace_id: string; name: string; storage_path: string; url: string | null; uploaded_by: string; created_at: string }

/** Signs in over a stub. `holdUpload` keeps the storage upload pending until
    the returned `release()` is called. */
async function openMaterials(page: Page, who: Who, opts: { holdUpload?: boolean; seedDocs?: number } = {}) {
  const docs: Doc[] = Array.from({ length: opts.seedDocs ?? 0 }, (_, i) => ({
    id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
    workspace_id: WS_ID,
    name: `Quadtest_Seed_${i}.pdf`,
    storage_path: `${WS_ID}/seed-${i}.pdf`,
    url: null,
    uploaded_by: USER_ID,
    created_at: NOW,
  }))
  const uploads: string[] = []
  const docInserts: Array<Record<string, unknown>> = []
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  const membership = membershipFor(who)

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
    if (path.endsWith('/documents')) {
      if (req.method() === 'POST') {
        const body = req.postDataJSON() as Record<string, unknown>
        docInserts.push(body)
        docs.unshift({ id: `00000000-0000-4000-8000-0000000000d${docs.length}`, url: null, created_at: new Date().toISOString(), ...body } as Doc)
        return route.fulfill({ status: 201, body: '' })
      }
      return json(route, one ? docs[0] ?? null : docs)
    }
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() === 'POST' && path.startsWith('/storage/v1/object/vault/')) {
      uploads.push(path)
      if (opts.holdUpload) await held
      const key = path.replace('/storage/v1/object/', '')
      return json(route, { Key: key, Id: key, path: key.replace(/^vault\//, '') })
    }
    return json(route, [])
  })
  await page.routeWebSocket(/realtime/, () => {})
  // Turn on file-chooser interception now. Enter clicks on keydown, so a
  // waitForEvent started in the same tick can miss the event while Playwright
  // is still switching interception on (Space clicks on keyup and never did).
  page.on('filechooser', () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/materials')
  await expect(page.getByRole('heading', { name: /Document vault/ })).toBeVisible()
  return { docs, uploads, docInserts, release }
}

const uploadBtn = (page: Page) => page.getByRole('button', { name: 'Upload file', exact: true })
const addLink = (page: Page) => page.getByRole('button', { name: 'Add link', exact: true })
const addRecommender = (page: Page) => page.getByRole('button', { name: 'Add recommender', exact: true })

/** Focuses the control just before "Upload file" in the tab order. Since #144
    the vault follows Recommenders, so with no recommenders tracked that is
    "Add recommender" (it used to be the last brag sheet "Start"). */
async function focusBeforeUpload(page: Page) {
  const prev = addRecommender(page)
  await prev.evaluate((el) => el.scrollIntoView({ behavior: 'instant', block: 'center' }))
  await prev.focus()
  await expect(prev).toBeFocused()
}

const PDF = { name: FILE_NAME, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%quadtest\n') }

for (const width of [375, 1360]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('Tab from "Add recommender" reaches "Upload file", then "Add link"', async ({ page }) => {
      await openMaterials(page, 'owner')
      await focusBeforeUpload(page)
      await page.keyboard.press('Tab')
      await expect(uploadBtn(page)).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(addLink(page)).toBeFocused()
    })

    test('the focused "Upload file" shows the global focus ring', async ({ page }) => {
      await openMaterials(page, 'owner')
      await focusBeforeUpload(page)
      await page.keyboard.press('Tab')
      await expect(uploadBtn(page)).toBeFocused()
      const ring = await uploadBtn(page).evaluate((el) => {
        const s = getComputedStyle(el)
        return { visible: el.matches(':focus-visible'), style: s.outlineStyle, width: parseFloat(s.outlineWidth) }
      })
      expect(ring.visible).toBe(true)
      expect(ring.style).not.toBe('none')
      expect(ring.width).toBeGreaterThan(0)
      // Same ring as Add link, a .btn that was always reachable.
      await page.keyboard.press('Tab')
      const other = await addLink(page).evaluate((el) => {
        const s = getComputedStyle(el)
        return { style: s.outlineStyle, width: parseFloat(s.outlineWidth), color: s.outlineColor }
      })
      await page.keyboard.press('Shift+Tab')
      await expect(uploadBtn(page)).toBeFocused()
      const again = await uploadBtn(page).evaluate((el) => {
        const s = getComputedStyle(el)
        return { style: s.outlineStyle, width: parseFloat(s.outlineWidth), color: s.outlineColor }
      })
      expect(again).toEqual(other)
    })
  })
}

test.describe('at 375px', () => {
  test.use({ viewport: { width: 375, height: 800 } })

  for (const key of ['Enter', ' '] as const) {
    test(`${key === ' ' ? 'Space' : 'Enter'} opens the file chooser, and the pick uploads like a mouse pick`, async ({ page }) => {
      const { uploads, docInserts } = await openMaterials(page, 'owner')
      await focusBeforeUpload(page)
      await page.keyboard.press('Tab')
      await expect(uploadBtn(page)).toBeFocused()

      const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.keyboard.press(key)])
      // The accept list is the vault's, unchanged.
      expect(await chooser.element().getAttribute('accept')).toContain('.pdf')
      expect(chooser.isMultiple()).toBe(false)
      await chooser.setFiles(PDF)

      await expect.poll(() => docInserts.length).toBe(1)
      expect(uploads).toHaveLength(1)
      expect(uploads[0]).toContain(FILE_NAME)
      expect(docInserts[0].name).toBe(FILE_NAME)
      expect(docInserts[0].workspace_id).toBe(WS_ID)
      await expect(page.locator('.toast-region')).not.toBeEmpty()
      // Focus wasn't dropped to the page.
      await expect(uploadBtn(page)).toBeFocused()

      await page.reload()
      await expect(page.getByRole('cell', { name: FILE_NAME, exact: true })).toBeVisible()
    })
  }

  test('while an upload runs, a second press opens no chooser and starts no second upload', async ({ page }) => {
    const { uploads, docInserts, release } = await openMaterials(page, 'owner', { holdUpload: true })
    await focusBeforeUpload(page)
    await page.keyboard.press('Tab')
    const btn = uploadBtn(page)
    await expect(btn).toBeFocused()

    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.keyboard.press('Enter')])
    await chooser.setFiles(PDF)
    await expect.poll(() => uploads.length).toBe(1)

    // Busy: the same control, still focused, marked disabled for assistive tech.
    const busy = addLink(page).locator('xpath=preceding-sibling::button[1]')
    await expect(btn).toHaveCount(0) // its name changed while busy
    await expect(busy).toHaveAttribute('aria-disabled', 'true')
    await expect(busy).toBeFocused()

    let opened = false
    page.on('filechooser', () => (opened = true))
    await page.keyboard.press('Enter')
    await page.keyboard.press(' ')
    await busy.click({ force: true })
    await page.waitForTimeout(500)
    expect(opened).toBe(false)
    expect(uploads).toHaveLength(1)

    release()
    await expect.poll(() => docInserts.length).toBe(1)
    await expect(uploadBtn(page)).not.toHaveAttribute('aria-disabled', 'true')
    expect(uploads).toHaveLength(1)
  })

  test('a member with docs edit rights (not the owner) also reaches it by Tab', async ({ page }) => {
    await openMaterials(page, 'advisor-edit')
    await uploadBtn(page).evaluate((el) => el.scrollIntoView({ behavior: 'instant', block: 'center' }))
    await addLink(page).focus()
    await page.keyboard.press('Shift+Tab')
    await expect(uploadBtn(page)).toBeFocused()
  })

  test('a member with view-only docs rights sees no upload control and no file input', async ({ page }) => {
    await openMaterials(page, 'advisor-view')
    await expect(uploadBtn(page)).toHaveCount(0)
    await expect(addLink(page)).toHaveCount(0)
    await expect(page.locator('input[type="file"]')).toHaveCount(0)
  })

  test('invariant: every file input on Materials is reached through a focusable, named control', async ({ page }) => {
    await openMaterials(page, 'owner')
    const inputs = page.locator('input[type="file"]')
    await expect(inputs).toHaveCount(1)
    // Either the input itself is in the tab order, or it is hidden and the
    // "Upload file" button (which is) opens it.
    const reachable = await inputs.first().evaluate((el) => {
      const s = getComputedStyle(el)
      return !(el as HTMLInputElement).hidden && s.display !== 'none' && (el as HTMLInputElement).tabIndex >= 0
    })
    if (!reachable) {
      await expect(uploadBtn(page)).toHaveCount(1)
      expect(await uploadBtn(page).evaluate((el) => el.tagName)).toBe('BUTTON')
      expect(await uploadBtn(page).evaluate((el) => (el as HTMLButtonElement).tabIndex)).toBe(0)
    }
  })
})

/* ---------- Section order (#144) ----------
   Materials reads Recommenders, then Document vault, then Brag sheets, in the
   DOM, so the visual order and the tab order agree at every width. */

const heading = (page: Page, name: RegExp) => page.getByRole('heading', { level: 2, name })
const VAULT_H = /Document vault/
const BRAG_H = /Brag sheets/
const RECS_H = /Recommenders/

/** True when `a` comes before `b` in document order. */
async function precedes(page: Page, a: ReturnType<Page['locator']>, b: ReturnType<Page['locator']>) {
  const ha = await a.elementHandle()
  const hb = await b.elementHandle()
  return page.evaluate(([x, y]) => !!(x!.compareDocumentPosition(y!) & Node.DOCUMENT_POSITION_FOLLOWING), [ha, hb] as const)
}

/** Focuses the first control after the Recommenders heading, then Tabs until
    focus lands on "Upload file" or a brag "Start"; returns which came first. */
async function firstReachedByTab(page: Page): Promise<'upload' | 'start' | 'neither'> {
  await heading(page, RECS_H).evaluate((el) => el.scrollIntoView({ behavior: 'instant', block: 'start' }))
  // Put the sequential-focus starting point on the Recommenders heading.
  await heading(page, RECS_H).evaluate((el) => {
    el.setAttribute('tabindex', '-1')
    ;(el as HTMLElement).focus()
  })
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab')
    const which = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      const name = (el?.textContent ?? '').trim()
      if (el?.tagName === 'BUTTON' && name === 'Upload file') return 'upload'
      if (el?.tagName === 'BUTTON' && name === 'Start') return 'start'
      return null
    })
    if (which) return which
  }
  return 'neither'
}

for (const width of [375, 1280]) {
  test.describe(`section order at ${width}px (#144)`, () => {
    test.use({ viewport: { width, height: 800 } })

    for (const seedDocs of [0, 5]) {
      test(`student, ${seedDocs} vault files: Recommenders, then Document vault, then Brag sheets`, async ({ page }) => {
        await openMaterials(page, 'owner', { seedDocs })
        await expect(heading(page, BRAG_H)).toBeVisible()
        expect(await precedes(page, heading(page, RECS_H), heading(page, VAULT_H))).toBe(true)
        expect(await precedes(page, heading(page, VAULT_H), heading(page, BRAG_H))).toBe(true)
        // The whole vault (its last row included) sits above the Brag sheets heading.
        if (seedDocs) {
          const lastRow = page.getByRole('cell', { name: `Quadtest_Seed_${seedDocs - 1}.pdf`, exact: true })
          expect(await precedes(page, lastRow, heading(page, BRAG_H))).toBe(true)
        }
        // On screen too: the vault heading is drawn above the Brag sheets heading.
        const v = await heading(page, VAULT_H).boundingBox()
        const b = await heading(page, BRAG_H).boundingBox()
        expect(v!.y).toBeLessThan(b!.y)
      })

      test(`student, ${seedDocs} vault files: Tab from Recommenders reaches "Upload file" before any brag "Start"`, async ({ page }) => {
        await openMaterials(page, 'owner', { seedDocs })
        // Start buttons are named after their card since #147.
        await expect(
          page.getByRole('button', { name: BRAG_CONTROL_NAMES.start(BUILTIN_BRAG_TEMPLATES[0].name), exact: true }),
        ).toBeVisible()
        expect(await firstReachedByTab(page)).toBe('upload')
      })
    }

    for (const who of ['advisor-edit', 'advisor-view'] as const) {
      test(`${who} with docs access gets the same order`, async ({ page }) => {
        await openMaterials(page, who, { seedDocs: 2 })
        await expect(heading(page, BRAG_H)).toBeVisible()
        expect(await precedes(page, heading(page, RECS_H), heading(page, VAULT_H))).toBe(true)
        expect(await precedes(page, heading(page, VAULT_H), heading(page, BRAG_H))).toBe(true)
      })
    }
  })
}

