/**
 * #13 against the real local database: the 13+ record's rules (own row only,
 * server clock, false → true only) and the whole step in the browser.
 *
 * An account made with no age_attested metadata is exactly what Google sign-in
 * produces (handle_new_user records age_attested = false), and also what every
 * pre-fix Google account looks like. Throwaway @quadtest.dev users, removed in
 * afterAll.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGE_COPY } from '../src/lib/age-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const URL_ = process.env.VITE_SUPABASE_URL!
const ANON = process.env.VITE_SUPABASE_ANON_KEY!
const hasServiceRoleKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY)
test.skip(!hasServiceRoleKey, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')

const PASSWORD = 'quadtest123'
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
const made: string[] = []
const email = (tag: string) => {
  const e = `age-${tag}-${stamp}@quadtest.dev`
  made.push(e)
  return e
}

function admin() {
  return createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
}

/** A Google-shaped account: no age_attested in its metadata. */
async function googleLikeUser(tag: string, mail = email(tag)) {
  const { data, error } = await admin().auth.admin.createUser({ email: mail, password: PASSWORD, email_confirm: true })
  if (error) throw error
  return { id: data.user!.id, email: mail }
}

async function signedIn(mail: string): Promise<SupabaseClient> {
  const c = createClient(URL_, ANON, { auth: { persistSession: false } })
  const { error } = await c.auth.signInWithPassword({ email: mail, password: PASSWORD })
  if (error) throw error
  return c
}

async function rowsFor(userId: string) {
  const { data } = await admin().from('age_confirmations').select('*').eq('user_id', userId)
  return data ?? []
}

test.afterAll(async () => {
  if (!hasServiceRoleKey) return
  const a = admin()
  const mine = new Set(made)
  for (let page = 1; page < 20; page++) {
    const { data } = await a.auth.admin.listUsers({ page, perPage: 200 })
    for (const u of data?.users ?? []) if (u.email && mine.has(u.email)) await a.auth.admin.deleteUser(u.id)
    if ((data?.users.length ?? 0) < 200) break
  }
})

test.describe('the record (two accounts)', () => {
  test('own row only, server clock, and never back to false', async () => {
    const a = await googleLikeUser('a')
    const b = await googleLikeUser('b')
    const ca = await signedIn(a.email)
    const cb = await signedIn(b.email)

    // Google-shaped accounts start unconfirmed.
    expect((await ca.rpc('age_confirmed')).data).toBe(false)
    expect((await cb.rpc('age_confirmed')).data).toBe(false)

    // A can't write B's confirmation.
    const forB = await ca.from('age_confirmations').insert({ user_id: b.id })
    expect(forB.error).not.toBeNull()
    expect(await rowsFor(b.id)).toHaveLength(0)

    // A can't choose its own timestamp.
    const backdated = await ca.from('age_confirmations').insert({ user_id: a.id, confirmed_at: '2020-01-01T00:00:00Z' })
    expect(backdated.error).not.toBeNull()
    expect(await rowsFor(a.id)).toHaveLength(0)

    // The RPC records A, with the server's time.
    const before = Date.now()
    expect((await ca.rpc('confirm_age')).error).toBeNull()
    const rows = await rowsFor(a.id)
    expect(rows).toHaveLength(1)
    const at = new Date(rows[0].confirmed_at).getTime()
    expect(Math.abs(at - before)).toBeLessThan(60_000)
    expect((await ca.rpc('age_confirmed')).data).toBe(true)

    // ...and only A.
    expect((await cb.rpc('age_confirmed')).data).toBe(false)
    expect(await rowsFor(b.id)).toHaveLength(0)
    // B can't read A's row either.
    expect((await cb.from('age_confirmations').select('*').eq('user_id', a.id)).data).toEqual([])

    // Calling again changes nothing.
    expect((await ca.rpc('confirm_age')).error).toBeNull()
    expect((await rowsFor(a.id))[0].confirmed_at).toBe(rows[0].confirmed_at)

    // No way back to unconfirmed: update, delete and upsert all leave the row.
    await ca.from('age_confirmations').update({ confirmed_at: '2020-01-01T00:00:00Z' }).eq('user_id', a.id)
    await ca.from('age_confirmations').delete().eq('user_id', a.id)
    await ca.from('age_confirmations').upsert({ user_id: a.id, confirmed_at: '2020-01-01T00:00:00Z' })
    // B can't remove or move A's row.
    await cb.from('age_confirmations').delete().eq('user_id', a.id)
    await cb.from('age_confirmations').update({ user_id: b.id }).eq('user_id', a.id)
    expect(await rowsFor(a.id)).toEqual(rows)
    expect(await rowsFor(b.id)).toHaveLength(0)
    expect((await ca.rpc('age_confirmed')).data).toBe(true)
    expect((await cb.rpc('age_confirmed')).data).toBe(false)
  })

  test('signed out, the RPCs do nothing', async () => {
    const anon = createClient(URL_, ANON, { auth: { persistSession: false } })
    expect((await anon.rpc('confirm_age')).error).not.toBeNull()
    expect((await anon.from('age_confirmations').insert({ user_id: crypto.randomUUID() })).error).not.toBeNull()
  })

  test('email sign-up with the box ticked is already confirmed', async () => {
    const mail = email('email')
    const c = createClient(URL_, ANON, { auth: { persistSession: false } })
    const { error } = await c.auth.signUp({
      email: mail,
      password: PASSWORD,
      options: { data: { name: 'Age Email', age_attested: true } },
    })
    expect(error).toBeNull()
    expect((await c.rpc('age_confirmed')).data).toBe(true)
  })
})

