/**
 * Screenshots for the design comparison in work item #194. Nothing in the app
 * loads this file or anything beside it. Every Supabase call is answered from
 * the fixtures below, so no account, database or real person is involved.
 *
 * Run from the repo root. `live` needs the app on port 5199 in the same shell:
 *   npx vite --port 5199 --strictPort &
 * It also needs VITE_SUPABASE_URL set for the app, though nothing is sent there.
 * Don't rerun `live` to redo A or B: it rewrites the snapshots and base.css from
 * whatever is checked out, and the kept pictures of today's screens would no
 * longer match them.
 *
 *   node docs/quad/revamp/capture.mjs live <outDir>
 *       Photograph the running app into <outDir>, and write the frozen page
 *       snapshots and base.css beside this script.
 *   node docs/quad/revamp/capture.mjs versions
 *       Write the A and B pages: each snapshot plus a.css, or a.css and b.css.
 *   node docs/quad/revamp/capture.mjs shot <outDir> [a|b]
 *       Photograph the snapshots, or the A or B pages.
 *   node docs/quad/revamp/capture.mjs compare <dir1> <dir2>
 *       Count differing pixels between same-named images.
 *   node docs/quad/revamp/capture.mjs measure <out.json> [a|b]
 *       Font size, contrast and control height of everything visible.
 *   node docs/quad/revamp/capture.mjs pairs <dir1> <dir2> <outDir> <key.json>
 *       Copy two sets under neutral names, in a random order per pair. The key
 *       goes to <key.json>, which must stay off the branch until the verdict.
 */
import { chromium } from '@playwright/test'
import { loadEnv } from 'vite'
import { randomInt } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
const APP = 'http://localhost:5199'

const SCREENS = { signup: '/signup', today: '/app' }
const WIDTHS = {
  375: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  1360: { viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 },
}
const SHOTS = Object.keys(SCREENS).flatMap((screen) => Object.keys(WIDTHS).map((width) => ({ screen, width })))
const nameOf = ({ screen, width }) => `${screen}-${width}`

/* ---------------- the invented student ---------------- */

const NOW = new Date('2026-12-27T15:00:00-05:00')
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3_600_000).toISOString()
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const STAMP = '2026-09-01T14:00:00.000Z'
const WS = uid(100)

const people = [
  { id: uid(1), name: 'Nora Whitfield', email: 'nora@example.test', role_hint: 'student' },
  { id: uid(2), name: 'Daniel Reyes', email: 'daniel@example.test', role_hint: 'counselor' },
  { id: uid(3), name: 'Ellen Whitfield', email: 'ellen@example.test', role_hint: 'parent' },
].map((p) => ({ ...p, onboarded: true, created_at: STAMP }))
const [nora, daniel] = people

const user = {
  id: nora.id, aud: 'authenticated', role: 'authenticated', email: nora.email,
  app_metadata: { provider: 'email' }, user_metadata: {}, created_at: STAMP,
}
const session = {
  access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
  expires_in: 86_400, expires_at: Math.floor(NOW.getTime() / 1000) + 86_400, user,
}
const workspace = { id: WS, name: 'Nora’s applications', owner_id: nora.id, grad_year: 2027, home_state: null, created_at: STAMP }
const members = people.map((p, i) => ({
  workspace_id: WS, user_id: p.id, role: ['owner', 'advisor', 'parent'][i], perms: {}, title: null, created_at: STAMP, profile: p,
}))

const schools = [
  ['Tufts University', 'Medford', 'MA', 'reach', '2027-01-01'],
  ['Boston College', 'Chestnut Hill', 'MA', 'reach', '2027-01-01'],
  ['Skidmore College', 'Saratoga Springs', 'NY', 'target', '2027-01-15'],
  ['Connecticut College', 'New London', 'CT', 'target', '2027-01-01'],
  ['University of Vermont', 'Burlington', 'VT', 'safety', '2027-01-15'],
].map(([name, city, state, category, round_date], i) => ({
  id: uid(200 + i), workspace_id: WS, catalog_id: null, name, city, state, category, position: i, round: 'rd', round_date,
  app_status: 'applying', app_platform: null, notes: '', acceptance_rate: null, acceptance_rate_ed: null,
  acceptance_rate_rd: null, sat_low: null, sat_high: null, act_low: null, act_high: null, undergrad_population: null,
  cost: null, app_fee: null, fee_waived: false, net_price: null, added_by: nora.id, created_at: STAMP, updated_at: STAMP,
}))

