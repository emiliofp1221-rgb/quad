# Quad Company: owner's guide

This guide is for the owner and for any Claude chat he opens later to change the company. Employees can't edit it:
`company/harness/**` is owner-only (see `LOCKED_GLOBS` in `src/checks.ts`). Last updated 2026-12-11.

## What it is

Quad Company is about 20 AI employees that keep improving Quad, the college-application planner in this repo.

- **Where it runs.** GitHub Actions in the public repo `emiliofp1221-rgb/quad`, with free minutes because the repo is public.
- **Shifts.** Each employee works in shifts. A shift is one Agent SDK run (`shift.yml`), started by the dispatcher (`dispatch.yml`).
- **When it runs.** The dispatcher runs every 10 minutes and after every shift.
- **Billing.** The owner's Max plan. If that login fails, it falls back to the API credits (`ANTHROPIC_API_KEY`).
- **The company never asks the owner anything.**
- **The dashboard.** https://quad-control-room.vercel.app shows who is working, every work item's history, the decision log, the roles and the handbook. It is owner-only: the owner signs in, and access is enforced by RLS.

## Where everything lives

| What | Where | Who can change it |
|---|---|---|
| Job descriptions: one file per employee, with frontmatter for model, cadence, budgets and billing, plus the prompt | `company/roles/*.md` | The owner. The CEO and HR can too, with the office tools, billed to credits. |
| How work flows: stages, debates, required checks, release rules | `company/HANDBOOK.md` | Owner, CEO |
| Which checks a change needs, by path | `company/checks.json` | Owner only |
| The engine (dispatcher, shift runner, guards, office tools, notebook) | `company/harness/src` | Owner only |
| The dashboard | `dashboard/` (Vercel project `quad-control-room`, root `dashboard`) | Owner only |
| Workflows | `.github/workflows/` (`dispatch`, `shift`, `nightly`, `ci`, `outsiders`) | Owner only |
| The notebook: work items, jobs, shifts, reviews, messages, events, settings | Supabase project **quad-company**. Schema in `company/harness/sql/` | Engine; owner via the dashboard |
| The design and why it is built this way | `docs/company/2026-12-10-company-design.md`, `docs/superpowers/plans/2026-12-10-company-*.md` | |
| Every decision made on the owner's behalf on night one | `docs/company/2026-12-11-morning-summary.md` | |

## How to change things

Open a chat in `~/Quad` and ask for one of these:

- **Change what an employee does, or its model.** Edit its file in `company/roles/`. Choose models by task, not price. Use Fable sparingly: only the security reviewer and the architect have it.
- **Add or retire an employee.** Add or delete a role file. The dispatcher seeds the roster from these files on every run.
- **Change how work moves.** Edit `company/HANDBOOK.md`, and `company/checks.json` for which reviews a path needs.
- **How many work at once, the usage cap, pausing.**
  - Use the dashboard's controls.
  - Or edit the `settings` row: `max_concurrent` (6), `usage_cap` (0.5, half the Max plan's limits), `paused`.
  - The hard off switch is the repo variable `COMPANY_ENABLED=false`.
- **Read or write the notebook from a chat.**
  - There's no database password on the Mac, and the GitHub secret can't be read.
  - Instead, push a throwaway branch `w/probe-status`, made from current main. It holds a workflow that runs a small `company/harness/probe/status.ts` with `NOTEBOOK_URL`. Read the run log, then delete the branch.
  - The chat history of 2026-12-11 has examples.
- **Engine changes.** Run `npm test` in `company/harness` (about 780 tests) and `npm test` in `dashboard/`. Then push to `main`.
  - The `main` ruleset requires the `ci` check. The admin and the company's GitHub App (id 6160313) bypass it.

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

## Open items (2026-12-11)

- The `outsiders` workflow, which closes pull requests from forks, ended in `startup_failure` on the two pull requests opened in the new repo. Find out why.
- The browser roles' proxy-login fix (site watcher, user tester) is unverified.
- Retire `company/roles/hello.md`, the setup-day test role.
- The local branches `backup/pre-email-rewrite-*` on the Mac hold the old Gmail history. Never push them; delete them when no longer wanted.
- `~/Quad-repo-backup-2026-12-11/` holds a bundle of every branch and the old repo's settings from before the deletion.
