/**
 * Pictures of Quad's real screens, on made-up data, with one command. No account, database or running app needed.
 *
 *   node scripts/screens.mjs --list                                 the screens it knows
 *   node scripts/screens.mjs today schools                          how they look now, at 375 and 1360 px
 *   node scripts/screens.mjs today schools --css test-results/draft.css    side by side: now, and with your CSS
 *   node scripts/screens.mjs today schools --before origin/main     side by side: main, and this branch
 *
 *   --widths 320,375,1360   other widths. Under 600 px it is a touch screen.
 *   --state empty           no rows, or "error": every request for data fails
 *   --out <folder>          default test-results/screens
 *   all                     every screen, in place of names
 *
 * It builds the app itself, opens each screen in Chromium and answers every request from `screens-data.mjs`, so nothing
 * reaches the network. Pictures: <screen>-<width>.png, or <screen>-<width>-pair.png with before on the left.
 * It also prints what it measured, so read that first and open only the pictures you need. It exits 1 when a screen
 * did not open, went somewhere else or threw an error.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from '@playwright/test'
import { build } from 'vite'
import { answer, NOW, SCREENS, signedIn } from './screens-data.mjs'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const APP = 'https://quad.example.test'
const BACKEND = 'https://stub.example.test'
const STORAGE_KEY = 'sb-stub-auth-token'
const MAX_HEIGHT = 6000 // of one picture
const PAIR_HEIGHT = 1700 // taller side-by-sides are shrunk too far to read
const AT_ONCE = 4
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
}
const STILL = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    list: { type: 'boolean' }, css: { type: 'string' }, before: { type: 'string' }, widths: { type: 'string', default: '375,1360' },
    state: { type: 'string', default: 'filled' }, out: { type: 'string', default: 'test-results/screens' },
  },
})
const stop = (message) => { console.error(message); process.exit(2) }
if (opt.list || !positionals.length) {
  console.log(`Screens: ${Object.keys(SCREENS).join(', ')}\nExample: node scripts/screens.mjs today schools --css test-results/draft.css`)
  process.exit(opt.list ? 0 : 2)
}
const names = positionals.includes('all') ? Object.keys(SCREENS) : positionals
const unknown = names.filter((name) => !Object.hasOwn(SCREENS, name))
if (unknown.length) stop(`No screen called ${unknown.join(', ')}. The screens: ${Object.keys(SCREENS).join(', ')}`)
const widths = opt.widths.split(',').map(Number)
if (!widths.every((w) => Number.isInteger(w) && w >= 200 && w <= 3000)) stop('--widths takes numbers such as 320,375,1360')
if (!['filled', 'empty', 'error'].includes(opt.state)) stop('--state is filled, empty or error')
if (opt.css && !existsSync(opt.css)) stop(`No file at ${opt.css}`)
const out = resolve(opt.out)
mkdirSync(out, { recursive: true })

/* ---------- the app, built against the made-up backend ---------- */
async function buildApp(root, name) {
  const outDir = join(out, `.app-${name}`)
  await build({
    root, configFile: join(root, 'vite.config.ts'), envDir: false, logLevel: 'error',
    define: { 'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(BACKEND), 'import.meta.env.VITE_SUPABASE_ANON_KEY': '"made-up"' },
    build: { outDir, emptyOutDir: true },
  })
  return outDir
}

/** The source of another commit, next to this one, sharing its installed packages. */
function checkOut(ref) {
  const dir = join(out, '.before')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir)
  const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim()
  const commit = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`)
  git('archive', '-o', join(dir, 'app.tar'), commit, 'src', 'public', 'index.html', 'vite.config.ts', 'package.json', ':(glob)tsconfig*.json')
  execFileSync('tar', ['-xf', join(dir, 'app.tar'), '-C', dir])
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'))
  return dir
}

const now = { app: await buildApp(ROOT, 'now'), css: '' }
const draft = opt.css ? readFileSync(opt.css, 'utf8') : ''
/** One version to photograph, or two to compare: `before` and `after`. */
const versions = opt.before ? { before: { app: await buildApp(checkOut(opt.before), 'before'), css: '' }, after: { ...now, css: draft } }
  : opt.css ? { before: now, after: { ...now, css: draft } }
  : { now }

/* ---------- one screen ---------- */
/** Runs in the page: what a person would notice, as numbers. */
function measure() {
  const found = { height: document.documentElement.scrollHeight, sideways: Math.max(0, document.documentElement.scrollWidth - innerWidth), texts: [], small: {} }
  const seen = {}
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent.trim().replace(/\s+/g, ' ').slice(0, 48)
    const el = walker.currentNode.parentElement
    if (!text || /^(STYLE|SCRIPT|NOSCRIPT)$/.test(el.tagName) || !el.checkVisibility({ visibilityProperty: true })) continue
    const box = el.getBoundingClientRect()
    if (box.width <= 2 || box.height <= 2) continue // for screen readers only
    const range = document.createRange()
    range.selectNodeContents(walker.currentNode)
    const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
    const style = getComputedStyle(el)
    const cut = /hidden|clip/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1
    seen[text] = (seen[text] ?? 0) + 1
    found.texts.push({ key: `${text}#${seen[text]}`, text, lines, cut })
    const size = Math.round(parseFloat(style.fontSize) * 10) / 10
    if (size < 12) {
      const label = `${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : el.tagName.toLowerCase()} ${size}px`
      found.small[label] = (found.small[label] ?? 0) + 1
    }
  }
  return found
}