const essay = (n, over) => ({
  id: uid(300 + n), workspace_id: WS, title: '', prompt: '', word_limit: null, kind: 'supplement', list_school_id: null,
  status: 'drafting', content: '', last_edited_by: null, last_edited_at: null, active_draft_id: uid(400 + n), on_deck_at: null,
  due_date: null, activity_entry_id: null, activity_section: null, uc_piq_number: null, created_at: STAMP, updated_at: STAMP, ...over,
})
const essays = [
  essay(0, { title: 'The clock shop', kind: 'personal', word_limit: 650, content: Array(400).fill('word').join(' ') }),
  essay(1, { title: 'Why Tufts?', word_limit: 150, list_school_id: schools[0].id, status: 'not_started' }),
  essay(2, { title: 'A community you belong to', word_limit: 250, list_school_id: schools[1].id, status: 'not_started' }),
]
const drafts = essays.map((e) => ({ id: e.active_draft_id, essay_id: e.id, draft_number: 1, frozen: false }))

const comments = [
  [3, 'The repair scene is the strongest part. Could it come first, before the history of the shop?'],
  [25, 'I lost track of who is speaking in the second paragraph. One name would fix it.'],
].map(([hours, body], i) => ({
  id: uid(500 + i), workspace_id: WS, entity_type: 'essay', entity_id: essays[0].id, parent_id: null, author_id: daniel.id,
  body, kind: 'comment', anchor: null, suggestion: null, status: 'open', visibility: 'shared', tag: null,
  draft_id: essays[0].active_draft_id, created_at: hoursAgo(hours), updated_at: hoursAgo(hours),
}))

const tasks = [{
  id: uid(600), workspace_id: WS, title: 'Ask Mr. Lin for the mid-year report', notes: '', assigned_to: nora.id,
  due_date: '2026-12-29', status: 'todo', list_school_id: null, position: 0, created_by: nora.id, created_at: STAMP, updated_at: STAMP,
}]
const requirements = ['Transcript', 'Counselor letter', 'Teacher letter', 'Mid-year report', 'Application fee', 'Interview'].map((title, i) => ({
  id: uid(700 + i), workspace_id: WS, list_school_id: schools[i % 5].id, title, type: 'other', status: i < 2 ? 'done' : 'todo',
  due_date: null, assigned_to: null, essay_id: null, position: i, created_at: STAMP, updated_at: STAMP,
}))

const TABLES = { list_schools: schools, essays, essay_drafts: drafts, comments, tasks, requirements }

/** Rows for one GET, applying the two filters that change what Today shows. */
function rowsFor(table, params) {
  if (table === 'profiles') {
    const id = params.get('id')?.replace(/^eq\./, '')
    return people.filter((p) => !id || p.id === id)
  }
  if (table === 'workspace_members') return params.has('user_id') ? [{ ...members[0], workspace }] : members
  const rows = TABLES[table] ?? []
  return params.get('due_date') === 'not.is.null' ? rows.filter((r) => r.due_date) : rows
}

