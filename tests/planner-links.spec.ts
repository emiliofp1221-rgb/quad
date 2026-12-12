/**
 * #27: Tasks and Calendar were merged into the Planner. No live code may link
 * to the retired /app/tasks or /app/calendar pages; those routes only redirect
 * (App.tsx) so stored notification links still resolve.
 *
 * A source scan: any quoted '/app/tasks' or '/app/calendar' string in src/
 * (a Link `to=`, a notification `link`, a DatedItem `link`) fails it. Comments
 * that mention the routes without quotes are allowed. Also pins the Planner
 * URLs to views PlannerPage actually reads.
 */
import { test, expect } from '@playwright/test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLANNER_LINKS } from '../src/lib/deadlines-shape'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|jsx?)$/.test(n) ? [p] : []
  })
}

test('no live link points at the retired /app/tasks or /app/calendar pages', () => {
  const hits: string[] = []
  for (const f of files(join(root, 'src'))) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/['"`]\/app\/(tasks|calendar)\b/.test(line)) hits.push(`${relative(root, f)}:${i + 1}: ${line.trim()}`)
    })
  }
  expect(hits).toEqual([])
})

test('the Planner links name views PlannerPage reads', () => {
  const planner = readFileSync(join(root, 'src/app/PlannerPage.tsx'), 'utf8')
  for (const [view, href] of Object.entries(PLANNER_LINKS)) {
    const u = new URL(href, 'https://x.test')
    expect(u.pathname).toBe('/app/planner')
    expect(u.searchParams.get('view')).toBe(view)
    expect(planner).toContain(`v === '${view}'`)
  }
})