async function open(browser, name, width, version) {
  const screen = SCREENS[name]
  const phone = width < 600
  const context = await browser.newContext({
    viewport: { width, height: phone ? 812 : 900 }, hasTouch: phone, isMobile: phone, serviceWorkers: 'block',
    locale: 'en-US', timezoneId: 'America/New_York', reducedMotion: 'reduce',
  })
  const errors = []
  const page = await context.newPage()
  page.setDefaultTimeout(5_000)
  // With --state error the app is meant to be in trouble: what it threw is worth reading, not a failure of this tool.
  const thrown = []
  page.on('pageerror', (e) => thrown.push(`threw an error nobody caught: ${(e.message || String(e)).split('\n')[0]}`))
  await page.clock.setFixedTime(NOW)
  await context.route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === BACKEND) {
      const { status, body } = answer({ method: request.method(), url: url.href, accept: request.headers().accept }, screen.who, opt.state)
      return route.fulfill({
        status, contentType: 'application/json', body: JSON.stringify(body),
        headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*', 'content-range': `*/${body?.length ?? 0}` },
      })
    }
    if (url.origin !== APP) return route.abort()
    let file = join(version.app, decodeURIComponent(url.pathname))
    if (relative(version.app, file).startsWith('..') || !existsSync(file) || statSync(file).isDirectory()) file = join(version.app, 'index.html')
    return route.fulfill({ body: readFileSync(file), contentType: MIME[extname(file)] ?? 'application/octet-stream' })
  })
  // The live connection answers every message with "ok"; the essay editor waits for that before it opens.
  await context.routeWebSocket(/.*/, (socket) => socket.onMessage((data) => {
    if (typeof data !== 'string') return
    const message = JSON.parse(data)
    const isList = Array.isArray(message)
    const [join_ref, ref, topic, , payload] = isList ? message : [message.join_ref, message.ref, message.topic, null, message.payload]
    const reply = { status: 'ok', response: { postgres_changes: (payload?.config?.postgres_changes ?? []).map((c, i) => ({ ...c, id: i + 1 })) } }
    socket.send(JSON.stringify(isList ? [join_ref, ref, topic, 'phx_reply', reply] : { join_ref, ref, topic, event: 'phx_reply', payload: reply }))
  }))
  if (screen.who) {
    await context.addInitScript((items) => items.forEach(([key, value]) => localStorage.setItem(key, value)), signedIn(screen.who, STORAGE_KEY))
  }
  await page.goto(APP + screen.path, { waitUntil: 'networkidle', timeout: 20_000 })
  await page.addStyleTag({ content: STILL + version.css })
  // A click that finds nothing is a finding only on the filled screen: an empty one may not have the button.
  if (screen.then) await screen.then(page).catch((e) => { if (opt.state === 'filled') throw e })
  const settle = () => page.evaluate(async () => { await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))) })
  await settle()
  const landed = new URL(page.url()).pathname
  if (landed !== (screen.lands ?? screen.path)) errors.push(`landed on ${landed}`)
  const facts = await page.evaluate(measure)
  if (facts.texts.length < 3) errors.push('almost no text on the screen')
  // Taller window, not Playwright's fullPage: that one switches the touch screen off for the picture.
  if (!screen.window) await page.setViewportSize({ width, height: Math.min(Math.max(facts.height, phone ? 812 : 900), MAX_HEIGHT) })
  await settle()
  const picture = await page.screenshot()
  await context.close()
  if (opt.state !== 'error') errors.push(...thrown.splice(0))
  return { facts, errors, thrown, picture }
}

