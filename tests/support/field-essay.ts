/**
 * An essay with a discussion comment and a linked note, on the local test
 * database, for the field checks and pictures of #204. The user is a throwaway
 * and is deleted afterwards.
 */
import { expect, type Page, type TestType } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env.local') })

const PASSWORD = 'quadtest123'
export type EssayFixture = { email: string; essayId: string }

/** Registers the setup and clean-up on `test`; the ids are filled in before the first test. */
export function makeEssay(test: TestType<any, any>): EssayFixture {
  const out: EssayFixture = { email: '', essayId: '' }
  let admin: SupabaseClient | undefined
  let userId = ''
  test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'needs the local test database')
  test.beforeAll(async () => {
    test.setTimeout(120_000)
    const must = <T,>(r: { data: T; error: { message: string } | null }) => {
      if (r.error) throw new Error(r.error.message)
      return r.data as NonNullable<T>
    }
    admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
    out.email = `fields-204-${Date.now()}-${Math.floor(Math.random() * 1e6)}@quadtest.dev`
    const made = must(await admin.auth.admin.createUser({
      email: out.email, password: PASSWORD, email_confirm: true, user_metadata: { name: 'Nora Whitfield', age_attested: true },
    }))
    userId = made.user!.id
    const ws = must(await admin.from('workspaces').insert({ name: 'Nora’s applications', owner_id: userId, grad_year: 2027 }).select().single())
    must(await admin.from('workspace_members').insert({ workspace_id: ws.id, user_id: userId, role: 'owner', perms: {} }).select())
    const essay = must(await admin.from('essays').insert({
      workspace_id: ws.id, title: 'The clock shop', kind: 'personal', content: 'My grandfather kept forty clocks and none of them agreed.',
    }).select().single())
    out.essayId = essay.id
    must(await admin.from('comments').insert({
      workspace_id: ws.id, entity_type: 'essay', entity_id: essay.id, author_id: userId, body: 'The repair scene is the strongest part.',
      status: 'open', kind: 'comment',
    }).select())
    must(await admin.from('notes').insert({
      workspace_id: ws.id, author_id: userId, title: '', body: 'Ask Grandpa which clock came first.', link_type: 'essay', link_id: essay.id,
    }).select())
  })
  test.afterAll(async () => {
    if (!admin || !userId) return
    // A local auth call sometimes never answers (#46); don't fail finished tests over clean-up.
    let timer: ReturnType<typeof setTimeout> | undefined
    const giveUp = new Promise<void>((done) => { timer = setTimeout(done, 20_000) })
    await Promise.race([admin.auth.admin.deleteUser(userId).catch(() => {}), giveUp])
    clearTimeout(timer)
  })
  return out
}

/** Signs in and opens the essay, with its status set to the longest one. */
export async function openEssay(page: Page, { email, essayId }: EssayFixture) {
  await login(page, { email, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  const status = page.locator('.editor-tools .select')
  await expect(status).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.enote-body')).toBeVisible({ timeout: 30_000 })
  const longest = await status.evaluate((s: HTMLSelectElement) =>
    [...s.options].sort((a, b) => b.text.length - a.text.length)[0].value)
  await status.selectOption(longest)
}
