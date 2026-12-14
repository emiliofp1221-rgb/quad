/**
 * #31: the sign-up form (AuthForm) has the same layout everywhere it is used.
 *
 * Its column layout (14px between rows, full-width buttons) used to come only
 * from `.auth-card form`, so the invite join pages, which render AuthForm in a
 * `.flow-card`, showed touching rows and text-width buttons. This checks
 * /signup, /login and both join pages at 375 and 1360: every pair of
 * neighbouring visible rows is 14px apart and both buttons span the form, also
 * while the age error shows.
 *
 * Invite lookups are stubbed with page.route; nothing here needs the backend.
 */
import { test, expect, type Page } from '@playwright/test'
import { AUTH_MESSAGES } from '../src/auth/authErrors'

const GAP = 14
const OR_MARGIN = 12

async function stubInvites(page: Page) {
  await page.route('**/rest/v1/rpc/get_invite_info**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ valid: true, workspace_name: 'Sam’s plan', inviter_name: 'Sam', role: 'viewer' }),
    }),
  )
  await page.route('**/rest/v1/rpc/get_counselor_invite_info**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ valid: true, counselor_name: 'Ms. Lee', student_email: null }),
    }),
  )
}

type Layout = {
  display: string
  direction: string
  rowGap: string
  formWidth: number
  buttonWidths: number[]
  gaps: { from: string; to: string; gap: number }[]
  gapAboveSubmit: number
  marginTop: string
}

/** Measure the form: its flex settings, button widths, and the gap between each pair of visible rows. */
function measure(page: Page): Promise<Layout> {
  return page.locator('form').evaluate((form) => {
    const cs = getComputedStyle(form)
    const rows = Array.from(form.children).filter((el) => {
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return s.position !== 'absolute' && s.display !== 'none' && r.height > 1
    })
    const name = (el: Element) => `${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').split(' ')[0]}`
    const gaps = rows.slice(1).map((el, i) => ({
      from: name(rows[i]),
      to: name(el),
      gap: Math.round(el.getBoundingClientRect().top - rows[i].getBoundingClientRect().bottom),
    }))
    const submit = form.querySelector('button[type="submit"]')!
    const i = rows.indexOf(submit)
    return {
      display: cs.display,
      direction: cs.flexDirection,
      rowGap: cs.rowGap,
      formWidth: Math.round(form.getBoundingClientRect().width),
      buttonWidths: Array.from(form.querySelectorAll('button.btn-lg')).map((b) =>
        Math.round(b.getBoundingClientRect().width),
      ),
      gaps,
      gapAboveSubmit: gaps[i - 1]?.gap ?? -1,
      marginTop: cs.marginTop,
    }
  })
}

function expectColumnLayout(l: Layout) {
  expect(l.display).toBe('flex')
  expect(l.direction).toBe('column')
  expect(l.rowGap).toBe(`${GAP}px`)
  expect(l.gaps.length).toBeGreaterThan(2)
  // The "or" separator adds its own 12px margin (.auth-or) on top of the row gap, as on /signup.
  for (const g of l.gaps) {
    const nearOr = g.from === 'div.auth-or' || g.to === 'div.auth-or'
    expect(g, `${g.from} → ${g.to}`).toMatchObject({ gap: nearOr ? GAP + OR_MARGIN : GAP })
  }
  expect(l.buttonWidths).toHaveLength(2)
  for (const w of l.buttonWidths) expect(w).toBe(l.formWidth)
}

const PAGES = [
  { path: '/signup', heading: 'Create your account' },
  { path: '/login', heading: null },
  { path: '/join/tok-31', heading: 'Join Sam’s plan' },
  { path: '/counselor-invite/tok-31', heading: 'Start your application with Ms. Lee' },
]

for (const width of [375, 1360]) {
  test.describe(`AuthForm layout at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    for (const { path, heading } of PAGES) {
      test(`${path}: 14px between rows, buttons as wide as the form`, async ({ page }) => {
        await stubInvites(page)
        await page.goto(path)
        if (heading) await expect(page.getByRole('heading', { name: heading })).toBeVisible()
        await expect(page.locator('form button[type="submit"]')).toBeVisible()
        expectColumnLayout(await measure(page))
      })
    }

    test('/signup and /login keep their 22px top margin', async ({ page }) => {
      for (const path of ['/signup', '/login']) {
        await page.goto(path)
        await expect(page.locator('form button[type="submit"]')).toBeVisible()
        expect((await measure(page)).marginTop).toBe('22px')
      }
    })

    test('the age error leaves the same gap above Create account on every sign-up page', async ({ page }) => {
      await stubInvites(page)
      const seen: Record<string, number> = {}
      for (const { path, heading } of PAGES.filter((p) => p.path !== '/login')) {
        await page.goto(path)
        if (heading) await expect(page.getByRole('heading', { name: heading })).toBeVisible()
        await page.getByRole('button', { name: 'Continue with Google' }).click()
        // #51: the message shows under the age box, inside its .field row.
        await expect(page.locator('form .field-error')).toHaveText(AUTH_MESSAGES.ageRequired)
        const l = await measure(page)
        expectColumnLayout(l)
        seen[path] = l.gapAboveSubmit
      }
      expect(Object.values(seen)).toEqual([GAP, GAP, GAP])
    })
  })
}
