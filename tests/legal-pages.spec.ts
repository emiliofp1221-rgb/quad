import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  LEGAL_DOC_TITLES,
  LEGAL_SUMMARY_HEADING,
  LEGAL_TITLES,
  LEGAL_TOC_LABEL,
  SIGNUP_LEGAL,
} from '../src/lib/legal-copy'

// #14: a posted privacy notice and terms of use, linked from the marketing
// footer and from the sign-up form. All guest pages: no backend needed.

const PAGES = [
  { path: '/privacy', key: 'privacy' as const },
  { path: '/terms', key: 'terms' as const },
]

const MARKETING_DIR = join(process.cwd(), 'src', 'marketing')
// The words people read, not the code comments that explain the rules.
const read = (file: string) =>
  readFileSync(join(MARKETING_DIR, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, ' ')
    .replace(/\s+/g, ' ')

async function expectDocumentShape(page: Page, key: 'privacy' | 'terms') {
  const main = page.locator('main.mk-legal')
  await expect(main.getByRole('heading', { level: 1 })).toHaveText(LEGAL_TITLES[key])
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  await expect(main.locator('time[datetime]')).toHaveCount(1)
  await expect(main.getByRole('heading', { level: 2, name: LEGAL_SUMMARY_HEADING })).toBeVisible()
  // H1 → date → summary → first section heading, in document order.
  const ordered = await main.evaluate((root) => {
    const h1 = root.querySelector('h1')!
    const time = root.querySelector('time')!
    const h2s = [...root.querySelectorAll('h2')]
    const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    return h2s.length >= 2 && follows(h1, time) && follows(time, h2s[0]) && follows(h2s[0], h2s[1])
  })
  expect(ordered).toBe(true)
}

for (const { path, key } of PAGES) {
  test(`${path} opens signed out, by URL and on refresh, inside the marketing layout`, async ({ page }) => {
    await page.goto(path)
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await expectDocumentShape(page, key)
    await expect(page.getByRole('navigation', { name: 'Audience' })).toBeVisible()
    await page.reload()
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await expectDocumentShape(page, key)
  })

  test(`${path}: every "On this page" link moves focus to its section heading`, async ({ page }) => {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const toc = page.getByRole('navigation', { name: LEGAL_TOC_LABEL })
    const links = toc.getByRole('link')
    const count = await links.count()
    expect(count).toBeGreaterThan(2)
    for (const i of [0, count - 1]) {
      const link = links.nth(i)
      const id = (await link.getAttribute('href'))!.replace(/^#/, '')
      const heading = page.locator(`h2[id="${id}"]`)
      await expect(heading).toHaveCount(1)
      await expect(heading).toHaveText((await link.innerText()).trim())
      await link.click()
      await expect(page).toHaveURL(new RegExp(`${path}#${id}$`))
      await expect(heading).toBeFocused()
      await expect(heading).toBeInViewport()
    }
    // Every link targets an existing heading.
    for (const href of await links.evaluateAll((as) => as.map((a) => a.getAttribute('href')))) {
      await expect(page.locator(`h2[id="${href!.slice(1)}"]`)).toHaveCount(1)
    }
  })

  test(`${path}: on a phone (375px) and at 200% zoom (640px) a jumped-to heading sits below the wrapped sticky nav`, async ({ page }) => {
    for (const width of [375, 640]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(path)
      const links = page.getByRole('navigation', { name: LEGAL_TOC_LABEL }).getByRole('link')
      await expect(links.first()).toBeVisible()
      // A middle section: the page can scroll it to the very top.
      const link = links.nth(Math.floor((await links.count()) / 2))
      const id = (await link.getAttribute('href'))!.slice(1)
      await link.click()
      const heading = page.locator(`h2[id="${id}"]`)
      await expect(heading).toBeFocused()
      const navBottom = (await page.locator('header.mk-nav').boundingBox())!
      const box = (await heading.boundingBox())!
      expect(box.y, `width ${width}`).toBeGreaterThanOrEqual(navBottom.y + navBottom.height)
    }
  })

  test(`${path}#section loaded directly focuses that section`, async ({ page }) => {
    await page.goto(path)
    const href = await page
      .getByRole('navigation', { name: LEGAL_TOC_LABEL })
      .getByRole('link')
      // The first section: far enough from the end that the page can scroll it
      // right to the top, where the sticky nav could cover it.
      .first()
      .getAttribute('href')
    await page.goto('/')
    await page.goto(`${path}${href}`)
    const heading = page.locator(`h2[id="${href!.slice(1)}"]`)
    await expect(heading).toBeFocused()
    await expect(heading).toBeInViewport()
    // The heading is not hidden under the sticky nav.
    const top = await heading.evaluate((h) => h.getBoundingClientRect().top)
    const navBottom = await page.locator('.mk-nav').evaluate((n) => n.getBoundingClientRect().bottom)
    expect(top).toBeGreaterThanOrEqual(navBottom - 1)
    // …and the page did jump there: the heading sits just under the nav, not lower down.
    expect(top).toBeLessThan(navBottom + 40)
  })

  test(`${path}: an unknown #hash leaves the page at the top`, async ({ page }) => {
    await page.goto(`${path}#nope`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })

  test(`${path}: heading levels never skip`, async ({ page }) => {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const levels = await page
      .locator('main.mk-legal')
      .evaluate((root) => [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => Number(h.tagName[1])))
    expect(levels[0]).toBe(1)
    for (let i = 1; i < levels.length; i++) expect(levels[i] - levels[i - 1]).toBeLessThanOrEqual(1)
  })

  test(`${path}: reflows at 200% zoom (640px) and on a phone (375px)`, async ({ page }) => {
    for (const width of [640, 375]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      const overflow = await page.evaluate(
        () => document.scrollingElement!.scrollWidth - document.scrollingElement!.clientWidth,
      )
      expect(overflow, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0)
    }
  })

  test(`${path} sets the tab title and restores it on leaving`, async ({ page }) => {
    await page.goto('/')
    const before = await page.title()
    await page.goto(path)
    await expect(page).toHaveTitle(LEGAL_DOC_TITLES[key])
    await page.getByRole('navigation', { name: 'Audience' }).getByRole('link', { name: 'Pricing' }).click()
    await expect(page).toHaveTitle(before)
  })
}

// ---------- what the privacy notice says (source checks; the claims checker traces each sentence) ----------

test('privacy notice names each data category and service provider the code uses', () => {
  const src = read('PrivacyPage.tsx')
  for (const provider of [/Supabase/, /Vercel/, /Stripe/, /Google/]) {
    expect(src, String(provider)).toMatch(provider)
  }
  const categories = [
    /name/i, /email/i,
    /essays?/i, /drafts?/i, /versions?/i, /comments?/i,
    /academic profile/i, /courses?/i, /test scores?/i,
    /activities/i, /recommenders?/i, /scholarships?/i,
    /cost|aid|financ/i,
    /chat|messages/i, /notes/i, /uploaded (files|documents)/i, /notifications?/i,
    /13 or older/i, /billing|payment/i,
  ]
  for (const re of categories) expect(src, String(re)).toMatch(re)
})

test('privacy notice discloses read times, the activity log, counselor seat links, and Do Not Track / cross-site tracking', () => {
  const src = read('PrivacyPage.tsx')
  // activity, essay_reads, chat_reads (20260718000001, 000005, 20260719000016)
  expect(src).toMatch(/<strong>Activity\.<\/strong>/)
  expect(src).toMatch(/last opened[^.]*essay/i)
  // counselor_seats / counselor_invites (20260719000018_billing.sql)
  expect(src).toMatch(/counselor seat/i)
  // CalOPPA §22575(b)(5)-(6)
  expect(src).toMatch(/Do Not Track/)
  expect(src).toMatch(/across other websites/i)
  // Export leaves these out (not in EXPORT_TABLES, src/lib/account.ts).
  const leavesOut = src.slice(src.search(/leaves out/i))
  expect(leavesOut).toMatch(/last opened[^.]*essay/i)
  expect(leavesOut).toMatch(/counselor seat/i)
  // counselor_invites.student_email + label (20260719000018_billing.sql:150-160): a not-yet-signed-up
  // student's email typed by a counselor. Not in EXPORT_TABLES either.
  expect(src).toMatch(/counselor invites a new student[^.]*email/i)
  expect(leavesOut).toMatch(/invites[^<]*new students/i)
})

test('/privacy has a "Your data" section: Settings labels, a link to Settings, and no other request channel', async ({ page }) => {
  await page.goto('/privacy')
  const section = page.locator('section', { has: page.locator('h2#your-data') })
  await expect(section).toBeVisible()
  // CEO amended condition 4: the Settings tab and the buttons people press, checked against
  // SettingsPage so a rename fails here. Words review #245: one name per thing, so the bolded
  // names must be the tab and button labels, the same ones the export/deletion sections use.
  const settings = readFileSync(join(process.cwd(), 'src', 'app', 'SettingsPage.tsx'), 'utf8')
  const bolded = await section.locator('strong').allTextContents()
  expect(bolded).toEqual(['Your data', 'Download my data', 'Delete account'])
  for (const label of bolded) expect(settings).toContain(label)
  await expect(section.locator('a[href="/app/settings"]')).toHaveCount(1)
  // Says plainly that no other channel exists, and offers none: no address, no form.
  await expect(section).toContainText(/no other way/i)
  await expect(page.locator('main a[href^="mailto:"]')).toHaveCount(0)
  await expect(page.locator('main form, main input, main textarea')).toHaveCount(0)
  // Listed in "On this page", before "Changes to this notice".
  const toc = await page.getByRole('navigation', { name: 'On this page' }).getByRole('link').evaluateAll(
    (as) => as.map((a) => a.getAttribute('href')),
  )
  expect(toc).toContain('#your-data')
  expect(toc.indexOf('#your-data')).toBeLessThan(toc.indexOf('#changes'))
})

test('privacy notice makes no response-time promise and no SOPIPA, FERPA or DPA statement', () => {
  for (const file of ['PrivacyPage.tsx', 'TermsPage.tsx']) {
    const src = read(file)
    for (const re of [
      /FERPA/i, /SOPIPA/i, /data processing agreement/i, /\bDPA\b/,
      /within \d+ (business )?(days?|hours?)/i, /within (a|one|two|three) (business )?(days?|weeks?|hours?)/i,
    ]) {
      expect(src.match(re)?.[0], `${file}: ${re}`).toBeUndefined()
    }
  }
})

test('privacy notice: export and deletion point to Settings, and export states what it leaves out', () => {
  const src = read('PrivacyPage.tsx')
  expect(src).toMatch(/Settings/)
  expect(src).toMatch(/Your data/)
  expect(src).toMatch(/Download my data/)
  expect(src).toMatch(/Delete account/)
  expect(src).toMatch(/leaves out/i)
  // #13 has not shipped: the notice must not say every account has a recorded confirmation.
  expect(src.match(/every account[^.]*(confirm|record)/i)?.[0]).toBeUndefined()
})

test('privacy notice names at most one contact channel and no placeholder address', () => {
  const src = read('PrivacyPage.tsx') + read('TermsPage.tsx')
  const channels = new Set(src.match(/mailto:[^"'\s}]+/g) ?? [])
  expect(channels.size).toBeLessThanOrEqual(1)
  for (const re of [/example\.(com|org)/i, /TODO|TBD|XXX/, /@quad\.invalid/i]) {
    expect(src.match(re)?.[0], String(re)).toBeUndefined()
  }
})

test('"In plain words" on /privacy matches each marketing privacy promise', async ({ page }) => {
  await page.goto('/privacy')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const summary = page.locator('section', { has: page.getByRole('heading', { name: LEGAL_SUMMARY_HEADING }) })
  const items = (await summary.getByRole('listitem').allInnerTexts()).join(' \n ')
  for (const re of [
    /\bads\b/i,
    /sell|sold/i,
    /train/i,
    /(counselor|collaborator|parent)[^\n]*leaves/i,
    /download a copy|export/i,
    /delete/i,
    /13 or older/i,
  ]) {
    expect(items, String(re)).toMatch(re)
  }
})

// ---------- footer links (slice 2) ----------

for (const path of ['/', '/for-counselors', '/pricing', '/privacy', '/terms']) {
  test(`footer on ${path} links to the privacy notice and terms of use`, async ({ page }) => {
    for (const [name, to, key] of [
      ['Privacy', '/privacy', 'privacy'],
      ['Terms', '/terms', 'terms'],
    ] as const) {
      await page.goto(path)
      const link = page.getByRole('navigation', { name: 'Marketing' }).getByRole('link', { name, exact: true })
      await expect(link).toHaveAttribute('href', to)
      await link.click()
      await expect(page).toHaveURL(new RegExp(`${to}$`))
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(LEGAL_TITLES[key])
    }
  })
}

// ---------- sign-up line (slice 3) ----------

const AGE_LABEL = 'I’m 13 years or older.'

test('/signup: the legal line links both documents in a new tab without touching the 13+ box', async ({ page, context }) => {
  await page.goto('/signup')
  const box = page.getByRole('checkbox', { name: AGE_LABEL, exact: true })
  await expect(box).not.toBeChecked()
  for (const [name, to, key] of [
    [SIGNUP_LEGAL.terms, '/terms', 'terms'],
    [SIGNUP_LEGAL.privacy, '/privacy', 'privacy'],
  ] as const) {
    const link = page.getByRole('link', { name: new RegExp(`^${name}`) })
    await expect(link).toHaveAttribute('href', to)
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAccessibleName(`${name}${SIGNUP_LEGAL.newTab}`)
    for (const checked of [false, true]) {
      await box.setChecked(checked)
      const [tab] = await Promise.all([context.waitForEvent('page'), link.click()])
      await expect(tab).toHaveURL(new RegExp(`${to}$`))
      await expect(tab.getByRole('heading', { level: 1 })).toHaveText(LEGAL_TITLES[key])
      await tab.close()
      // The original tab stays on the form, and the box is as it was.
      await expect(page).toHaveURL(/\/signup$/)
      checked ? await expect(box).toBeChecked() : await expect(box).not.toBeChecked()
    }
  }
  // The checkbox's own label is unchanged and holds no links.
  await expect(page.locator('label.field-check').getByRole('link')).toHaveCount(0)
})

test('/signup: Tab from the 13+ box reaches both legal links before Create account', async ({ page }) => {
  await page.goto('/signup')
  await page.getByRole('checkbox', { name: AGE_LABEL, exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: new RegExp(`^${SIGNUP_LEGAL.terms}`) })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: new RegExp(`^${SIGNUP_LEGAL.privacy}`) })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Create account' })).toBeFocused()
})

test('/login has no legal line', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('link', { name: new RegExp(`^${SIGNUP_LEGAL.terms}`) })).toHaveCount(0)
  await expect(page.getByRole('link', { name: new RegExp(`^${SIGNUP_LEGAL.privacy}`) })).toHaveCount(0)
})