async function stubBackend(context, signedIn) {
  const url = loadEnv('development', ROOT, 'VITE_').VITE_SUPABASE_URL
  const storageKey = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`
  if (signedIn) {
    await context.addInitScript(([key, value, ws]) => {
      localStorage.setItem(key, value)
      localStorage.setItem('quad:ws', ws)
    }, [storageKey, JSON.stringify(session), WS])
  }
  const json = (route, status, body, headers = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await context.routeWebSocket(/realtime/, () => {})
  await context.route((u) => u.href.startsWith(url), (route) => {
    const req = route.request()
    const { pathname: path, searchParams } = new URL(req.url())
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path === '/rest/v1/rpc/chat_unread_total') return json(route, 200, 0)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (!path.startsWith('/rest/v1/')) return json(route, 404, {})
    if (!['GET', 'HEAD'].includes(req.method())) return json(route, 200, [])
    const rows = rowsFor(path.slice('/rest/v1/'.length), searchParams)
    if ((req.headers().accept ?? '').includes('vnd.pgrst.object')) {
      return rows.length
        ? json(route, 200, rows[0])
        : json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
    }
    return json(route, 200, rows, { 'content-range': rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0' })
  })
}

/* ---------------- photographing ---------------- */

/** A browser of its own for each picture, so no picture depends on another. */
async function newContext(width) {
  const browser = await chromium.launch()
  const context = await browser.newContext({ ...WIDTHS[width], locale: 'en-US', timezoneId: 'America/New_York', reducedMotion: 'reduce' })
  context.on('close', () => browser.close())
  return context
}

async function settle(page, width) {
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
  if (coarse !== (width === '375')) throw new Error(`pointer: coarse is ${coarse} at ${width}px`)
  await page.evaluate(async () => {
    document.activeElement?.blur?.()
    await document.fonts.ready
  })
  await page.waitForTimeout(300)
}

/** The whole page in one picture. Playwright's `fullPage` turns touch emulation
    off as it shoots, which changes the phone styles, so the window is made as
    tall as the page instead. Then shoot until two pictures in a row are
    identical, as Playwright's own screenshot assertion does. */
async function shoot(page, dir, shot) {
  const { width, height } = WIDTHS[shot.width].viewport
  const pageHeight = () => page.evaluate(() => document.documentElement.scrollHeight)
  const full = Math.max(height, await pageHeight())
  await page.setViewportSize({ width, height: full })
  await settle(page, shot.width)
  let last = await page.screenshot()
  for (let i = 0; i < 8; i++) {
    const next = await page.screenshot()
    if (next.equals(last)) {
      await settle(page, shot.width) // still a phone, or still not one
      if ((await pageHeight()) !== full) throw new Error(`${nameOf(shot)} changed height while it was photographed`)
      return writeFileSync(join(dir, `${nameOf(shot)}.png`), next)
    }
    last = next
  }
  throw new Error(`${nameOf(shot)} never settled`)
}

/** The page as plain HTML: no scripts, and the app's CSS replaced by base.css. */
async function freeze(page) {
  const html = await page.evaluate(() => {
    const doc = document.documentElement.cloneNode(true)
    doc.querySelectorAll('script, style, link, meta[name="theme-color"]').forEach((n) => n.remove())
    // React renders "QUAD v" and "0.1.0" as separate text nodes, and the browser
    // shapes glyphs per node. An empty comment stops the parser merging them.
    const texts = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT)
    const split = []
    while (texts.nextNode()) if (texts.currentNode.nextSibling?.nodeType === 3) split.push(texts.currentNode)
    split.forEach((n) => n.after(document.createComment('')))
    const styles = [
      '../../../node_modules/@fontsource-variable/newsreader/opsz.css',
      '../../../node_modules/@fontsource-variable/newsreader/opsz-italic.css',
      '../../../node_modules/@fontsource-variable/hanken-grotesk/index.css',
      '../../../node_modules/@fontsource-variable/jetbrains-mono/index.css',
      'base.css',
    ]
    doc.querySelector('head').insertAdjacentHTML('beforeend', styles.map((s) => `<link rel="stylesheet" href="${s}">`).join('\n'))
    return doc.outerHTML
  })
  return `<!doctype html>\n<!-- Frozen copy for work item #194. Nothing loads it. Invented student. -->\n${html}\n`
}

const VERSIONS = { a: ['a.css'], b: ['a.css', 'b.css'] }

/** The snapshot for one picture, or its A or B page. */
const pageFile = ({ screen, width }, version) => {
  const base = existsSync(join(HERE, `${screen}-${width}.html`)) ? `${screen}-${width}` : screen
  return join(HERE, version ? `${base}-${version}.html` : `${base}.html`)
}

