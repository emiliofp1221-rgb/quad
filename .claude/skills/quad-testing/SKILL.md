---
name: quad-testing
description: How to build Quad, run its tests and take pictures of its screens in a shift - start from current main, the commands, whether the local backend is up and what to do when it is not, the page.route stub pattern, and how to drive the app in a browser. Load it before you build, test, design, review a change in a browser, or check main's health.
---

# Testing Quad in a shift

The map of the specs is in `docs/quad/field-guide.md` ("Testing"). This skill is the procedure.

## 1. Test the change as it will land: on top of current main

A change is released onto today's `main`, not the `main` it was branched from. Two engineers' changes can each pass
alone and fail together, and a copy change on `main` can turn a spec stale. So always test the merge.

- `origin/main` in your clone was fetched when the shift started. You can't fetch (no network to GitHub), and you
  don't need to.
- Builder (engineer): `git merge --no-edit origin/main`. Resolve any conflict, commit the merge, then run your specs.
  A migration must still be newer than the newest one on `main` after the merge (see `quad-migrations`).
- Checker (QA, reviewers): `git merge --no-commit --no-ff origin/main`, run what you run, then `git merge --abort`
  before you submit, so you leave the branch as you found it. "Already up to date" means there is nothing to merge.
  A conflict is a finding: name the files, block, and leave the merge to the builder.
- If `package-lock.json` changed on either side: `npm ci` first.

## 2. Commands

- `npm run build`: type check (`tsc -b`) and production build. Must pass.
- `npx playwright test tests/<name>.spec.ts --retries=0`: one spec. Playwright starts Vite on port 5199 by itself
  (`webServer` in `playwright.config.ts`). The config retries once; `--retries=0` shows the first failure.
- `npx playwright test --retries=0`: the whole suite (`npm run test:e2e` is the same with one retry).
- A spec that fails: run it once more on its own. If it fails the same way, check whether `main` fails it too (with
  no merge in progress: `git merge --abort` first if you started one): `git stash -u`,
  `git switch --detach origin/main`, run that spec, `git switch -`, `git stash pop`. A failure `main`
  also has is not this change's fault: search the board, file it once if it is new, and say so.

