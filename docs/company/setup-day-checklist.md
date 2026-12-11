# Quad Company: setup-day checklist

The company cannot start until the last step: the workflows run only when the repository variable `COMPANY_ENABLED` is `true` (final review I1). Work through the list in order. Each step gives what to do, then how to verify it. A step is done only once its check passes.

Placeholders used below:
- `$REF`: the `quad-company` Supabase project ref. `$ANON`: its anon (public) key.
- `$QREF`: Quad's own Supabase project ref.
- `$OWNER_JWT`: an access token for the owner's session on `quad-company`, taken from the dashboard's local storage after signing in.

Never paste a secret's value into an issue, a PR, a commit or this file.

## 1. GitHub repository

1. **Push protection and secret scanning on, Issues and Discussions off, then make `quad` public.**
   Check: Settings → Code security shows both scanners enabled. The repo has no Issues or Discussions tab.
2. **Require approval before workflows run for outside contributors** (Settings → Actions → General → "Require approval for all outside collaborators"). Fork PRs must never run CI unattended.
   Check: the setting reads "Require approval for all outside collaborators".
3. **Create `quad-company-backups` as a private repository**, with one empty commit on `main`.
   Check: `gh repo view emiliofp1221-rgb/quad-company-backups --json visibility -q .visibility` prints `PRIVATE`.
4. **Create the GitHub App "Quad Company bot".**
   - Permissions: contents, pull requests, actions and checks read/write; deployments read; metadata read.
   - No workflows permission, no administration permission.
   - Install it on `quad` and `quad-company-backups` only.

   Check: the App's installation page lists exactly those two repositories. Its permissions page shows no "Workflows" and no "Administration".
5. **Add the App to the bypass list of the `main` ruleset**, so `release` can merge and revert. Keep "require status check `ci`" for everyone else.
   Check: Settings → Rules → the `main` ruleset lists the App under "Bypass list".
6. **Secrets** (Settings → Secrets and variables → Actions):
   - `GH_APP_ID`, `GH_APP_PRIVATE_KEY`
   - `NOTEBOOK_URL`: the `quad-company` connection string, session pooler, owner role
   - `QUAD_DB_URL`: Quad's production database URL, used only by `release` for `db push` and `db dump`
   - `CLAUDE_CODE_OAUTH_TOKEN`: from `claude setup-token` on the Mac
   - `ANTHROPIC_API_KEY`

   Check: `gh secret list -R emiliofp1221-rgb/quad` lists all six names.
7. **Variables:**
   - `LIVE_URL`: Quad's production URL, `https://…`
   - `CODE_MODE`: `0`, unless the spike said otherwise
   - Do **not** create `COMPANY_ENABLED` yet.

   Check: `gh variable list -R emiliofp1221-rgb/quad` shows `LIVE_URL` and `CODE_MODE`, and no `COMPANY_ENABLED`.

## 2. Anthropic

8. **Set a monthly spend limit on the API key's workspace** in the Anthropic console (Settings → Limits), at the credits budget ($100 a month unless decided otherwise). A leaked key then costs at most that (final review I8).
   Check: the console's Limits page shows the limit on the workspace that holds `ANTHROPIC_API_KEY`.
9. **Link the API credits** (claude.ai → Settings → Billing).
   Check: the console shows a positive credit balance.

## 3. Vercel: only `release` may reach production (C2)

10. **Scope every server secret of the `quad` Vercel project to Production only.** That covers at least `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`; check every variable that is not `VITE_*`. Preview and Development get none, or the keys of a throwaway Supabase project.
    Check: Settings → Environment Variables. Filtered to "Preview", no production server secret is listed.
11. **Or, as well: skip preview builds of employee branches.** Settings → Git → Ignored Build Step: `if [[ "$VERCEL_GIT_COMMIT_REF" == w/* ]]; then exit 0; else exit 1; fi`.
    Check: a pushed `w/` branch shows "Canceled by Ignored Build Step" in Deployments.
12. **The preview-secret probe.** Push a throwaway branch `w/0-probe` whose `package.json` build script starts with `test -z "$SUPABASE_SERVICE_ROLE_KEY" && test -z "$STRIPE_SECRET_KEY" &&`.
    Check: its preview build passes, or is skipped by step 11. Then delete the branch. A failing build means a preview can read production secrets, so stop and fix step 10.
