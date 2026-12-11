# Quad Company: technical design

Date: 2026-12-10. Status: draft for the owner's review.

How the work is organised is in [`company/HANDBOOK.md`](../../company/HANDBOOK.md). This document covers the machinery that runs it.

## 1. Goal and constraints

A company of about 20 AI employees that keeps improving Quad with **no involvement from the owner, potentially for years**, and a dashboard where the owner can see at any moment who is working and on what.

Constraints the owner set:

- **Money:** costs $0 beyond the owner's existing Claude Max plan. Free tiers only.
- **Models:** each role gets the model that fits the job. Tokens are saved by working efficiently, never by downgrading models.
- **Usage:** the company uses at most about **50%** of the owner's plan limits.
- **Authentication:** the Agent SDK authenticates with the owner's subscription token (`CLAUDE_CODE_OAUTH_TOKEN`). The fallback is the Max plan's $100/month API credits (`ANTHROPIC_API_KEY`). HR's role rewrites always use the credits.
- **Separate employees:** each employee runs as its own program on its own machine, not as subagents in one chat.
- **Hosting:** the repo will be **public**, so GitHub Actions minutes are free.
- **Locked engine:** the company may rewrite its roles but not its own engine.

## 2. The pieces

```
GitHub (public repo emiliofp1221-rgb/quad)
  ├─ Quad's code (src/, api/, supabase/, tests/)
  ├─ company/            handbook, roles, check rules  ← the company may edit (via the normal process)
  ├─ company/harness/    the engine                    ← locked
  ├─ dashboard/          the owner's dashboard app      ← locked
  └─ .github/workflows/  dispatcher, shifts, nightly, CI ← locked
        │ each shift runs on a fresh 4-CPU / 16 GB GitHub machine
        ▼
Supabase project "quad-company" (private): the notebook
  work items, messages, reviews, decisions, shifts, live events, usage, notebooks
        │ live updates (Realtime)
        ▼
Vercel project "quad-company-dashboard": Control room dashboard (owner sign-in only)

Separately, unchanged: Vercel project "quad" (the live site) + Supabase project for Quad's app data.
```

**The notebook gets its own Supabase project**, not a schema inside Quad's database. Employees hold full access to Quad's database to build it, so one bad migration or reset there must not be able to wipe the company's history. Both free Supabase slots are currently in use (Quad, plus the retired `colabrative-college-app`), so setup day needs the owner's OK to delete the retired one. If he declines, the fallback is Turso's free tier, with the dashboard polling every 5 seconds instead of updating live.

## 3. Employees and roles

There is one file per role in `company/roles/<id>.md`: YAML frontmatter followed by the job description (the prompt).

```yaml
id: code-reviewer
title: Code reviewer
team: review-board
model: opus             # fable | opus | sonnet | haiku; fable only for security-reviewer and architect
max_turns: 60
shift_token_budget: 400000
billing: subscription   # subscription | credits
owns_checks: [code-review]
needs: []               # browser | local-db, set up on the shift's machine
routines: []            # e.g. { name: audit, every: "monthly 3 15:00", activity_days: 30 }; times are UTC
```

A role's office tools come from its id (`office.ts`), not from the file, and every role gets the same built-in tools. A role with no routines works only on the jobs the engine hands it. Cadences are `daily HH:MM`, `weekly <day> HH:MM` or `monthly <1-28> HH:MM`; the handbook's quarterly audits run monthly, each month on the area audited longest ago. The job description is at most 450 words (`company/harness/test/roster.test.ts`).

Starting models, chosen for the job:

| Model | Roles |
|---|---|
| **Fable** (used sparingly) | Security reviewer and architect only. Both run only when needed: security when a change touches sign-in, data or permissions; the architect only for medium or large work. |
| **Opus** | CEO, chief of staff, product manager, user researcher, product designer, design critic, copywriter, accessibility reviewer, engineers, code reviewer, devil's advocate, user tester, counsel, claims checker, release manager, HR lead |
| **Sonnet** | QA tester, site watcher |

