# Quad Company: owner's guide

This guide is for the owner and for any Claude chat opened later to change the company. Employees can't edit it:
it is part of the engine's owner-only core (`CORE_GLOBS` in `src/checks.ts`). Last updated 2026-12-17.

## What it is

Quad Company is 21 AI employees that keep improving Quad, the college-application planner in this repo.

- **Where it runs.** GitHub Actions in the public repo `emiliofp1221-rgb/quad`, with free minutes because the repo is public.
- **Shifts.** Each employee works in shifts. A shift is one Agent SDK run (`shift.yml`), started by the dispatcher (`dispatch.yml`).
- **When it runs.** The dispatcher runs after every shift, and a waker (`wake.yml`) starts it again at the next time it is needed, at least once an hour.
  - GitHub's own timer (every 10 minutes) is a bonus: it had never fired on this repo as of 2026-12-12.
  - Each waker also starts its own successor, so one failed run doesn't stop the chain. If the dashboard says the dispatcher last ran over an hour ago, run the **dispatch** workflow once by hand (Actions tab → dispatch → Run workflow); that restarts the chain.
  - The dispatcher also starts the nightly backup itself when the last one is over 25 hours old.
- **It never runs out of work.** When nothing is queued or running and the gate is open, the dispatcher starts an extra user-tester pass (student or counselor, whichever ran longest ago) instead of waiting for the weekly one. Added 2026-12-17.
  - It waits an hour after the last pass ends, and doubles that for each extra pass in a row that filed nothing, up to 8 hours.
  - Usage still stops at the cap (`usage_cap`, half the Max plan's limits): more work means the company reaches the cap more often, never past it.
- **Billing.** The owner's Max plan. If that login fails, it falls back to the API credits (`ANTHROPIC_API_KEY`).
- **The company never asks the owner anything.**
- **The dashboard.** https://quad-control-room.vercel.app is the owner's control room. It is owner-only: the owner signs in, and access is enforced by RLS. See "The dashboard" below.

## Where everything lives

| What | Where | Who can change it |
|---|---|---|
| Job descriptions: one file per employee, with frontmatter for model, cadence, budgets and billing, plus the prompt | `company/roles/*.md` | The owner. The CEO and HR can too, with the office tools, billed to credits. |
| How work flows: stages, debates, required checks, release rules | `company/HANDBOOK.md` | Owner, CEO |
| Which checks a change needs, by path | `company/checks.json` | Owner only |
| The engine (dispatcher, shift runner, guards, office tools, notebook) | `company/harness/src` | Owner only |
| The dashboard | `dashboard/` (Vercel project `quad-control-room`, root `dashboard`) | Owner only |
| Workflows | `.github/workflows/`: `dispatch` (also closes pull requests from forks), `shift`, `wake`, `nightly`, `metrics`, `ci` | Owner only |
| Skills employees load on demand: how we test, write migrations, review, pitch | `.claude/skills/quad-*/SKILL.md` | Owner only |
| The map of Quad's code, for employees | `docs/quad/field-guide.md` | Employees keep it current; the build steward checks it weekly |
| The notebook: work items, jobs, shifts, reviews, messages, events, settings | Supabase project **quad-company**. Schema in `company/harness/sql/` | Engine; owner via the dashboard |
| The design and why it is built this way | `docs/company/2026-12-10-company-design.md`, `docs/superpowers/plans/2026-12-10-company-*.md` | |
| Every decision made on the owner's behalf on night one | `docs/company/2026-12-11-morning-summary.md` | |

## The engine lane: the company fixes its own engine

Added 2026-12-17, so the company stops waiting on the owner for engine bugs.

- **Routing.** An engine bug is routed to the **mechanic** (`company/roles/mechanic.md`, Opus) with the `route_to_engine` office tool, instead of being parked. The product manager, the architect, the CEO and the chief of staff can route.
- **What the mechanic may change.** Only the engine's non-core files: `ENGINE_GLOBS` minus `CORE_GLOBS` in `src/checks.ts`.
  - **Core, owner-only for good:** every entry point a workflow runs with secrets (`cli`, `dispatch`, `nightly`) and the tools, jobs and roles they hand out (`actions`, `office`, `jobs`, `roles`, `enginejobs`); the guards, sandbox and isolation, `github.ts`, `shift.ts`, `checks.ts`, `release.ts`, migrations and database code, the governor and boost, the watchdog, their tests and `test/helpers.ts`, `sql/`, `scripts/`, `package.json` and its lock, and the build and test config. Also `.github/`, `dashboard/` and `company/checks.json`.
  - **Where it's enforced:** the hard line is `open_change`, saving a shift's work, and the release, which refuse any engine change outside the non-core files. The guards' engine policy, used only on the mechanic's engine shifts, is advisory: a shell glob gets past it, and the release check still catches the result.
  - **Accepted risk (owner's decision, 2026-12-17):** the files left open (`briefing.ts`, `events.ts`, `types.ts`, `signals/*`, `credits/*` and the non-core tests) are loaded by the shift process, which holds every secret. A change to them is gated only by the four reviewers and CI, not by isolation. The airtight fix would run that code in a separate process without secrets. The alternative was a diagnosis-only lane where every engine file is core.
- **Checks.** Every engine change owes code review, security (Fable), CEO approval, and a new `engine` check owned by the architect (Fable). CI must pass too; the engine's whole suite runs there.
- **Watchdog.** `src/watchdog.ts` (core) runs in `dispatch.yml` after every dispatch, even a failed one, and uses only core code. It runs as its own job, from a fresh checkout of main. For 48 hours after an engine release it watches for six failed dispatch runs in a row (an hour), or a breaker pause over crashed shifts. A pause for a token or an outage doesn't count, and neither does your own pause. If either happens it reverts the release on main, lifts the breaker's pause, and sends the item back to the mechanic.
- **Still the owner's:** anything in the core. The mechanic posts which core file a fix needs, and the item stays parked.

## How to change things

Open a chat in `~/Quad` and ask for one of these:

- **Change what an employee does, or its model.** Edit its file in `company/roles/`. Choose models by task, not price. Use Fable sparingly: only the security reviewer and the architect have it.
- **Add or retire an employee.** Add or delete a role file. The dispatcher seeds the roster when the role files change.
- **Change how work moves.** Edit `company/HANDBOOK.md`, and `company/checks.json` for which reviews a path needs.
- **How many work at once, the usage cap, pausing.**
  - Use the dashboard's controls.
  - Or edit the `settings` row: `max_concurrent` (6), `usage_cap` (0.5, half the Max plan's limits), `paused`.
  - The hard off switch is the repo variable `COMPANY_ENABLED=false`.
- **Read or write the notebook from a chat.**
  - There's no database password on the Mac, and the GitHub secret can't be read.
  - Instead, push a throwaway branch `w/probe-status`, made from current main. It holds a workflow that runs a small `company/harness/probe/status.ts` with `NOTEBOOK_URL`. Read the run log, then delete the branch.
  - The chat history of 2026-12-11 has examples.
- **Engine changes.** Run `npm test` in `company/harness` (about 930 tests) and `npm test` in `dashboard/`. Then push to `main`.
  - **If `sql/schema.sql` or `sql/supabase.sql` changed, apply them to the notebook BEFORE the push.** New engine code on an old notebook fails every shift; an old engine on a new notebook is fine. From `company/harness`: `psql "$NOTEBOOK_URL" -1 -v ON_ERROR_STOP=1 -v owner_email="<owner email>" -f sql/schema.sql -f sql/supabase.sql`. Both files are safe to run again.
  - The `main` ruleset requires the `ci` check. The admin and the company's GitHub App (id 6160313) bypass it.

## The dashboard

One page, top to bottom: the status line (running or paused, when the dispatcher last ran, billing, shifts running, usage against the cap), **Needs you**, **Since you last looked**, who is working now, the last 24 hours of shifts, the pipeline, what is queued next, cost, the engine controls, a live log, and **Tell the company**.

- **Tell the company** files an idea or a bug. It is debated or triaged like anyone's, weighed on its merits, and nobody asks anything back. The dispatcher starts the debate or triage on its next run.
- **On an item's page**, "Your say" posts a note to that item (employees see it in their briefing under "From the owner"), and "Do this next" moves the item's waiting work just behind releases, checks and fixes.
- **On the Company page**: the focus line (one sentence the company leans towards; it never overrides the handbook or a check) and "Run now" beside each routine.
- **Engine controls**: usage cap, boost, shifts at once (1–10), and pause, which asks first.
- **Cost** is what the same work would cost at list prices; on the plan it costs nothing extra.
- Everything the owner can do is one of these notebook functions, each checked as owner-only: `set_paused`, `set_usage_cap`, `set_boost`, `clear_boost`, `set_max_concurrent`, `set_focus`, `owner_file`, `owner_post`, `owner_run_routine`, `owner_do_next`, plus the read-only `usage_report` and `cost_report`.
- To look at it with sample data: `npm run dev` in `dashboard/`, then open `/preview.html`.

## How work moves now (changed 2026-12-12)

- **Debate panel fits the pitch.** Devil's advocate and product manager always; the architect unless it is small; the designer when it changes something people see; counsel when it touches data.
- **A bug is approved and planned in one product-manager shift.**
- **A fix waits until every review of the item has finished**, so reviews are not thrown away mid-run.
- **Review history is kept across fix rounds**, and a re-review starts from what changed since the last one, then judges the whole change.
- **Releases run in the engine with no AI shift.** The release manager is called (`release-review`) only when the engine could not finish one, or for an undo.
- **Look-backs** show at the top of the builder's next briefing; one still owed after a week gets its own shift.
- **Unfinished work is saved.** When a build or fix shift runs out of turns or time, its commits are pushed to the item's branch and the next shift continues from them. Uncommitted edits are still lost, and the note says so.
- **Small jobs have smaller limits**: debate 15 turns / 150k tokens, look-back 10 / 100k, release-review 20 / 200k.
- **Idle routines are skipped**: the CEO's daily decisions when nothing is in debate, the daily summary when nothing happened.
- **Stuck items get one alert, not an hourly retry**: a review job that failed, CI not passing, releases paused, a dependency not released, a release the release manager already looked at.
- **Fable shifts start only when the whole job fits in the day's Fable share.**

## Signals and the API credits

- **Uptime.** Every dispatcher run checks that the live site answers and keeps 30 days of results. The site watcher sees the summary.
- **Numbers per release.** After each app change lands on main, the `metrics` workflow records bundle sizes and Lighthouse scores for the home and login pages. If it fails, only that release's numbers are missing.
- **Dependency advisories.** Each night `npm audit` lists known problems in the app's dependencies, for the security reviewer and the build steward.
- **API credits** (the plan's monthly credits, through `ANTHROPIC_API_KEY`): up to $30 a month, changeable with the repo variable `CREDITS_MONTHLY_BUDGET_USD`. Every call and its cost is in the `credits_ledger` table. They pay for two nightly jobs:
  - notes on possible duplicate bugs and ideas, for the product manager to decide (nothing is closed automatically);
  - a weekly plain-language digest for the owner, under 250 words, with numbers computed by the engine.
- If the digest or the duplicate notes stop, the nightly run's log says why in one line each (key refused, budget spent, table missing).

## Working from the cloud (claude.ai/code)

The owner can change the company from any browser, with no Mac needed.

- **Start:** open claude.ai/code, choose the **Quad** environment and the `emiliofp1221-rgb/quad` repository. Start with: "Read `company/harness/OWNER-GUIDE.md` first."
- **Install before testing:** run `npm ci` in `company/harness` and in `dashboard/`. Then use `npm test` in each, as for engine changes.
- **How a change lands:**
  - The cloud session pushes its own branch and opens a pull request.
  - The `ci` check runs on it.
  - When it's green, the owner presses **Merge** on GitHub. That's safe now: "Keep my email addresses private" is on, so GitHub-made merges use the noreply address.
  - Owner PRs don't go through the company's reviews. The employees only review their own work items.
- **Reading the notebook from the cloud:** the probe branch works only if the session may push a branch named `w/probe-status`. If it can't, ask from a chat on the Mac.
- **Where the Mac only helps:**
  - Saving secrets.
  - Memory: a cloud session doesn't have the Mac's memory files. This guide and the git history are its memory.

## Secrets and settings (repo → Settings → Secrets and variables → Actions)

Secrets:

- `CLAUDE_CODE_OAUTH_TOKEN`
- `ANTHROPIC_API_KEY`
- `GH_APP_ID`
- `GH_APP_PRIVATE_KEY`
- `NOTEBOOK_URL`
- `QUAD_DB_URL`

Variables:

- `COMPANY_ENABLED`
- `CODE_MODE`
- `LIVE_URL`
- `NOTEBOOK_POOLER_HOST`
- `QUAD_POOLER_HOST`

Saving secrets that worked on this Mac:

- **Long tokens wrap in the terminal**, and pasting into `gh secret set` only keeps the first line.
- **Copy with the regular Terminal app.** This app's built-in terminal can't copy or paste.
- **Save from the clipboard** with `pbpaste | tr -d ' \r\n' | gh secret set NAME -R emiliofp1221-rgb/quad`.
- **The Claude token expires after a year.** Renew it with `claude setup-token`.

## Ground rules

- **Never commit or print secrets.** Employees get only Claude's login token; the guards keep every other secret away from them.
- **Never commit with the owner's personal email.** Commits use the GitHub noreply address.
  - Don't merge with the owner's account through GitHub's API or buttons. That is how the Gmail leaked on day one.
  - The account's "Keep my email addresses private" setting is on now.
- **Commit trailer:** `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## History

**2026-12-10.** Designed and built:

- the engine, with about 780 tests
- 21 roles
- the handbook
- the dashboard

**2026-12-11, night.** Launched at 03:31Z. Fixes that night:

- Supabase's direct host is IPv6-only, so the engine rewrites it to the session pooler.
- The runner's toolcache could be written by the worker; it was locked down.
- Login secrets are now trimmed before use.
- The browser roles got the sandbox proxy's login.
- The dashboard was expanded (item, employee, history and company pages).

**2026-12-11, day.**

- **The JSON bug.** postgres.js JSON-encoded jsonb parameters a second time. Briefings crashed (67 shifts failed from 06:23Z) and no events were recorded. Fixed in `src/db.ts` (`jsonParam`) and the stored rows repaired.
- **The token.** The new Claude token had been saved cut short, because a wrapped line was pasted; it was re-saved whole.
- **Out of minutes.** The private repo ran out of free Actions minutes at 15:37Z.
- **First merge.** The company merged its first change to Quad: item #1, a marketing-copy fix.
- **The repo was recreated, about 17:35Z.** A GitHub-made squash merge carried the owner's Gmail. GitHub kept serving that commit through PR #1 even after the history was rewritten. The repo was deleted and recreated from the clean history, with the same name and branches.
  - All six secrets were saved again, and the bot and Vercel were reconnected.
  - The repo was made public, with secret scanning and push protection, approval for outsiders' workflows, and the `main` ruleset.
  - The company went back to 6 at a time on the Max plan.
  - Later that day: setup cut from about 10 minutes to about 2 (the toolcache scan), the test database's service role key given to Quad's tests, job aging so checks can't starve routines, the CEO called as soon as a debate finishes. Briefly 10 shifts at a time, then back to 6 with the cap back at 50%.
- **PR numbers restarted in the new repo.** Item #2 is PR #1, item #3 is PR #2, and item #1's old PR #2 was cleared from the notebook. Old PR numbers in the notebook's messages refer to the deleted repo.

**2026-12-12.** The company upgrade (one branch, `company-upgrade`):

- **Repairs.** The waker, fixes waiting for reviews, no more hourly retry loops, unfinished work saved, the stuck-branch checkout, per-job limits, a recorded review counting as a finished job, one summary line per shift in the log, the flaky sandbox test split up.
- **`outsiders` explained and replaced.** GitHub blocks `pull_request_target` on public repos by default, so every run ended in `startup_failure`. Fork pull requests are now closed by a job inside `dispatch`. Don't add an Actions policy to allow that trigger.
- **Fewer shifts per item**: see "How work moves now".
- **The idea box and the technical dashboard**: see "The dashboard".
- **Eight skills, the field guide, every role revised, the build steward hired (Sonnet, Sundays), `hello` retired.** The product manager got a monthly outcomes review.
- **Signals and credits jobs**: see "Signals and the API credits".
- **Locked for employees**: any `.claude` folder at any depth, and `CLAUDE.md` files.

**2026-12-14.** Nothing had been released since 2026-12-12 23:08Z:

- **Cause.** Vercel's free plan allows 100 deploys a day across all projects. It refused the deploy of #48's merge and never retries one. The engine paused releases until that deploy appeared, and with releases paused no new merge could start another, so the pause could not end.
- **What used the limit (95 deploys in the 24 hours before).** 45 were work branches, cancelled by Quad's ignored build step but counted all the same. 50 were pushes to main: each one deploys both Quad and the dashboard.
- **Fixes.** `vercel.json` and `dashboard/vercel.json` turn off deploys for `w/**` branches. When a re-check still finds no deploy, the engine pushes an empty commit to main ("Deploy … again"), which makes Vercel try again.
- **Two more gaps found once releases ran again.** A finished release now calls the dispatcher, so the next one starts at once instead of waiting up to 25 minutes. And a change that conflicts with main goes back to its builder as a fix job: before, the release manager only left a note, and the item waited for ever (#5 did, from 2026-12-12).
- **Left as is.** Every push to main still makes two deploys, so about 50 pushes a day is the most the free plan takes. An ignored build step for the dashboard would not help: Vercel counts cancelled builds.
- **If releases ever look stuck**, open main's newest commit on GitHub and read its Vercel status.

**2026-12-15.** The company went quiet: the waker and dispatcher ran every hour, the gate was open, but no job was queued, so no shift started.

- **Cause.** Six items (#5, #12, #15, #21, #23, #37) waited on someone else's move. Employees and the chief of staff posted notes asking for it, but a post starts nobody's shift. The hourly sweep only nudged items in build, plan or design, and it repeated the same job each day (#21 got an engineer every day who found nothing to do). Items in checks with a blocking review and no fix queued, or a closed PR, got nothing at all.
- **Fixes.**
  - New office tool `hand_off` (everyone): queues a job for a role or one employee on an item, with what they must do. The item's own builder gets a fix job; anyone else a `hand-off` job. At most three hand-offs per item a day.
  - New office tool `withdraw` (product manager, CEO): takes work that is already done, or not worth finishing, off the board. It drops its queued jobs, closes its PR and logs the decision.
  - The sweep sends an item idle for a day to the chief of staff (`unstick` job) when the day's nudge already failed to move it, or when it sits in checks with a blocking review and no fix, a failed review job, or a closed PR. Waits for CI, releases or other work it depends on are not stalls. After two unsticks in three days, the owner gets one alert instead.
  - The closed-PR alert is sent once, not every hour.
- **Unstuck by hand the same day.** One job queued per item: PM to verify and withdraw #5, QA to re-run tests on #12 and counsel to answer the CEO on #12, engineer-1 on #15 and #37, the architect to decide #23. #21 waits for #12.
- **If the company looks idle again**, check the dashboard's queue first. An empty queue with open items in build or checks means they are waiting on someone; the chief of staff's next unstick job should move them within a day.

## Open items (2026-12-12)

- **Proven only on GitHub, not yet seen working:** the waker chain (`wake.yml` starting `dispatch` with the workflow's own token), the local test database inside the command sandbox (`with-local-db`; an alert "The local test database could not be reached…" means it isn't working), and the `metrics` workflow. Watch the first runs.
- **No route for data fixes.** Both migration vetters refuse statements that change existing rows, so PR #17 (item #23) and PR #10 (item #15) cannot ship as written. Rework them to fit, or add an owner-run data-fix step.
- The browser roles' proxy-login fix (site watcher, user tester) is unverified.
- Not done, on purpose: moving the role text out of the system prompt and changing effort levels (savings unproven; measure first), reviewer drills, prompt trials, faster clones.
- The signals tables are not in the nightly backup.
- The local branches `backup/pre-email-rewrite-*` on the Mac hold the old Gmail history. Never push them; delete them when no longer wanted.
- `~/Quad-repo-backup-2026-12-11/` holds a bundle of every branch and the old repo's settings from before the deletion.