13. **Point the live `quad` Vercel project at this repository**, and import `dashboard/` as a second project:
    - Root Directory `dashboard`, framework Vite. Leave "Include files outside the Root Directory in the Build Step" on: the dashboard reads role titles from `company/roles/` when it builds.
    - Its only environment variables: `VITE_SUPABASE_URL` (`https://$REF.supabase.co`) and `VITE_SUPABASE_ANON_KEY` (the anon or publishable key of `quad-company`, never a secret or service-role key).
    - Give it the same Ignored Build Step as step 11.

    Check:
    - The next push to `main` deploys production, and `gh api "repos/emiliofp1221-rgb/quad/deployments?sha=<that commit>" -q '.[].environment'` lists `Production – quad` for the `quad` project (with two Vercel projects on one repository, Vercel names the environment after the project; confirmed on setup day). `release` asks GitHub for exactly that name (`productionEnvironment` in `company/harness/src/github.ts`); without that record, releases pause instead of reverting (I9). If the name ever differs, change that one setting before the company starts.
    - The dashboard's build log ends with `check-bundle: … no secrets`, and its URL shows the sign-in form.

## 4. Supabase: Quad's production project

14. **Turn off the Supabase GitHub integration and Branching for Quad's project** (Project settings → Integrations, and Branching). Otherwise migrations could apply outside `release` (C2).
    Check: Integrations shows GitHub "Not connected", and Branching is disabled.
15. **Confirm production's Postgres major version, and pin it.** Run `psql "$QUAD_DB_URL" -Atc 'show server_version_num'`. Take the major version, e.g. `150008` → 15 or `170004` → 17. Set `PROD_MAJOR_VERSION` in `company/harness/src/sandbox-supabase.ts` to match. The owner commits this; the file is locked to employees.
    Check: the constant equals `floor(server_version_num / 10000)`.
16. **Migration history is in sync with main.** Run `npx supabase migration list --db-url "$QUAD_DB_URL"` from `company/harness`.
    Check: every local version on `main` shows as applied remotely (all 63), with no remote-only rows. Otherwise the first `db push` would try to apply old migrations (T11).
17. **Empty Quad's app database** (every account, as already confirmed), keeping the college list.
    Check: `select count(*) from auth.users` is 0, and the colleges table still has its rows.
18. **Approve deleting the retired `colabrative-college-app` project.**
    Check: it no longer appears in the Supabase project list.

## 5. Supabase: the notebook (`quad-company`)

19. **Create `quad-company`.** Then run, from `company/harness`:
    `psql "$NOTEBOOK_URL" -1 -v ON_ERROR_STOP=1 -v owner_email="<owner email>" -f sql/schema.sql -f sql/supabase.sql`
    Check: it ends without an error, and running it a second time also succeeds.
20. **Keep "Confirm email" on.** In Authentication → URL Configuration, set the Site URL to the dashboard's production URL and add that URL to the Redirect URLs. Then open the dashboard, enter the owner's email, and follow the link in the email (it works on any device).
    Check: in `auth.users`, the owner has `email_confirmed_at` set, and the dashboard shows the control room rather than "Not this account".
21. **Then turn off new sign-ups, anonymous sign-ins and every auth provider except email.**
    Check: Authentication → Providers shows only Email enabled, with "Allow new users to sign up" off and "Allow anonymous sign-ins" off.
22. **The six anon-key probes.** All six must hold.
    1. `curl -s -o /dev/null -w '%{http_code}' "https://$REF.supabase.co/rest/v1/settings" -H "apikey: $ANON" -H "Authorization: Bearer $ANON"` prints `401` or `403`.
    2. `curl -s -w '%{http_code}' -X POST "https://$REF.supabase.co/rest/v1/messages" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" -H 'content-type: application/json' -d '{"author":"x","body":"x"}'` is denied (401 or 403).
    3. `curl -s -w '%{http_code}' -X POST "https://$REF.supabase.co/rest/v1/rpc/set_paused" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" -H 'content-type: application/json' -d '{"p":true}'` is denied, and `settings.paused` is unchanged. The same request to `rpc/set_boost` with `-d '{"p_cap":0.75}'` and to `rpc/set_usage_cap` with `-d '{"p_cap":0.9}'` is denied too, and `settings` is unchanged.
    4. `psql "$NOTEBOOK_URL" -Atc "select has_schema_privilege('anon','private','usage')"` prints `f`.
    5. Create a throwaway user in the dashboard (Authentication → Add user, auto-confirm), sign in as it, and GET `/rest/v1/settings` and `/rest/v1/messages` with its token. Both return `[]`. Then delete the user.
    6. As the owner: `curl -s "https://$REF.supabase.co/rest/v1/settings" -H "apikey: $ANON" -H "Authorization: Bearer $OWNER_JWT"` returns the one settings row. This proves `is_owner()` can read `auth.users`.

    Check: record all six results in SPIKE.md.