/** A and B differ from the snapshot only in the stylesheets they load. */
function versions() {
  const last = '<link rel="stylesheet" href="base.css">'
  for (const [version, sheets] of Object.entries(VERSIONS)) {
    for (const shot of SHOTS) {
      const html = readFileSync(pageFile(shot), 'utf8')
      if (!html.includes(last)) throw new Error(`${pageFile(shot)} doesn't load base.css`)
      const links = sheets.map((s) => `\n<link rel="stylesheet" href="${s}">`).join('')
      writeFileSync(pageFile(shot, version), html.replace(last, last + links))
    }
  }
}

async function live(outDir) {
  const frozen = {}
  let sheets
  await Promise.all(SHOTS.map(async (shot) => {
    const context = await newContext(shot.width)
    await stubBackend(context, shot.screen === 'today')
    const page = await context.newPage()
    await page.clock.setFixedTime(NOW)
    await page.goto(APP + SCREENS[shot.screen])
    if (shot.screen === 'today') {
      const expected = { '.brief-item': 3, '.brief-item.is-done': 1, '.btn-accent': 1, '.brief-letter': 2, '.brief-block .row': 2, '.brief-block .tag': 1, '.brief-index-grid a': 9 }
      await page.locator('.brief-index-grid a').first().waitFor()
      await page.waitForLoadState('networkidle')
      for (const [selector, want] of Object.entries(expected)) {
        const got = await page.locator(selector).count()
        if (got !== want) throw new Error(`Today shows ${got} of ${selector}, expected ${want}: fix the fixtures`)
      }
    } else {
      await page.getByRole('button', { name: 'Create account' }).waitFor()
      await page.waitForLoadState('networkidle')
    }
    await settle(page, shot.width)
    frozen[nameOf(shot)] = await freeze(page)
    await shoot(page, outDir, shot)
    // The app's own sheets, in the order the browser applied them.
    sheets = await page.evaluate(() =>
      [...document.querySelectorAll('style[data-vite-dev-id]')].map((s) => s.dataset.viteDevId).filter((id) => id.includes('/src/')))
    await context.close()
  }))
  for (const screen of Object.keys(SCREENS)) {
    const [phone, laptop] = Object.keys(WIDTHS).map((width) => frozen[`${screen}-${width}`])
    if (phone === laptop) writeFileSync(join(HERE, `${screen}.html`), phone)
    else for (const width of Object.keys(WIDTHS)) writeFileSync(join(HERE, `${screen}-${width}.html`), frozen[`${screen}-${width}`])
  }
  const banner = '/* FROZEN COPY of the app stylesheets, for work item #194. Nothing loads it.\n   Do not edit it and do not copy from it: the real files are in src/styles/. */\n'
  writeFileSync(join(HERE, 'base.css'), banner + sheets.map((f) => `\n/* ==== ${f.slice(ROOT.length + 1)} ==== */\n${readFileSync(f, 'utf8')}`).join(''))
  console.log('stylesheets:', sheets.map((f) => f.slice(ROOT.length + 1)).join(', '))
}

async function eachPage(version, visit) {
  if (version && !VERSIONS[version]) throw new Error(`No version ${version}`)
  await Promise.all(SHOTS.map(async (shot) => {
    const context = await newContext(shot.width)
    const page = await context.newPage()
    await page.goto(pathToFileURL(pageFile(shot, version)).href)
    await settle(page, shot.width)
    await visit(page, shot)
    await context.close()
  }))
}

/* ---------------- measuring ---------------- */

/* The contrast walker of tests/text-muted-contrast-browser.spec.ts, reporting
   every visible text element instead of only the failures. Background images
   and gradients are not composited. */
