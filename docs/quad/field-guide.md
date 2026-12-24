# Quad field guide

A short map of Quad's code and how to test it, for an employee starting a shift cold. It describes `main` as it is.
When you find it wrong, fix it in the same change that made it wrong, or file a bug. The build steward checks it
every week. Last checked: 2026-12-14.

## What Quad is

A college-application planner for students and the adults who help them: a school list, essays, deadlines, notes,
aid and decisions, in one shared workspace per student. Vite + React 19 + TypeScript in `src/`, Supabase
(Postgres with row-level security, auth, storage, realtime) as the backend, a few Vercel functions in `api/` for
Stripe billing. Every push to `main` deploys the live site.

## Where things live

| Path | What it is |
|---|---|
| `src/main.tsx`, `src/App.tsx` | Entry and routes. Marketing pages, auth pages and the signed-in app under `/app` (most pages lazy-loaded). |
| `src/marketing/` | The public site: `/` (`StudentsMarketing.tsx`), `/for-counselors` (`CounselorsMarketing.tsx`, `CounselorDesk.tsx`), `/pricing` (`PricingMarketing.tsx`), its own `marketing.css`. Owes the claims check. |
| `src/auth/` | Sign-in and sign-up (`AuthPage.tsx`, its `AuthForm` is shared by `/login`, `/signup`, `/join/:token`, `/counselor-invite/:token`), `OnboardingPage.tsx`, `ClassYearPage.tsx` (`/onboarding/class-year`: the grade question for a student who joined by counselor invite; `class-year-gate.ts` decides who owes it, and `WorkspaceGate` sends them there, #170), `GradeField.tsx` (the grade select both share), `AuthCallback.tsx` (Google, PKCE), `authErrors.ts` (`AUTH_MESSAGES`). |
| `src/app/` | The signed-in app, one file per page (`PlannerPage.tsx`, `SettingsPage.tsx`, `PeoplePage.tsx`…), with folders for `dash/` (the Today page per role), `essays/` (editor, workbench), `schools/`, `students/` (counselor caseload), `notes/`, `billing/`, `guest/` (share-link guests at `/essay/:token`). `AppShell.tsx` holds the nav (`NAV`). |
| `src/components/ui.tsx` | Shared pieces: `Dialog`, `ConfirmDialog`, `Menu`, `useToast`/`ToastProvider`, `EmptyState`, `Spinner`, `Avatar`. Also `QuadMark.tsx`, `CommentThread.tsx`, `DatedRow.tsx`, `confetti.ts`, `MoneyInput.tsx` (a "$" whole-dollar field; parsing in `src/lib/money-input.ts`; it calls onValue per keystroke, so a page that saves from it should save through `src/app/latest-save.ts`, as Decisions does: debounced, flushed on blur, one save per field in flight). Reuse these before writing new ones. |
| `src/lib/` | Data and logic. `supabase.ts` (the member client) and `supabase-guest.ts` (the share-guest client, its own storage key). `workspace-context.tsx` (`useWorkspace()`: current workspace, members, permissions, realtime). `permissions.ts` (roles, modules, labels, `defaultPerm`). `account.ts` (export, delete), `invites.ts`, `shares.ts`, `billing.ts`/`billing-prices.ts`, `entitlements.ts`, `types.ts` (row types, kept in step with the migrations by hand). |
| `src/lib/*-copy.ts` | Words kept apart from code so specs can import them: `account-copy.ts`, `brief-copy.ts`. `AUTH_MESSAGES` in `src/auth/authErrors.ts` works the same way. Page words can also live in `src/app/*-copy.ts`: `row-actions-copy.ts` names the icon buttons in list rows ("Delete <row>", #85); comment buttons add a short excerpt of the text the card shows (`COMMENT_ROW_NAMES.*(author, body)`, #89), including Accept, Pass and Reopen in the essay workbench (#140). `DISCUSSION_COPY` there holds the words for the workbench's Discussion list, which shows open general comments only; a resolved one sits in the settled fold (#200). `entry-limits.ts` holds the Common App limits (`CA_LIMITS`) for activities and honors, plus the "over the limit" note on each Profile row (#98). `src/lib/chat-copy.ts` holds the "Message {Name}" links and the Messages heading (#91); those links go through `studentChatPath()` to `/app/students/:wsId/chat`, the chat twin of `StudentEssayRedirect`. `src/lib/sat-copy.ts` holds `SAT_SECTION_LABELS`, the SAT section names people read ("Reading and Writing", "Math", never "EBRW"). The data keeps `section1` and `superscore.ebrw` (#125). `src/lib/essay-links.ts` builds `/app/essays/<id>#feedback` (`essayFeedbackPath`): Today's people action and the comment, suggestion and review notifications use it, and the essay page scrolls its Feedback panel into view and focuses the Feedback tab once per arrival (#135). `src/lib/feedback-copy.ts` holds `FEEDBACK_COPY`, the one word for essay feedback ("Feedback", never "notes" or "comments" for all kinds) and the Essays list labels; `PEOPLE_COMMENTS` takes its words from it. `src/lib/feedback.ts` holds the counts: `openFeedback` (open root threads on the open version that I can see, any kind) for the Essays list, the rail's Feedback badge and Today; `unreadFeedback` for the list's "New feedback" and the rail's Unread chip; `openVersionId` for which version an essay opens on (#136). `src/app/add-student-copy.ts` holds the Add a student dialog's words: `ADD_STUDENT_COPY.emailHelp` says Quad won't email the invited student (#139). The invite email is never returned to the join page: `get_counselor_invite_info` is granted to anon (000057). |
| `src/lib/brief.ts` | The Today brief for both roles: `composeBrief`, `composeCounselorBrief`, `seasonMarker`. Pure; words in `brief-copy.ts`. Every sentence it can return, the facts it asserts, where each fact is loaded and which sibling surface loads it another way: [today-sentences.md](today-sentences.md) (#130). Its inputs are all required; `null` means "not saved", never "not passed". |
| `src/lib/enrollment.ts` | The five enrollment to-dos added on commit, and the one rule for an open one, shared by Decisions and Today (#197). They are recognised by title. |
| `src/styles/` | `tokens.css` (design tokens; use the section 2 semantic names such as `--brand`, `--accent`, `--surface-card`, `--danger`, `--focus-ring`, not raw scales or the legacy `--moss`/`--paper` names; text uses `--text-muted` or darker, never `--ink-3`/`--stone-400`; white text sits on `--accent-fill`, not `--accent`, and warning words or numbers use `--warning-text`, per #107/#108), `base.css` (resets, `:focus-visible`, `.visually-hidden`, reduced motion), `ui.css` (`.btn*`, `.field*`, `.card`, `.chip*`, `.tabs`, `.seg`, `.empty`), `app.css` (page styles). The rules for the new look: [design-rules.md](design-rules.md) (#194). Buttons and fields follow them so far. Buttons (#203): sizes, colour and shadow come from the `--control-h-*` and `--btn-*` tokens, and a `.mk` block at the end of `tokens.css` holds the public website at the old look. Fields (#204): heights, edge and smallest text come from the `--field-*` tokens. A compact field sets its own `--field-h` (or uses `.select-sm`), never a `height`, so touch can still raise it to 44px. |
| `api/` | Vercel functions: `checkout.ts`, `portal.ts`, `webhook.ts` (Stripe), `billing/`. `_lib/auth.ts` `requireUser()` takes identity only from the caller's token. |
| `supabase/migrations/` | The database, one numbered file per change (see the `quad-migrations` skill). `supabase/data/` holds the school catalog CSV for `npm run seed`. |
| `tests/` | Playwright specs (`*.spec.ts`). See "Testing" below. |
| `public/`, `index.html`, `vercel.json` | Icons and manifest, the HTML shell and meta tags, security headers and rewrites. |

Not yours to change: `company/harness/`, `dashboard/`, `.github/`, `.claude/` (locked), and `.env*` files (never read,
print or name them in a command; specs load `.env.local` themselves).

## How the app is wired

- **Accounts and workspaces.** Every student owns one workspace. Others join it as members with a role. The database
  key and the word people see differ (`ROLE_LABELS` in `src/lib/permissions.ts`): `owner` is Student, `supporter`
  Parent, `advisor` Counselor, `teacher` Other, `viewer` Observer. Use the label in anything a person reads.
- **Permissions.** Each role has a level per module (`schools`, `planning`, `essays`, `profile`, `finance`,
  `decisions`, `docs`, `notes`): none, view, comment or edit. The database decides through `can_view`, `can_comment`,
  `can_edit` and `is_owner` in row-level security policies; `defaultPerm()` in `permissions.ts` mirrors it for the UI.
  The client hides things; only the policies protect them.
- **The 13+ record.** Email sign-up records it in `signup_attestations` (via `handle_new_user`); Google sign-up
  can't, so those accounts answer once at `/confirm-age` (`AgeConfirmPage.tsx`) and the answer goes in the
  insert-only `age_confirmations`. `age_confirmed()` reads both. `RequireAgeConfirmed` / `useAgeGate()`
  (`src/auth/ageGate.tsx`) hold `/app`, `/onboarding` and both invite pages until it is true. A stub that signs a
  user in must answer `rpc/age_confirmed` with `true`, and an `admin.createUser` user needs
  `user_metadata.age_attested: true`, or the screen under test is the step.
- **Joining.** Invite links (`/join/:token`, `invites` table, `src/lib/invites.ts`), short join codes
  (`create_invite_code`, `accept_invite_code`), counselor invites (`/counselor-invite/:token`). Essay share links
  (`/essay/:token`, `essay_shares`, `src/lib/shares.ts`) admit guests who are not members.
- **Caseload.** A counselor's cross-student views read RPCs, not whole tables (`src/lib/caseload.ts`, pure helpers in
  `caseload-signals.ts`): `caseload_summary` (one row per student, a single `next_deadline`) and
  `caseload_upcoming(p_days)` (#137: one row per open round, requirement or scholarship due in the window, plus each
  student's first item after it; security invoker, read in 1,000-row pages by `readAllPages`).
- **Data access.** Pages call Supabase straight from the browser with the signed-in user's token, so row-level
  security is the only guard. Server code (`api/`) is used only for Stripe; it uses the service key and must check the
  caller itself.
- **Billing.** Off during beta: `VITE_BILLING_LIVE`, `STUDENT_PLUS_FREE` and `requiresPlus()` (everything open).
  Copy about price must match `src/lib/billing-prices.ts`.

## Testing

Commands (from the repository root):

- `npm run build`: type check and production build. Every change must pass it.
- `npx playwright test tests/<name>.spec.ts --retries=0`: one spec. Playwright starts Vite on port 5199 itself
  (`playwright.config.ts`); `--retries=0` because the config retries once, which hides a first failure.
- The whole suite: eight shards, run one after another with the local backend, each as its own command (and its own
  background job). One command for all 1319 tests runs past the 30-min background limit, and four shards left one
  shard at 22.5 min (#172):

  ```
  with-local-db npx playwright test --shard=1/8 --retries=0 --reporter=line
  ```

  then `--shard=2/8`, … up to `--shard=8/8`. Together they run every test exactly once (Playwright splits by spec
  file). Add `--list` to see what a shard holds. Don't run two shards at the same time: they share Vite on 5199 and
  the local database. If a shard grows past 20 min, raise the count for everyone (`/10`) and update this line and
  the `quad-testing` skill. `npm run test:e2e` still runs the whole suite in one command, but that no longer fits a
  shift.

Kinds of spec on `main` today:

| Kind | Examples | Needs |
|---|---|---|
| Pure logic, imports `src/` | `urls`, `deadlines`, `tuition`, `uc`, `spellcheck`, `cost-basis`, `brief` | nothing |
| Rendered guest pages and source scans | `ai-claims`, `student-pay-claims`, `deletion-claims`, `essay-claims`, `student-tour-tabs`, `auth-mobile-brand` | the browser |
| Supabase stubbed in the browser with `page.route` | `onboarding-focus`, `a11y-form-errors`, `auth-errors`, `account-deletion-sweep` | the browser |
| Real backend (signs up users, service key) | any `*-db.spec.ts` (e.g. `app-landmarks-db`), plus others such as `e2e`, `data-export`, `essay-collab` | the local Supabase |

The local Supabase, when your role has `local-db`, answers on `127.0.0.1:54321` (API) and `54322` (Postgres), but
only through `with-local-db`. Your commands run in a sandbox whose `127.0.0.1` is its own, so without `with-local-db`
that port refuses the connection (curl gives `000`, Playwright `ECONNREFUSED`). A spec needs the backend when its
file name ends in `-db.spec.ts`, or it signs up users or uses the service key. List them with
`grep -lE "SERVICE_ROLE|createTestUser|54321" tests/*.spec.ts` (on 2026-12-20: every `-db` spec plus 15 others,
e.g. `e2e`, `data-export`, `invite-forgery`, `notes`). Run them like this:

- `with-local-db npx playwright test tests/<name>.spec.ts --retries=0`

For SQL-level checks without Supabase, `tests/db/run.sh tests/db/<test>.sql` starts a throwaway Postgres with a
Supabase stub, applies every migration, and runs that SQL test (add a migration file name as a second argument to
stop after it).

Check the backend first with `with-local-db curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:54321/auth/v1/health`
(`200` means it is up). When it is up, a backend spec failure is a real failure, not an environment gap. Open bugs
on those specs: #133 (parked; sign-in sometimes hangs or gets 429 on the local backend). The school catalog is
seeded automatically (below). The `quad-testing` skill says what to do when the backend doesn't answer.

The school catalog is seeded automatically for local runs. Playwright's `globalSetup` (`tests/global-setup.ts`, set in
`playwright.config.ts`) loads `supabase/data/schools_catalog_import.csv` into `schools_catalog` before any spec runs,
but only when the table is empty. It never clears or rewrites existing rows. It prints one `[catalog setup]` line, and
when the URL or service-role key is missing, or the backend doesn't answer, it says so and the run carries on.
`npm run seed` (`scripts/seed-catalog.mjs`) still clears and reloads the catalog by hand. Both read the CSV through
`scripts/catalog-records.mjs`.

### Dependency changes

In the employees' Bash sandbox, `package.json`, `package-lock.json`, `node_modules` and `node_modules/.bin` in the
working tree are mounted read-only (#47). `npm install` there fails with EROFS. So do the install, build and suite in
a copy under `$TMPDIR`, and have Playwright in the tree run against the copy's Vite. The procedure was first used end
to end on #41 (PR #44): build, the non-backend specs, and the essay backend specs on the bumped packages, all served
from the copy. The settings file is never read, copied or linked: Vite loads it from the tree through `envDir`.

a) Copy the branch (not `git worktree add`; `.git/worktrees` is read-only):

```
D=$TMPDIR/dep && rm -rf $D && mkdir -p $D && git archive HEAD | tar -x -C $D && cd $D
```

b) In the copy, edit `package.json`, then install, build and run the logic specs:

```
npm install --package-lock-only --no-audit --no-fund   # registry.npmjs.org is allowed
npm ci --no-audit --no-fund && npm run build && npm audit --omit=dev
cat > vite.copy.config.mjs <<'EOF'
import { mergeConfig } from 'vite'
import base from './vite.config.ts'
export default mergeConfig(base, { envDir: '/srv/company/work', server: { port: 5199, strictPort: true } })
EOF
```

If `npm install` fails ERESOLVE on an old peer pin, delete that package's `packages` entries in the copy's lock and run
it again (#41 did this for `@tiptap/*`). Trap: the sandbox's npm (10.9.9) drops the `libc` blocks from the
rolldown and lightningcss entries, even on a no-op install. Put them back from main's lock, exactly as they were,
before `npm ci`, then check with `git diff --no-index <main's lock> package-lock.json` that only the bumped
packages differ.

Then the whole suite, from the tree, against the copy's Vite. Run it all in ONE command, so the server lives as long
as the run. Playwright reuses the server on :5199 (`reuseExistingServer`):

```
timeout 590 with-local-db bash -c "cd $D && npx vite --config vite.copy.config.mjs >$D/vite.log 2>&1 & V=\$!;
  for i in \$(seq 1 40); do curl -sf http://127.0.0.1:5199/ >/dev/null && break; sleep 1; done;
  cd /srv/company/work && npx playwright test --workers=1 --retries=0; echo EXIT=\$?; kill \$V" > $TMPDIR/dep-run.log 2>&1
```

Don't stop the server with `pkill -f vite.copy`: that pattern matches the `bash -c` itself. To see that the copy's
packages were served, look for files in `$D/node_modules/.vite/deps/`. Pure-logic specs import `src/` and
`node_modules` from the tree, not the copy. For them, run `npx playwright test tests/<name>.spec.ts` inside `$D`.
That needs the CI placeholder `VITE_SUPABASE_*` values from `.github/workflows/ci.yml` on the command line.

c) Put the copy's final `package.json` and `package-lock.json` into the tree with the editor tools, unchanged (for a
large lock, Edit with `replace_all` for shared version strings works). Before committing, both must exit 0:

```
cmp $D/package.json package.json && cmp $D/package-lock.json package-lock.json
```

The committed lock must be byte-identical to the one the build and suite ran on. Never hand-edit the lock in the
tree, and never run `npm audit fix --force`. Paste the build, audit and suite output from the copy into the PR
summary, with the run script, so the tests check can rerun it as is.

d) CI (`ci.yml`) installs from the committed lock and runs `npm ci && npm run build` for Quad. It does **not** run
Quad's Playwright suite, so green CI doesn't replace step b.

## Known gaps (dated; remove each when it is fixed)

- 2026-12-14: in role sandboxes `scripts/` is read-only (`touch scripts/x` gives "Read-only file system"), and so
  are `package.json` and `package-lock.json`. Filed as #53. When `main` has changed any of them, `git merge
  origin/main` stops with "unable to create file scripts/…" and leaves files from `main` untracked in `src/` and
  `tests/`. After that every Playwright run in the tree fails in `globalSetup`, because `tests/global-setup.ts`
  imports `scripts/catalog-records.mjs`. The permanent fix, mounting these paths read-write, is a sandbox change
  that only the owner can make. Until then, use this workaround (proven on #45, job #733, and #50). Run it from the
  repository root on your branch, with a clean tree and no merge in progress. Shell variables don't carry over
  from one shell call to the next, so run each block as one call; each block sets the variables it uses:
  1. Merge in a clone in `$TMPDIR`. If it conflicts, resolve in the clone, then `git add` and `git commit` there.
     ```
     REPO=$(git rev-parse --show-toplevel); BR=$(git branch --show-current); OLD=$(git rev-parse HEAD)
     git clone -q "$REPO" "$TMPDIR/merge-main" && cd "$TMPDIR/merge-main" && git checkout -q "$BR"
     git fetch -q "$REPO" refs/remotes/origin/main && git merge --no-edit FETCH_HEAD
     ```
  2. Back in the repository root, bring the merge commit back, check out every changed path except the read-only
     ones, and remove files that `main` deleted:
     ```
     REPO=$(git rev-parse --show-toplevel); BR=$(git branch --show-current); OLD=$(git rev-parse HEAD)
     cd "$REPO" && git fetch -q "$TMPDIR/merge-main" "$BR" && NEW=$(git rev-parse FETCH_HEAD)
     git reset -q --soft "$NEW" && git read-tree "$NEW"
     git diff --name-only --diff-filter=d "$OLD" "$NEW" -- . ':!scripts' ':!package.json' ':!package-lock.json' | xargs -r git checkout "$NEW" --
     git diff --name-only --diff-filter=D "$OLD" "$NEW" -- . ':!scripts' ':!package.json' ':!package-lock.json' | xargs -r rm --
     git diff --name-only "$OLD" "$NEW" -- scripts package.json package-lock.json | xargs -r git update-index --skip-worktree
     git status --short
     ```
     The last command should list only the sandbox's placeholder dotfiles. Without `--skip-worktree`, `open_change`
     refuses with "commit first". Once #53 is fixed, undo it with `git update-index --no-skip-worktree <path>`.
  3. Run browser specs with a throwaway config that has no `globalSetup`. Build and logic specs work as usual:
     ```
     REPO=$(git rev-parse --show-toplevel)
     printf '%s\n' "import base from '$REPO/playwright.config.ts'" "export default { ...base, testDir: '$REPO/tests', globalSetup: undefined, webServer: { ...base.webServer, cwd: '$REPO' } }" > "$TMPDIR/pw-no-setup.config.mjs"
     npx playwright test -c "$TMPDIR/pw-no-setup.config.mjs" tests/<name>.spec.ts --retries=0
     ```
     Without `globalSetup` the catalog isn't seeded, so a backend spec that needs schools must run on a database
     that already has them.

  The committed tree is correct. Only the worktree copy of these paths is stale, so reviewers judge the commit
  (`git show`, `git diff origin/main...HEAD`), not the files on disk.
- Almost every migration on `main` predates the release tool's migration vetter and would be refused today. Don't
  copy their style (see the `quad-migrations` skill).
- 2026-12-14: `package.json`, `package-lock.json` and `node_modules` are read-only in the sandbox (#47). Build
  dependency changes in a copy ("Dependency changes" above).