**Fable is used sparingly.** Fable burns through usage much faster than the other models, so the governor gives it a separate daily cap (a small share of the company's budget). Once the cap is reached, Fable roles wait for the next day instead of switching to another model. The CEO can't move more roles to Fable. That change is reserved for the owner, like the engine itself.

Sonnet goes to QA and the site watcher because their work is mostly running tests and reading the output. The CEO can change any role's model.

**Role changes** follow the normal process:

1. The HR lead pitches the change.
2. The CEO decides.
3. The change ships as a pull request touching `company/roles/` and passes the "company setup" checks.

The harness validates every role file against the schema at load time, including the rule that only the security reviewer and the architect may use Fable. A role file that fails validation is ignored and the owner gets an alert. Two deviations: it is not filed as a bug, and no previous version is kept. Instead, the locked CI test `roleProblems` refuses a roster that lacks a role the engine needs, or whose check owners don't list their checks. A merge that would leave the company unable to repair itself can't pass CI (final review I10, M9).

## 4. The engine (`company/harness/`)

TypeScript on Node 22, using `@anthropic-ai/claude-agent-sdk`, `@supabase/supabase-js` and `zod`.

| File | Job |
|---|---|
| `dispatch.ts` | Runs every 10 minutes. Decides which shifts to start next and launches them as `company-shift` workflow runs. Contains no AI. |
| `shift.ts` | Runs one employee's shift: builds its context, runs one SDK `query()`, records everything. |
| `office.ts` | The in-process MCP server of company tools (section 5). |
| `checks.ts` | Works out which checks a change owes from `company/checks.json` (the table in handbook §6), and whether they have passed. |
| `governor.ts` | Usage cap, pause and resume, switching between the subscription and API credits. |
| `guards.ts` | PreToolUse hooks that block forbidden actions (section 8). |
| `events.ts` | Turns the SDK message stream into notebook `events` rows, batched every 2 seconds. |
| `schema.sql` | The notebook's tables and access rules. |

### 4.1 A shift, step by step

1. The workflow starts on a fresh machine with the repo checked out. It runs `npm ci`, plus `npx playwright install` and the local Supabase only for roles that need them.
2. `shift.ts` loads the role file and calls `office.next_job` internally. This builds a short briefing in one go: the role prompt, the handbook, the employee's notebook (trimmed to 2,000 words), the work item and its thread, and only the files and diffs that matter.
3. It runs `query()` with these options:
   - `systemPrompt`: the `claude_code` preset, with the role prompt appended
   - `model`: from the role file
   - `cwd`: the checkout
   - `settingSources: ["project"]`
   - `permissionMode: "bypassPermissions"`
   - `hooks`: the guards from section 8
   - `mcpServers: { office }`
   - `maxTurns`: from the role file
4. Every message is streamed to `events`: tool name, target file or command, and the status line the employee sets. Tokens and cost are taken from `result.modelUsage`.
5. The shift ends when any of these happens:
   - the employee calls `office.end_shift` with a summary and next steps, which go to its notebook
   - `maxTurns` is reached
   - the token budget is reached
   - there have been 15 minutes with no progress (no commits, messages or work-item updates)
   - the 5-hour hard stop is hit (GitHub allows 6 hours)
6. Anything left unfinished is handed back to the queue with a note.

**Code Mode experiment.** The first build milestone tries setting `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` in the shift's environment. The docs only promise it for interactive terminals. If it takes effect headless, every employee gets it. If not, the office tools give similar savings by design (section 5).

### 4.2 Scheduling

- **The dispatcher picks shifts in this order:**
  1. Released changes whose live-site check is still due
  2. Owed checks on changes that are ready for review
  3. Changes sent back to their builder
  4. Debates waiting for a reply
  5. Approved work, in the product manager's order
  6. Scheduled routines (handbook §8)
- **Concurrency:** at most 6 shifts at once and at most 1 per employee. Deviation: "at most 2 builders on the same area" is not implemented; `max_concurrent` approximates it (M9).
- **Headroom:** another shift starts only while the highest usage window, plus the learned share per shift (`settings.shift_util_estimate`, starting at 0.05) for each running shift, stays under the cap. A running shift is stopped (`gated`) and requeued for the reset as soon as any window reaches the cap. The 50% is a promise, not a starting condition (C1).
- **Deviation (M9):** site-watcher look-backs are queued at the routine priority, not first.
- **When nothing is due,** nothing runs, and an idle company costs nothing.
- **Triggers:** shifts can also start immediately through `workflow_dispatch` whenever an office tool hands someone work, so a review starts minutes after a pull request opens instead of waiting for the next tick.

## 5. Office tools (what employees can do)

Each tool bundles several steps into one call and returns a short result. This is the main way the design saves tokens, the same idea as Code Mode.

| Tool | Who | Does |
|---|---|---|
| `next_job` | all | One call that returns the whole briefing for the shift |
| `set_status` | all | The one-line "doing right now" text shown on the dashboard |
| `post` / `read_thread` | all | Messages on a work item's thread or a debate |
| `file_idea` | all | Creates an idea and its pitch |
| `argue` | debate participants | Adds a position to a debate (round-limited) |
| `decide` | CEO (+ PM for bug fixes) | Approve, reject or park, with a reason; writes the decision log |
| `write_plan` / `write_design` | PM, architect / designer | Attach the plan or design to a work item |
| `open_change` | engineers | Pushes the branch, opens the pull request, computes owed checks, hands them out |
| `submit_review` | check owners | Pass or block with findings. Tied to the exact commit it judged; any new commit makes it stale. |
| `contest` | builder | Sends a blocking finding to the devil's advocate |
| `release` | release manager | Refuses unless every owed check passed on the current commit and CI is green. Then merges, applies migrations, runs the live-site check, and reverts on failure. |
| `propose_role_change` | HR lead | Opens a pull request touching `company/roles/` (billed to credits) |
| `write_notebook` / `end_shift` | all | Notes for the next shift, and the shift summary |

GitHub work (branches, pull requests, comments) goes through the GitHub App token (section 8), using the `gh` CLI inside the tools, so employees never handle the token themselves.

## 6. The notebook (Supabase "quad-company")

| Table | Holds |
|---|---|
| `employees` | id, role, model, state (working / waiting / queued / off), current work item, status line, shift started |
| `work_items` | ideas, bugs, changes: stage (idea → pitch → debate → decided → plan → design → build → checks → released / rejected / parked), owner, size, PR number, plan, design |
| `messages` | threads per work item, debates, company-wide notes |
| `reviews` | check, reviewer, verdict, findings, commit it applies to |
| `decisions` | what, who, why, when |
| `shifts` | employee, work item, start, end, turns, tokens by model, cost-equivalent, outcome |
| `events` | live activity: shift, time, kind, tool, target, text. Older than 30 days → compressed into daily summaries. |
| `usage` | latest `rate_limit_event` per window. Deviation (M9): there is no weekly token tally table; daily totals come from `shifts` and `daily_summaries`. |
| `notebooks` | per-employee notes |
| `settings` | `paused` (the dashboard's pause button), usage cap, concurrency |

**Access rules:**
- Only the harness's service key can write.
- The owner's account can read everything. Its only writes are four owner-checked functions: `set_paused` (which also clears `paused_reason`), `set_usage_cap` (10–90%), `set_boost` (50–90% until the next weekly reset, as the CLI's `boost`) and `clear_boost`. `usage_report()` sums tokens under the same read rule.
- Nobody else can read anything, which matters because the dashboard's public key is visible in a public repo.

**Backups:** a nightly job exports every table, as paged NDJSON (events by day, growing tables by month), to a separate private repo, `quad-company-backups`. Before every release that applies a migration, production's `public` schema and data are dumped there too. It can't go in this repo, which will be public, or in `quad-archive`, which is locked read-only.

## 7. Dashboard (design B, "Control room")

- **What it is:** a small Vite + React app in `dashboard/`, deployed as its own free Vercel project.
- **Sign-in:** an email sign-in link, accepted only for the owner's address.
- **Updates:** live, through Supabase Realtime on `employees`, `events`, `work_items`, `reviews` and `usage`.
- **Views:**
  - the headline numbers
  - the "everyone right now" table
  - the checks for each change in review
  - the idea board
  - a click-through timeline per employee
  - the decision log
  - usage by employee, task and day
  - the controls: pause and resume, the usage cap, and a boost until the weekly reset
  - banners when the company paused itself (`paused_reason`) or releases are paused (`releases_paused`)
- **Names:** role titles, teams and models come from `company/roles/*.md` when the dashboard builds; the notebook keeps only role ids.

The look follows the approved mock-up: https://claude.ai/artifact/4NaUFm4hMhLVXApeoZwf9R (board B).

## 8. Safety rules enforced by the engine (not by prompts)

| Risk | Protection |
|---|---|
| An employee edits the engine, workflows or dashboard | `guards.ts` denies writes to those paths. The GitHub App has no `workflows` permission, so GitHub itself rejects workflow changes. `release` refuses pull requests touching locked paths. |
| Merging without checks | Only `release` can merge, and it checks every owed review against the current commit. Branch protection on `main` requires CI to be green. `gh pr merge` is denied in the guards. |
| A secret leaks into the public repo | Secrets live only in GitHub Actions secrets and are masked in logs. The guards deny commands that print the environment or read secret files. A pre-push secret scan runs in `open_change`. GitHub's push protection and secret scanning are on. |
| Strangers steering employees (public repo) | Issues and Discussions off. Pull requests from forks get no secrets and are closed automatically. Employees act only on work items in the notebook, never on text from GitHub comments by anyone but the company's App. |
| Runaway spending | Per-shift token budget, the no-progress cutoff, the 50% usage cap, and the pause button. |
| A bad release | The live-site check after every release, with an automatic revert. Migrations are additive-only: a text vetter and a semantic sandbox on a copy of main's schema. There is one migration file per change, newer than main's. Production is dumped before it is applied. A deploy that can't be observed, or an outage of the previous deploy too, pauses releases instead of reverting. |
| A release that bypasses `release` | `release` is the only path to production **only if** Vercel's preview builds of `w/*` branches can't reach production secrets, and Supabase's GitHub integration and Branching are off. These are setup-day settings, checked with a probe (C2, setup-day checklist). |
| A dependency or fetched page steals the Claude token | The employee's own Bash commands run in Claude Code's sandbox (bubblewrap): their own PID namespace, the auth variables denied, and network limited to the npm registry, the live site and localhost. The API credits have a spend limit (I8). |

**GitHub App ("Quad Company bot"):**
- **Permissions:** contents, pull requests, checks and actions (read/write); deployments and metadata (read). Actions access is what lets it start shifts right away. It has no workflows or administration permission, and it's installed on `quad` and `quad-company-backups` only. Every token the engine mints is scoped to one repository and to the permissions it uses there.
- **Why an App:** its key doesn't expire, unlike personal tokens, which matters for running for years.

## 9. Testing Quad without touching the live database

QA and engineers test against a **throwaway local Supabase** started inside the shift machine (`supabase start` plus every migration, then deleted when the shift ends). The tests always run on a clean database, and no test account ever touches the live site. The release manager's live-site check is read-only: it loads pages and checks for errors.

## 10. Running for years

| What could stop the company | What happens |
|---|---|
| The subscription token expires (one-year life) | Shifts switch to the API credits automatically, and the dashboard shows a banner. Renewing takes one command. |
| Usage limits reached | Running shifts stop at the owner's cap, not only at the hard limit, and resume at the reset time from `rate_limit_event`. |
| A shift crashes or the machine dies | The dispatcher finds shifts with no heartbeat for 20 minutes, marks them interrupted and re-queues the work. A job whose runner never started a shift gets 45 minutes. |
| GitHub, the API or the runner has an outage | Failures before the first turn, API server errors and setup errors are `infra`: retried with backoff from 10 minutes to 6 hours, costing no attempt. A breaker pauses the company with one alert when shifts across several jobs keep failing. |
| GitHub disables scheduled workflows after 60 days without repo activity | It can happen: the nightly backup pushes to another repo, which doesn't count. The dispatcher re-enables its workflows every day, and alerts when main has had no commit for 45 days. Verify the timer reset once on setup day. |
| The free Supabase project pauses after a week idle | The dispatcher writes to it every 10 minutes. If it ever pauses anyway, shifts fail cleanly and the dashboard shows "notebook paused". |
| A model is retired | Correction: the aliases are resolved by the CLI version pinned in the lockfile, so a retired model is not replaced automatically. Its shifts fail as `infra`, the breaker pauses the company, and the alert says to update the engine (bump the Agent SDK and CLI). |
| The notebook fills up (500 MB) | Events older than 30 days are compressed nightly, even when the backup failed if the notebook is over 300 MB. The dispatcher alerts over 350 MB. |
| A bad role edit | Validation rejects it and the owner gets an alert; its queued jobs wait. Correction: no previous version is kept. CI refuses a roster missing a role the engine needs (I10). |
| The company drifts or stalls | The chief of staff's daily "stuck work" check, plus the CEO's weekly plan. The monthly strategy meeting revisits the roadmap. |

## 11. Setup day (the owner's one-time steps, guided)

The full list, with a check for each step, is in `docs/company/setup-day-checklist.md`. The company does not start until the repository variable `COMPANY_ENABLED` is `true`, and that is the checklist's last step. The summary:


1. Make the `quad` repo public: settings, then visibility. Before that, turn on push protection and secret scanning, and turn off Issues.
2. Create the GitHub App, using a link that pre-fills every setting, and install it on `quad`.
3. Run `claude setup-token` on the Mac and paste the result into a GitHub secret.
4. Link the API credits (claude.ai → Settings → Billing) and create an API key, then paste it into a secret.
5. Supabase:
   - approve deleting the retired `colabrative-college-app` project
   - create `quad-company`
   - create an access token
   - empty Quad's app database (every account, as already confirmed), keeping the college list
6. Vercel:
   - point the live `quad` project at the new repo
   - import `dashboard/` as a second project

## 12. Build order

1. **Spike** (local, small prompts): confirm the SDK runs with `CLAUDE_CODE_OAUTH_TOKEN`, record what `rate_limit_event` reports, and test whether Code Mode takes effect headless.
2. **Notebook:** `schema.sql`, the access rules, and a seed with the 20 roles.
3. **Engine:** `shift.ts`, `office.ts`, `checks.ts`, `governor.ts`, `guards.ts`, `events.ts`, with unit tests against a fake `query()`, so testing uses no tokens.
4. **Workflows:** dispatcher, shift, nightly, CI. Dry-run with a "hello" role.
5. **Role files and `checks.json`**, written from the handbook.
6. **Dashboard** (design B).
7. **Setup day** with the owner.
8. **First live week:** run under a lower 20% cap, watch the dashboard, and fix what breaks. Then raise the cap to 50%.

## 13. Risks we are accepting

- **Subscription token in the SDK.** The Agent SDK docs point SDK programs to API keys. The owner chose to use his subscription token. If Anthropic rejects it, the company runs on the $100/month credits, which is much slower.
- **Public code.** Quad's code, pull requests and reviews are visible to anyone.
- **GitHub's rules.** Free minutes depend on the work being development of this repo. Very heavy use could be judged abuse, and GitHub could switch Actions off.
- **Experimental features may change**, including Code Mode and the SDK's usage reporting.