/** Two pictures next to each other, before on the left. */
async function pair(browser, width, pictures, file) {
  const context = await browser.newContext({ viewport: { width: width * 2 + 12, height: PAIR_HEIGHT } })
  const page = await context.newPage()
  await page.setContent(`<body style="margin:0;background:#777;display:flex;gap:12px;align-items:flex-start">${pictures.map((p) => `<img src="data:image/png;base64,${p.toString('base64')}">`).join('')}`)
  const height = await page.evaluate(async () => { await Promise.all([...document.images].map((i) => i.decode())); return Math.max(...[...document.images].map((i) => i.height)) })
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width: width * 2 + 12, height: Math.min(height, PAIR_HEIGHT) } })
  await context.close()
}

/* ---------- what changed, in words ---------- */
/** Findings as [kind, item] pairs. With a `before`, only what is new or different. */
function findings(before, after) {
  const old = new Map(before?.texts.map((t) => [t.key, t]))
  const found = []
  if (after.sideways || before?.sideways) {
    found.push(['scrolls sideways', before && before.sideways !== after.sideways ? `${before.sideways} -> ${after.sideways} px` : `${after.sideways} px`])
  }
  for (const t of after.texts) {
    if (t.cut && !old.get(t.key)?.cut) found.push([before ? 'text now cut off' : 'text cut off', `"${t.text}"`])
    if (old.has(t.key) && old.get(t.key).lines !== t.lines) found.push(['line count changed', `"${t.text}" ${old.get(t.key).lines} -> ${t.lines}`])
  }
  for (const [label, n] of Object.entries(after.small)) {
    if (!before) found.push(['text under 12 px', label])
    else if (before.small[label] !== n) found.push(['text under 12 px', `${label}, ${before.small[label] ?? 0} -> ${n} places`])
  }
  return found
}
const inWords = (found) => {
  const kinds = Map.groupBy(found, ([kind]) => kind)
  return [...kinds].map(([kind, pairs]) => {
    const items = [...new Set(pairs.map(([, item]) => item))]
    return `${kind}: ${items.slice(0, 6).join(', ')}${items.length > 6 ? ` and ${items.length - 6} more` : ''}`
  })
}

/* ---------- all of them ---------- */
const jobs = names.flatMap((name) => widths.map((width) => ({ name, width })))
const results = new Map()
let failed = 0
const browser = await chromium.launch()
async function worker() {
  for (let job; (job = jobs.shift()); ) {
    const id = `${job.name}-${job.width}`
    try {
      const shots = await Promise.all(Object.values(versions).map((version) => open(browser, job.name, job.width, version)))
      Object.keys(versions).forEach((v, i) => writeFileSync(join(out, v === 'now' ? `${id}.png` : `${id}-${v}.png`), shots[i].picture))
      if (shots.length === 2) await pair(browser, job.width, shots.map((s) => s.picture), join(out, `${id}-pair.png`))
      const [before, after] = shots.length === 2 ? shots.map((s) => s.facts) : [null, shots[0].facts]
      const height = before && before.height !== after.height ? `${before.height} -> ${after.height}` : after.height
      const errors = [...new Set(shots.flatMap((s) => s.errors))]
      if (errors.length) failed++
      const same = shots.length === 2 && shots[0].picture.equals(shots[1].picture) ? ', no visible change' : ''
      const notes = [...errors.map((e) => `PROBLEM: ${e}`), ...new Set(shots.flatMap((s) => s.thrown))]
      results.set(id, { line: `${id}: height ${height}${same}`, notes, found: findings(before, after) })
    } catch (e) {
      failed++
      results.set(id, { line: `${id}: PROBLEM: did not open: ${String(e.message ?? e).split('\n')[0]}`, notes: [], found: [] })
    }
  }
}
const order = jobs.map((job) => `${job.name}-${job.width}`)
await Promise.all(Array.from({ length: AT_ONCE }, worker))
await browser.close()
// What nearly every screen shares (the top bar) is said once, not on each line.
const shared = Map.groupBy([...results.values()].flatMap((r) => [...new Set(r.found.map((f) => f.join('\n')))]), (f) => f)
const everywhere = (found) => order.length >= 4 && shared.get(found.join('\n')).length > order.length / 3
for (const id of order) {
  const { line, notes, found } = results.get(id)
  console.log([line, ...notes, ...inWords(found.filter((f) => !everywhere(f)))].join('\n    '))
}
const common = [...shared.keys()].map((f) => f.split('\n')).filter(everywhere)
if (common.length) console.log(['On many of them (more than a third):', ...inWords(common)].join('\n    '))
console.log(`\n${order.length - failed} of ${order.length} opened cleanly. Pictures: ${relative(process.cwd(), out) || '.'}/<screen>-<width>${versions.now ? '' : '-pair'}.png`)
process.exit(failed ? 1 : 0)