async function signInAt(page: Page, mail: string, path = '/login') {
  await page.goto(path)
  await page.getByPlaceholder('you@example.com').fill(mail)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

test.describe('the step in the browser', () => {
  test('an unconfirmed account is held at the step, and Yes lets it through once', async ({ page }) => {
    const u = await googleLikeUser('yes')
    await signInAt(page, u.email)
    await expect(page).toHaveURL(/\/confirm-age\?next=/)
    const heading = page.getByRole('heading', { level: 1, name: AGE_COPY.heading })
    await expect(heading).toBeFocused()

    // Any app URL typed directly comes back here, carrying where it was headed.
    await page.goto('/app/schools')
    await expect(page).toHaveURL(/\/confirm-age\?next=%2Fapp%2Fschools$/)
    await page.goto('/onboarding')
    await expect(page).toHaveURL(/\/confirm-age\?next=%2Fonboarding$/)

    await page.getByRole('button', { name: AGE_COPY.yes }).click()
    // A new account with no workspace goes on to onboarding.
    await expect(page).toHaveURL(/\/onboarding$/)
    expect((await (await signedIn(u.email)).rpc('age_confirmed')).data).toBe(true)

    // Never again.
    await page.goto('/app')
    await expect(page).toHaveURL(/\/onboarding$/)
    await page.goto('/confirm-age?next=/app')
    await expect(page).toHaveURL(/\/onboarding$/)
  })

  test('No deletes the account, says why, and the same email starts over at the step', async ({ page }) => {
    const u = await googleLikeUser('no')
    await signInAt(page, u.email)
    await expect(page).toHaveURL(/\/confirm-age/)
    await expect(page.getByText(AGE_COPY.noImpactPlain)).toBeVisible()
    await page.getByRole('button', { name: AGE_COPY.no }).click()

    await expect(page.getByRole('heading', { level: 1, name: AGE_COPY.removedHeading })).toBeFocused()
    await expect(page.getByRole('link', { name: AGE_COPY.removedHome })).toBeVisible()
    // Still here, not bounced to /login by the sign-out.
    await expect(page).toHaveURL(/\/confirm-age/)

    // The account and its records are gone.
    const { data: gone } = await admin().auth.admin.getUserById(u.id)
    expect(gone.user).toBeNull()
    expect(await rowsFor(u.id)).toHaveLength(0)
    const { data: att } = await admin().from('signup_attestations').select('user_id').eq('user_id', u.id)
    expect(att).toEqual([])
    // Signed out in this browser.
    await page.goto('/app')
    await expect(page).toHaveURL(/\/login/)

    // Google would make a fresh account for the same address: it starts over.
    await googleLikeUser('no-again', u.email)
    await signInAt(page, u.email)
    await expect(page).toHaveURL(/\/confirm-age/)
    await page.goto('/app')
    await expect(page).toHaveURL(/\/confirm-age/)
  })

  test('email sign-up never sees the step', async ({ page }) => {
    const mail = email('signup')
    await page.goto('/signup')
    await page.getByPlaceholder('Jordan Rivera').fill('Age Signup')
    await page.getByPlaceholder('you@example.com').fill(mail)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.locator('.field-check input[type=checkbox]').check()
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page).toHaveURL(/\/onboarding$/)
    await page.goto('/app')
    await expect(page).toHaveURL(/\/onboarding$/)
    await expect(page.getByRole('heading', { name: AGE_COPY.heading })).toHaveCount(0)
  })
})