Never read, print or name `.env.local` in a command. Specs load it themselves (`config({ path: … '../.env.local' })`
or Vite's `loadEnv`).

## 3. Is the local backend up?

Only roles with `local-db` have one. Check once, at the start:

```
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:54321/auth/v1/health
```

`000` means nothing answered. Any HTTP code (200, 401) means it is up.

**When it is up**, the backend specs (`e2e`, `notes`, `essay-collab`, `essay-share`) sign up throwaway
`@quadtest.dev` users and delete them afterwards; run them like any spec. To try a migration on it:
`PGPASSWORD=postgres psql -h 127.0.0.1 -p 54322 -U postgres -v ON_ERROR_STOP=1 -f supabase/migrations/<file>.sql`,
then run the specs. The local database is built from the migrations at shift start, so apply your own new file.

**When it is down** (curl prints `000`; specs fail with `ECONNREFUSED 127.0.0.1:54321` or `fetch failed`; a sign-up
spec times out because `/signup` shows `AUTH_MESSAGES.network`, "We couldn't reach Quad…"):

1. It is an environment gap, not a defect in the change. Use `board` to find the open bug about it. Post new evidence
   there only if you have some; file it with `file_bug` only if none exists. Once per shift at most.
2. Judge on what does run: `npm run build`, pure-logic specs, rendered and stubbed specs, and for database changes the
   throwaway Postgres below if `main` has it.
3. Write down exactly what did not run and why, in your summary or review ("backend specs e2e, notes not run: local
   Supabase refused connections on 54321").
4. Don't loop. One probe, one rerun. Don't build a new harness or workaround inside an unrelated change.

For a checker, "couldn't check" is still a block when the unchecked part could hide a defect in this change. When the
only block is a gap already filed, the handbook sends it straight to the architect.

## 4. Without a backend: stub Supabase in the browser

The house pattern, from `tests/onboarding-focus.spec.ts`: seed a session in `localStorage`, then answer every Supabase
call with `page.route`. No database, no accounts.

```ts
config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const SUPABASE_URL = process.env.VITE_SUPABASE_URL!
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

await page.addInitScript(([key, value]) => window.localStorage.setItem(key, value),
  [STORAGE_KEY, JSON.stringify(session)] as const)        // session = { access_token: fakeJwt(), user, … }
await page.route((u) => u.href.startsWith(SUPABASE_URL), async (route) => {
  const { pathname } = new URL(route.request().url())
  if (pathname.startsWith('/auth/v1/user')) return json(route, user)
  if (pathname === '/rest/v1/profiles') return json(route, wantsObject ? profile : [profile])
  if (pathname.startsWith('/rest/v1/')) return json(route, [], { 'content-range': '*/0' })
  return route.abort()
})
```

For one failing call, a single route is enough (`tests/a11y-form-errors.spec.ts`):
`page.route('**/auth/v1/token**', (r) => r.fulfill({ status: 400, … error_code: 'invalid_credentials' … }))`.
A fake that must behave like the real thing (list, page, remove) keeps state in the test, as the `vault` bucket in
`tests/account-deletion-sweep.spec.ts` does, so assertions check what is really left.

A stub proves the screen's behaviour against the answers you wrote, not the database's rules. Row-level security,
triggers and functions need the real backend or the throwaway Postgres.

## 5. Database checks without Supabase

If `tests/db/run.sh` is on `main` (`ls tests/db/run.sh`), it starts a throwaway Postgres with a Supabase stub, applies
every migration in order, and runs one SQL test file: `tests/db/run.sh tests/db/<test>.sql`, or with a migration name
as a second argument to stop after it (to show the test fails without the fix). It is not real Supabase: no GoTrue,
PostgREST or real auth and storage schemas. If it is not on `main`, say the SQL-level behaviour is unverified.

## 6. Driving the app in a browser (reviews, user passes, health checks)

**To see screens, start here.** One command builds the app, opens the screens you name on made-up data and saves
pictures at 375 and 1360 px. It needs no backend, proxy, running app or script of your own:

- `node scripts/screens.mjs today schools`: how they look now. `--list` names every screen.
- `node scripts/screens.mjs today schools --before origin/main`: side by side, main on the left and your branch on the right.
- `node scripts/screens.mjs today schools --css test-results/draft.css`: side by side, now and with a draft of the styles.
- `--widths 320,375,1360` for other widths, `--state empty` or `--state error` for those states.

It prints what changed (height, sideways scroll, cut-off text, new line breaks, text under 12 px). Read that first, then open
only the pictures you need. A screen or table it lacks goes in `scripts/screens-data.mjs`, as part of your change. If it
can't show what you need (a flow, a dialog), write your own script:

- Write a short Playwright script (`.mjs`) in `test-results/` (gitignored, and it can import `@playwright/test`).
- A background process may not outlive one sandboxed Bash call, so start the app, wait for it and run the script in
  ONE command:
  `npx vite --port 5199 --strictPort >/dev/null 2>&1 & for i in $(seq 1 30); do curl -sf http://127.0.0.1:5199/ >/dev/null && break; sleep 1; done; node test-results/pass.mjs; kill $!`
- Your commands run behind the sandbox's web proxy, which Chromium passes only with its login. Launch it as
  `const u = new URL(process.env.HTTPS_PROXY || process.env.HTTP_PROXY); chromium.launch({ proxy: { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '' }, args: ['--proxy-bypass-list=<-loopback>'] })`
  (the last part sends local addresses through the proxy too). A 407 or "Failed to fetch" with no proxy settings is
  this, not the site. If it still fails, report exactly what the browser said.
- Signed-in screens: sign up a throwaway local user the way `tests/e2e.spec.ts` does (`signup()`), which needs the
  backend. When it is down, use the stub pattern above in your script, or say which screens you could not see.
- Look before you act: screenshot, read the image, then choose the next step. Phone width is 375 px, desktop 1360 px.
- Never sign up or sign in on the live site.

## 7. What to report

The exact commands you ran and their results (counts, the failing test and its message), what you did not run and
why, and whether you tested on top of current `main`.
