/**
 * Scroll shadows on `card table-scroll` wrappers inside a `.psheet` (work item #83).
 *
 * `.table-scroll` (ui.css) draws its edge shadows with background layers. The
 * de-carding rule `.psheet > .card { background: none }` (app.css) is more
 * specific, so any table card sitting directly in a sheet lost every layer and
 * an overflowing table gave no sign that it scrolled. #72 put the layers back
 * for the Aid table only; the Materials vault (MaterialsPage.tsx) still had none.
 *
 * Backend: stubbed (pattern: aid-costs-phone.spec.ts). No database.
 */
import { test, expect, type Page, type Route, type Locator } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'psheet-shadow@quadtest.dev'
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
  user_metadata: { name: 'Shadow Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Shadow Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Shadow Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'NY', created_at: NOW },
}

const SCHOOLS = [
  {
    id: '00000000-0000-4000-8000-0000000000b1',
    workspace_id: WS_ID,
    catalog_id: null,
    name: 'Quadtest Hill College',
    category: null,
    position: 1,
    hidden_at: null,
    notes: null,
    created_at: NOW,
    state: 'MA',
    cost: 82730,
    cost_in_state: null,
    residency: null,
    cost_basis: null,
    app_fee: null,
    fee_waived: false,
    net_price: null,
  },
]
const DOCS = [
  { id: '00000000-0000-4000-8000-0000000000d1', workspace_id: WS_ID, name: 'Transcript', kind: 'transcript', storage_path: null, url: 'https://example.com/t', notes: '', uploaded_by: USER_ID, created_at: NOW },
  { id: '00000000-0000-4000-8000-0000000000d2', workspace_id: WS_ID, name: 'Résumé', kind: 'resume', storage_path: null, url: 'https://example.com/r', notes: '', uploaded_by: USER_ID, created_at: NOW },
]
const RECS = [
  { id: '00000000-0000-4000-8000-0000000000e1', workspace_id: WS_ID, name: 'Ms. Quadtest', email: null, role: 'Teacher', status: 'asked', notes: '', school_ids: [], created_at: NOW },
]

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function signIn(page: Page) {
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
    const rows = (all: unknown[]) =>
      req.method() === 'HEAD'
        ? route.fulfill({ status: 200, headers: { 'content-range': `*/${all.length}` }, body: '' })
        : json(route, one ? all[0] : all)
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/list_schools')) return rows(SCHOOLS)
    if (path.endsWith('/documents')) return rows(DOCS)
    if (path.endsWith('/recommenders')) return rows(RECS)
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

async function openMaterials(page: Page) {
  await signIn(page)
  await page.goto('/app/materials')
  await expect(vaultTable(page).getByText(DOCS[0].name)).toBeVisible()
}

async function openAid(page: Page) {
  await signIn(page)
  await page.goto('/app/aid')
  // By class: below 768px the Aid table hides its header row (#178).
  await expect(page.locator('table.aid-costs')).toBeVisible()
}

/** The vault table: the one whose header row names the Document column. */
const vaultTable = (page: Page) => page.locator('table').filter({ has: page.getByRole('columnheader', { name: 'Document' }) })
const vaultWrap = (page: Page) => page.locator('.table-scroll').filter({ has: vaultTable(page) })

/** Every element with both `card` and `table-scroll` anywhere inside a sheet. */
const sheetTableCards = (page: Page) => page.locator('.psheet .card.table-scroll')

/**
 * Mean brightness of 1px columns of the wrapper's own background (left edge,
 * middle, right edge), with the table hidden so only the background, and so
 * the scroll shadows, is painted. Same probe as aid-costs-phone.spec.ts.
 */
async function edgeBrightness(wrap: Locator): Promise<{ left: number; mid: number; right: number }> {
  const box = await wrap.elementHandle()
  await box!.evaluate((el) => (el.querySelector('table')!.style.visibility = 'hidden'))
  const png = await box!.screenshot()
  await box!.evaluate((el) => (el.querySelector('table')!.style.visibility = ''))
  return wrap.page().evaluate(async (b64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const col = (x: number) => {
      const d = ctx.getImageData(x, Math.floor(img.height * 0.25), 1, Math.floor(img.height * 0.5)).data
      let sum = 0
      for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3
      return sum / (d.length / 4)
    }
    return { left: col(3), mid: col(Math.floor(img.width / 2)), right: col(img.width - 4) }
  }, png.toString('base64'))
}

/** Background facts of each element, with the colour the page body paints. */
const backgrounds = (els: Locator) =>
  els.evaluateAll((nodes) =>
    nodes.map((el) => {
      const cs = getComputedStyle(el)
      return {
        cls: el.className,
        image: cs.backgroundImage,
        color: cs.backgroundColor,
        borderLeft: cs.borderLeftWidth,
        borderRight: cs.borderRightWidth,
        paper: getComputedStyle(document.body).backgroundColor,
      }
    }),
  )

test.describe('at 375px', () => {
  test.use({ viewport: { width: 375, height: 800 } })

  test('the Materials vault wrapper keeps the .table-scroll shadow layers, covered in the paper colour', async ({ page }) => {
    await openMaterials(page)
    const [bg] = await backgrounds(vaultWrap(page))
    expect(bg.image).not.toBe('none')
    // Two cover gradients plus two shadow gradients, as in ui.css .table-scroll.
    expect(bg.image.match(/linear-gradient\(/g)?.length).toBe(2)
    expect(bg.image.match(/radial-gradient\(/g)?.length).toBe(2)
    // The covers are the colour the sheet paints behind the table.
    expect(bg.image.split(bg.paper).length - 1).toBe(2)
  })

  test('an overflowing vault table shows a right shadow at the start and a left shadow at the end, and no patch when it fits', async ({ page }) => {
    await openMaterials(page)
    const wrap = vaultWrap(page)

    // The two real columns may fit a phone; force the table wider than its wrapper.
    await wrap.evaluate((el) => (el.querySelector('table')!.style.minWidth = '720px'))
    const m = await wrap.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }))
    expect(m.sw).toBeGreaterThan(m.cw)

    const start = await edgeBrightness(wrap)
    expect(start.mid - start.right).toBeGreaterThan(8)
    expect(Math.abs(start.mid - start.left)).toBeLessThan(2)

    await wrap.evaluate((el) => (el.scrollLeft = el.scrollWidth))
    const end = await edgeBrightness(wrap)
    expect(end.mid - end.left).toBeGreaterThan(8)
    expect(Math.abs(end.mid - end.right)).toBeLessThan(2)

    // Not scrollable: no shadow and no lighter or darker cover patch at either edge.
    await wrap.evaluate((el) => {
      el.scrollLeft = 0
      el.querySelector('table')!.style.minWidth = ''
      el.querySelector('table')!.style.width = '100%'
    })
    const fit = await wrap.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }))
    expect(fit.sw).toBeLessThanOrEqual(fit.cw)
    const flat = await edgeBrightness(wrap)
    expect(Math.abs(flat.mid - flat.left)).toBeLessThan(2)
    expect(Math.abs(flat.mid - flat.right)).toBeLessThan(2)
  })

  for (const [name, open] of [
    ['/app/materials', openMaterials],
    ['/app/aid', openAid],
  ] as const) {
    test(`no card table-scroll inside the sheet on ${name} computes background-image "none"`, async ({ page }) => {
      await open(page)
      const all = await backgrounds(sheetTableCards(page))
      expect(all.length).toBeGreaterThan(0)
      expect(all.filter((b) => b.image === 'none')).toEqual([])
    })
  }

  // The plan named the Materials recommenders card, but it sits inside a
  // .u-stack, so the de-carding selectors never match it: on Materials (and on
  // Aid) the table wrapper is the only de-carded card. So add one plain card
  // at each de-carded position in the real sheet and read what it computes.
  test('de-carded cards that are not table-scroll still have no fill and no border box', async ({ page }) => {
    await openMaterials(page)
    await page.locator('.psheet').evaluate((sheet) => {
      const card = (cls: string) => Object.assign(document.createElement('div'), { className: cls, textContent: 'probe' })
      sheet.append(card('card zz-probe'))
      sheet.append(card('card card-pad zz-probe'))
      sheet.append(Object.assign(document.createElement('section'), {}).appendChild(card('card zz-probe')).parentElement!)
      sheet.append(Object.assign(document.createElement('form'), {}).appendChild(card('card zz-probe')).parentElement!)
    })
    const all = await backgrounds(page.locator('.zz-probe'))
    expect(all).toHaveLength(4)
    for (const b of all) {
      expect(b.image, b.cls).toBe('none')
      expect(b.color, b.cls).toBe('rgba(0, 0, 0, 0)')
      expect(b.borderLeft, b.cls).toBe('0px')
      expect(b.borderRight, b.cls).toBe('0px')
    }
  })
})