function walk() {
  const parse = (c) => {
    const s = c.match(/color\(srgb ([^)]+)\)/)
    if (s) {
      const p = s[1].split(/[ /]+/).filter(Boolean).map(Number)
      return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1]
    }
    const m = c.match(/rgba?\(([^)]+)\)/)
    if (!m) return [0, 0, 0, 0]
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number)
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]
  }
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1)
  const lum = (rgb) => {
    const [r, g, b] = rgb.slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const behind = (el) => {
    const stack = []
    for (let e = el; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor)
      if (c[3] > 0) stack.push(c)
      if (c[3] >= 1) break
    }
    return stack.reverse().reduce((under, c) => over(c, under), [255, 255, 255, 1])
  }
  const ratio = (color, bg) => {
    const [a, b] = [lum(over(parse(color), bg)), lum(bg)]
    return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100
  }
  const label = (el) => `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`
  const text = []
  const controls = []
  ;[...document.body.querySelectorAll('*')].forEach((el, index) => {
    const cs = getComputedStyle(el)
    const box = el.getBoundingClientRect()
    if (!box.width || !box.height || cs.visibility !== 'visible' || Number(cs.opacity) === 0) return
    // Clipped to a pixel: for screen readers only.
    if (box.width <= 1 || box.height <= 1) return
    if (el.matches('a, button, input')) controls.push({ index, el: label(el), text: (el.textContent || el.type || '').trim().slice(0, 40), height: Math.round(box.height * 10) / 10 })
    const add = (value, style) => text.push({ index, el: label(el), text: value.trim().slice(0, 40), px: Math.round(parseFloat(style.fontSize) * 100) / 100, ratio: ratio(style.color, behind(el)) })
    if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) add(el.textContent, cs)
    if (el.placeholder) add(`placeholder: ${el.placeholder}`, getComputedStyle(el, '::placeholder'))
  })
  return { text, controls, scrollsSideways: document.documentElement.scrollWidth > document.documentElement.clientWidth }
}

/* ---------------- comparing and naming ---------------- */

async function compare(browser, dir1, dir2) {
  const page = await browser.newPage()
  for (const shot of SHOTS) {
    const file = `${nameOf(shot)}.png`
    const images = [dir1, dir2].map((d) => `data:image/png;base64,${readFileSync(join(d, file)).toString('base64')}`)
    const result = await page.evaluate(async (sources) => {
      const [a, b] = await Promise.all(sources.map(async (src) => {
        const bitmap = await createImageBitmap(await (await fetch(src)).blob())
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
        ctx.drawImage(bitmap, 0, 0)
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height)
      }))
      const sizes = `${a.width}x${a.height} and ${b.width}x${b.height}`
      if (a.width !== b.width || a.height !== b.height) return `different sizes, ${sizes}`
      let differing = 0
      for (let i = 0; i < a.data.length; i += 4) {
        if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) differing++
      }
      return `${differing} differing pixels, ${sizes}`
    }, images)
    console.log(`${file}: ${result}`)
  }
}

function pairs(dir1, dir2, outDir, keyFile) {
  let flips
  do flips = SHOTS.map(() => randomInt(2))
  while (flips.every((f) => f === flips[0]))
  const key = {}
  SHOTS.forEach((shot, i) => {
    const [x, y] = flips[i] ? [dir2, dir1] : [dir1, dir2]
    copyFileSync(join(x, `${nameOf(shot)}.png`), join(outDir, `${nameOf(shot)}-x.png`))
    copyFileSync(join(y, `${nameOf(shot)}.png`), join(outDir, `${nameOf(shot)}-y.png`))
    key[nameOf(shot)] = { x, y }
  })
  writeFileSync(keyFile, JSON.stringify(key, null, 2))
}

/* ---------------- commands ---------------- */

const [command, ...args] = process.argv.slice(2)
if (command === 'pairs') {
  mkdirSync(args[2], { recursive: true })
  pairs(...args)
} else if (command === 'versions') {
  versions()
} else if (command === 'live') {
  mkdirSync(args[0], { recursive: true })
  await live(args[0])
} else if (command === 'shot') {
  mkdirSync(args[0], { recursive: true })
  await eachPage(args[1], (page, shot) => shoot(page, args[0], shot))
} else if (command === 'compare') {
  const browser = await chromium.launch()
  await compare(browser, args[0], args[1])
  await browser.close()
} else if (command === 'measure') {
  const out = {}
  await eachPage(args[1], async (page, shot) => { out[nameOf(shot)] = await page.evaluate(walk) })
  // Pages finish in any order; keep the file's order fixed.
  writeFileSync(args[0], JSON.stringify(Object.fromEntries(SHOTS.map((s) => [nameOf(s), out[nameOf(s)]])), null, 1))
} else {
  throw new Error('Commands: live, versions, shot, compare, measure, pairs')
}