## 6. The full Actions dry run (I11)

Run this before `COMPANY_ENABLED` is set, on a fork or a private scratch repository with scratch secrets: a scratch notebook, a scratch Supabase project as `QUAD_DB_URL`, and a scratch Vercel project. In the scratch repo, set `COMPANY_ENABLED=true` and seed only the `hello` role. Record every result in `company/harness/SPIKE.md`.

23. **`dispatch.yml` and the hello shift.** Run `npm run company -- seed`, then `npm run company -- enqueue hello`, then dispatch.
    Check: `shift.yml` runs to the end and the job ends `done`. In the log:
    - the toolcache check passes
    - the worker cannot read the checkout
    - the worker cannot use Docker
    - the worker cannot reach port 55000
    - `chown -R -P -h` leaves links unfollowed
24. **The command sandbox (I8).**
    Check:
    - The "Command sandbox for the worker" step passes, so `bwrap` works for the worker under AppArmor.
    - In the hello shift, a Bash `curl -sI https://example.com` fails (not on the allowlist), and `curl -sI https://registry.npmjs.org` succeeds.
    - `cat /proc/$PPID/environ` shows no `CLAUDE_CODE_OAUTH_TOKEN`.
    - `npm test` and Quad's e2e (Playwright, with a dev server on localhost) both run inside the sandbox.
25. **`onFailure: 'block'` is supported.** In the shift log, `claude-company --version` prints 2.1.341 or newer, matching the dry run of the pinned CLI.
    Check: no shift ends in `infra` with a hook-option error.
26. **pg_graphql and the migration sandbox.** Release a trivial additive migration (one new table with row level security and a policy) on top of Quad's 63 migrations.
    Check:
    - The sandbox builds. If it fails on pg_graphql's DDL event triggers, the release refuses as infrastructure and does not bounce to the builder.
    - `supabase db dump` writes two `migrations/*-before-*.sql.gz` files to the backups repository.
    - `db push` applies the migration.
    - The merge succeeds, and the live check passes.
27. **Revert.** Release a change that breaks the live page (for example, remove `id="root"`).
    Check: `release` reverts the merge commit. The revert commit keeps the migration files, and the item goes back to build with a fix job.
28. **The workflow keep-alive (I5).** Run the dispatcher once, then look at `gh api repos/<scratch>/actions/workflows`.
    Check: `dispatch.yml`, `nightly.yml` and `shift.yml` are `active`. Once, disable `nightly.yml` by hand, run the dispatcher the next day, and confirm it is `active` again.
29. **Nightly.** Run `nightly.yml` by hand.
    Check:
    - The backups repository gets `settings.ndjson` and monthly folders.
    - "Prune old events" runs even when you break the push once (for example, a wrong repo name). With a small notebook, it prints "kept old events".

Then retire hello: delete `company/roles/hello.md` and its test seeds, in one commit.

## 7. Turn it on

30. **Try the dashboard's controls once**, as the owner: "Pause company" and back, then "Boost until the weekly reset" at 75% and "End boost".
    Check: `settings.paused` flips both ways, and `boost_cap` reads `0.75` and then null. On the phone, the dashboard shows the same page.
31. **Set the cap to 20% for the first live week** from the dashboard: "Usage cap" 20%, then "Set cap".
    Check: `select usage_cap from settings` prints `0.2`.
32. **Set the repository variable `COMPANY_ENABLED` to `true`.** This is the kill switch too: set it to anything else to stop every workflow.
    Check: within 10 minutes, `gh run list -R emiliofp1221-rgb/quad --workflow dispatch.yml -L 1` shows a successful run (not skipped).
