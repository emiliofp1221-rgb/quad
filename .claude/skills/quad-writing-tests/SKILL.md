---
name: quad-writing-tests
description: How to write a Quad test that would catch the change being wrong - fail first, assert behaviour or the copy constant (never literal copy), mutation checks, invariants, and when to stub the backend. Load it before writing or judging a spec.
---

# Writing tests that catch something

A test earns its place only if it fails when the change is wrong. Every rule here serves that.

## Fail first, for the right reason

Write the spec, run it on the code without your change (`npx playwright test tests/<name>.spec.ts --retries=0`), and
read why it fails. "Expected focused, received inactive" on the new heading is the right reason; a timeout on a
selector you mistyped is not. Put the before and after runs, with their counts, in your summary. Regression guards
that pass both before and after are fine; say which ones they are (pull request #6 did: "the one that passed is the
load guard, which is meant to pass today").

## Assert behaviour, not wording

Words change through the copywriter, and a spec that hard-codes them breaks for the wrong reason or, worse, keeps
passing on the old text. `tests/a11y-form-errors.spec.ts` asserts `toHaveText(/Invalid login credentials/)`, the
backend's raw text, after item #3 replaced it with `AUTH_MESSAGES.invalidCredentials`. It now fails on `main` and two
engineers filed the same bug.

- Import the constant and assert it: `import { AUTH_MESSAGES } from '../src/auth/authErrors'` then
  `toHaveText(AUTH_MESSAGES.invalidCredentials)` (`tests/auth-errors.spec.ts`), or
  `import { FILES_NOT_DELETED_MESSAGE } from '../src/lib/account-copy'` (`tests/account-deletion-sweep.spec.ts`).
- New words go in a constant in `src/lib/<area>-copy.ts`, a module with no Supabase import so a spec can load it.
- Locate by role and accessible name (`getByRole('button', { name: 'Create account' })`), not by CSS class, unless the
  class is what you are testing.
- Claims specs are the exception: they exist to forbid wording, so they scan for phrases (`tests/student-pay-claims.spec.ts`).

## Write the done statements as invariants where you can

"No path where the account is deleted after an incomplete file sweep" (item #16, pull request #12) made the engineer
look for every path, and the tests found two more bugs the plan hadn't named: paging that skipped 100 of 250 files,
and files in subfolders that were never removed. An example-shaped statement ("a failed remove shows an error") would
have passed with both bugs in place. For data, access and deletion, state what must never happen and test the paths
that could reach it: empty, one, many, more than a page, nested, another user's.

## Prove the test bites: mutation checks

After it passes, break the key line of the change on purpose, run the test, see it fail, and restore the file:

```
# edit src/components/ui.tsx: remove opener.focus()
npx playwright test tests/dialog-focus.spec.ts --retries=0     # must fail
git checkout -- src/components/ui.tsx && git status --short     # restored, nothing left over
```

Pull request #19 did this for each load-bearing line ("removing `opener.focus()` fails both 'returns to the opener'
tests; removing the Tab listener fails both trap tests"), and pull request #5 for a key prop ("with the `key={errorSeq}`
removed: test 2 failed"). One mutation per behaviour the plan cares about is enough. Report each one.

## Stub or backend?

- Pure logic: import it and test it directly, no browser (`tests/urls.spec.ts`, `tests/deadlines.spec.ts`).
- A screen's behaviour (focus, errors, what is shown for an answer): stub Supabase with `page.route` (`quad-testing`,
  section 4). Fast, needs no database, and runs in every shift.
- Who may read or write what (row-level security, triggers, functions, deletion): only a real database proves it. Use
  the local Supabase, or `tests/db/run.sh` if it is on `main`. A stub here proves only your own fake.
- A stub must not let the test pass when the app is wrong: answer like the real service (status codes, `content-range`
  for counts, `vnd.pgrst.object` for `.single()`), and keep state in the fake so you assert what is really left.

## Keep specs independent and quiet

Each test sets up its own data. Backend specs make unique throwaway users (`e2e-student-${Date.now()}@quadtest.dev`)
and delete only their own in `afterAll`. Never print keys or tokens.
