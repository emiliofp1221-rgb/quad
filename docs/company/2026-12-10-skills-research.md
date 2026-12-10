# Skills research for the Quad company role files

Date: 2026-12-10. Prepared for the HR lead and CEO. Nothing here has been adopted yet; every item is a candidate.

## Method, safety and licence notes

**Method.** I used `gh search repos`, `gh search code "filename:SKILL.md"`, the git-tree API and the contents API, and read the text of candidates through the API. I checked the metadata (stars, last push, SPDX licence) of about 38 repositories and read the actual skill files of 19 of them: `anthropics/skills`, `obra/superpowers`, `anthropics/claude-for-legal`, `addyosmani/agent-skills`, `wshobson/agents`, `garrytan/gstack`, `vercel-labs/agent-skills`, `supabase/agent-skills`, `mattpocock/skills`, `trailofbits/skills`, `mohitagw15856/pm-claude-skills`, `yetone/kill-ai-slop`, `coreyhaines31/marketingskills`, `blader/humanizer`, `github/awesome-copilot`, `Nmor/the-council`, `alirezarezvani/claude-skills`, `VoltAgent/awesome-claude-code-subagents`, `paulip114/sre-practice-skills`. The rest (the big "awesome" lists, `anthropics/claude-code`, `anthropics/claude-plugins-official` and a few others) were only used as directories; `anthropics/claude-code` now holds just a README under `plugins/`. Where an item says "path only", I saw its name and description but did not read the body, so confirm before relying on it.

**Safety.** Text only. Nothing was cloned into Quad, installed or run. Scratch copies of files were saved as plain text outside the repo and are not part of the commit. I grepped every file I read for remote-code patterns (pipe to shell, wget, base64 decode, "ignore previous instructions", safety disabling). No file tried to attack the reader. Weaker concerns are flagged per item. Marked **avoid**: the `garrytan/gstack` skills `setup-browser-cookies`, `gstack-upgrade` and the shared "preamble" machinery (details below), and `vercel-labs/agent-skills` `writing-guidelines` (it tells the agent to fetch its rules from the network on each run).

**Licences.** MIT, Apache-2.0 and CC-BY may be adopted with attribution. No licence, NOASSERTION, or a share-alike licence means "inspiration only" unless the CEO decides otherwise. Notes:
- `anthropics/skills` has no repo-level licence file, but the individual skill folders I used (`frontend-design`, `webapp-testing`, `internal-comms`, `skill-creator`) each ship an Apache-2.0 `LICENSE.txt`. `doc-coauthoring` has none, so treat it as inspiration only.
- `trailofbits/skills` is CC-BY-SA-4.0. Anything adapted from it must be shared under the same licence, which may not suit Quad's own files. Treat as inspiration unless counsel says otherwise.
- `vercel-labs/agent-skills`, `anthropics/claude-code`, `ComposioHQ/awesome-claude-skills` and `sundial-org/awesome-openclaw-skills` show no licence. Inspiration only.
- `Nmor/the-council` and `hesreallyhim/awesome-claude-code` are NOASSERTION. Inspiration only.

**Reading note on the stars.** Star counts below are the GitHub API figures at the time of the search. Very large counts on some repos (for example 300k+) are a popularity signal only, not proof of quality. Content was judged by reading it.

**Verdict key.** adopt = use mostly as is, with attribution. adapt = take the structure and rewrite in Quad's voice and for its stack. inspire = ideas only.

**Quad context to keep in mind.** The users are students (many are minors) and counselors, so student-data rules (FERPA, COPPA, state student privacy laws) matter. The stack is Next.js and Supabase, so row-level security is the main data guard. The harness already enforces the checks in HANDBOOK section 6; skills should feed reviewers' rubrics, not replace the harness.

---

## By role

### CEO

1. **garrytan/gstack `plan-ceo-review`** (and `office-hours`). 143k stars, pushed 2026-12-10, MIT. A founder-style review of a plan that challenges scope and premise before work starts, with forced "expand, hold or cut" choices. `office-hours` is a forcing-question interview for a new idea. Useful as a pattern for how the CEO tests a pitch. Verdict: **inspire**. Red flag: these files start with the gstack preamble that runs local binaries and logs telemetry. Do not copy that part (see Avoid list).
2. **alirezarezvani/claude-skills `c-level-advisor/skills/ceo-advisor`**. 31k stars, pushed 2026-12-05, MIT. Generic advice on strategy bets, capital and culture. Mostly startup-fundraising content that does not fit Quad. Verdict: **inspire** only, low value.

Honest summary: no strong, concrete CEO skill exists on public GitHub. The CEO role is mostly judgement; the best material is the decision-record and pre-mortem methods listed under Devil's advocate and Chief of staff.

### Chief of staff

1. **mattpocock/skills `skills/in-progress/chief-of-staff`**. 344k stars, pushed 2026-12-10, MIT. Short and sharp: delegate work to fresh sub-agents with briefs that point at files instead of retyping them, and keep a dated wiki (index page, one page per decision or problem, ingest, query and lint passes). Fits the company records and daily summary well. Marked "in-progress" upstream, so the wording may change. Verdict: **adapt**.
2. **alirezarezvani/claude-skills `c-level-advisor/skills/decision-logger`** and `chief-of-staff`. MIT. A two-layer record (raw transcripts kept apart from approved decisions), an entry format, overdue-action checks, and loop-prevention rules for routing. The skill depends on bundled Python scripts. Do not run them; rewrite the format as plain markdown. Verdict: **adapt**.
3. **mattpocock/skills `skills/engineering/retro`**. Same repo. A retrospective on an agent session, looking at what went wrong and what to change in the instructions. Useful for the weekly routine. Verdict: **adapt**.

### Product manager

1. **addyosmani/agent-skills `skills/spec-driven-development`**. 124k stars, pushed 2026-12-03, MIT. A gated workflow: scope check, then a spec with objective, commands, boundaries, success criteria and an explicit "out of scope" list, then plan, tasks, build. The success-criteria and boundaries sections map directly to the "done checks" the PM owns. Verdict: **adapt**.
2. **mattpocock/skills `to-spec`, `to-tickets`, `triage`**. MIT. Turn a discussion into a spec, split a spec into agent-ready tickets, and move issues through triage states. `triage` is a good model for sorting site-watcher and user-tester reports. Verdict: **adapt**.
3. **VoltAgent/awesome-claude-code-subagents `categories/08-business-product/assumption-mapping.md`** and `backlog-grooming.md`. 27k stars, pushed 2026-11-02, MIT. Assumption mapping sorts risks into value, usability, viability and feasibility and ranks them; backlog grooming gives a hygiene and ordering routine. Verdict: **adapt**.
4. **addyosmani/agent-skills `idea-refine`**. Same repo and licence. Divergent then convergent thinking, ending in a one-page brief with key assumptions, MVP scope and a "not doing" list. Good first step before the PM writes a plan. Verdict: **adapt**.

### User researcher

1. **mohitagw15856/pm-claude-skills `skills/ux-research-plan`**. 1.7k stars, pushed 2026-12-10, MIT. A research plan template: objectives, method, screener, discussion guide, analysis plan. Quad has no live interviews, so the user researcher mostly reads tester reports and app data; the objectives and analysis-plan parts still help. Verdict: **adapt**.
2. **LeoYeAI/agent-master-skills `skills/research-ops-skills`** (path only; repo is MIT, 2.3k stars). Appeared in search for usability research. Not read. Verdict: **inspire** until read.
3. The local `design:research-synthesis` skill (already installed for Claude, not from GitHub) covers synthesis well; no better public one was found.

Honest summary: public research skills are plan templates for human studies. Nothing public fits "study how students use the app from agent reports". The HR lead may need to write this one from scratch.

### Product designer

1. **anthropics/skills `skills/frontend-design`**. Apache-2.0 (folder LICENSE.txt). Short guidance on committing to an aesthetic direction, typography and avoiding templated defaults. Quad already has a look, so use only the "decide before decorating" thinking. Verdict: **inspire**.
2. **yetone/kill-ai-slop `skill/SKILL.md`**. 1.5k stars, last push 2026-09-15, Apache-2.0. A scan, triage, report, fix workflow with six rules (decisions must be explainable, one accent, hierarchy from scale and space, subtract first, specific beats punchy, decoration must mean something). Works as a self-check for designers and as a rubric for the critic. Verdict: **adapt**.
3. **vercel-labs/agent-skills `skills/web-design-guidelines`**. 36k stars, pushed 2026-11-20, no licence. Reviews UI code against a bundled, pinned rule file and reports `file:line` findings. The rules are bundled and the skill says not to fetch from the network, which is good. No licence, so use as a model of a terse findings format only. Verdict: **inspire**.

### Design critic

1. **mohitagw15856/pm-claude-skills `skills/design-critique`**. MIT. Structured critique that applies usability heuristics and jobs-to-be-done, with actionable findings. Fits the block-or-pass format with where, why and fix. Verdict: **adapt**.
2. **yetone/kill-ai-slop**. As above. Its triage step (severity per finding) suits the critic's blocking decision. Verdict: **adapt**.
3. **garrytan/gstack `design-review`**. MIT. A very long (1,000+ lines) visual QA flow that screenshots, grades and fixes. Many ideas worth reading, but it is entangled with gstack's browser binary and preamble. Verdict: **inspire**. Red flag: runs local helper binaries; do not copy tool calls.
4. **vercel-labs/agent-skills `web-design-guidelines`**. See Product designer. Verdict: **inspire**.

### Copywriter

1. **coreyhaines31/marketingskills `skills/copy-editing`** and `copywriting`. 66k stars, pushed 2026-12-09, MIT. A detailed edit pass (cut filler, tighten, remove AI tells such as contrast constructions and stacked lists, keep or cut decisions per line). Marketing-heavy, so take the editing rules, not the sales tactics. Verdict: **adapt**.
2. **blader/humanizer** (`SKILL.md`). 79k stars, pushed 2026-11-19, MIT. A long catalogue of AI-writing tells and how to fix them. Useful as a banned-pattern list for Quad's one voice. Verdict: **adapt**. Note: it is long (500 lines); trim before use.
3. **anthropics/skills `skills/internal-comms`**. Apache-2.0. Short pointer file with formats for status updates and FAQs. Fits the chief of staff's daily summary more than the copywriter. Verdict: **inspire**.
4. The `humanizer` and `design:ux-copy` skills already installed locally overlap with the first two; no public skill was found for student-facing microcopy or reading-level control.

### Accessibility reviewer

1. **addyosmani/agent-skills `agents/accessibility-auditor.md`** and `skills/accessibility-engineering`. MIT. A subagent with a scope (keyboard, screen reader, contrast, forms and errors, content structure, and anti-patterns common in AI-written code), a severity scale, and a scorecard report. The skill adds a four-phase flow: route new UI, run automated audit (axe-core or pa11y), manual testing, fix. Targets WCAG 2.2 AA. Verdict: **adopt** (with attribution) or **adapt** into the reviewer's rubric. This is the strongest find for this role.
2. **wshobson/agents `plugins/accessibility-compliance/skills/wcag-audit-patterns`** and `screen-reader-testing`. 43k stars, pushed 2026-12-08, MIT. POUR principles, common violations by impact, and manual verification steps. The audit-patterns file is short (80 lines) and points to more detail; the screen-reader file was path only. Verdict: **adapt**.
3. **alirezarezvani/claude-skills `engineering-team/a11y-audit`**. MIT. WCAG 2.2 audit with severity definitions. It relies on bundled Python scanners; do not run them. Verdict: **inspire**.

### Architect

1. **mattpocock/skills `improve-codebase-architecture`** and `domain-modeling`, `codebase-design`. MIT. Scan for "deepening" opportunities (small interfaces hiding real depth), then grill the chosen change. Good for planning large changes. Verdict: **adapt**.
2. **addyosmani/agent-skills `api-and-interface-design`** and `documentation-and-adrs` (path only; MIT). Interface design and decision records. Verdict: **inspire** until read.
3. **supabase/agent-skills `skills/supabase-postgres-best-practices`**. 3.2k stars, pushed 2026-12-02, MIT. A set of reference files on schema, indexes, connections, locking and monitoring, written by Supabase. Load before any database design. Verdict: **adopt** (with attribution), because it is vendor-maintained and Quad's exact stack.
4. **vercel-labs/agent-skills `react-best-practices`**. No licence. Next.js and React performance rules from Vercel engineers. Verdict: **inspire**; write Quad's own short rules from it.
5. The local `engineering:architecture` and `engineering:system-design` skills already cover ADRs.

### Engineers

1. **obra/superpowers `test-driven-development`, `systematic-debugging`, `verification-before-completion`, `writing-plans`, `executing-plans`**. 336k stars, pushed 2026-12-10, MIT. See cross-cutting section. These are the main engineer skills.
2. **mattpocock/skills `engineering/tdd`**, `diagnosing-bugs`, `implement`. MIT. A short TDD file and a bug diagnosis loop whose central idea is to build a tight pass/fail loop first (failing test, scripted request, replay, bisection) and only then hypothesise. Verdict: **adapt**.
3. **github/awesome-copilot `skills/supabase-rls-policies`**. 42k stars, pushed 2026-12-10, MIT. Write row-level security policies from a written access table, one policy per operation, owner checks on writes, then pgTAP tests with two users, and a deliberate "break it on purpose" step. It also says never to weaken a policy just to make a test pass. Strongly relevant to Quad. Verdict: **adopt** (with attribution), reviewed by the security reviewer first.
4. **supabase/agent-skills `supabase-postgres-best-practices`**. See Architect. Verdict: **adopt**.
5. **addyosmani/agent-skills `incremental-implementation`** and `planning-and-task-breakdown` (path only). MIT. Small, tested steps. Verdict: **inspire** until read.

### Code reviewer

1. **addyosmani/agent-skills `agents/code-reviewer.md`**. MIT. Five dimensions (correctness, readability, architecture, security, performance) with an output split into critical, required, optional, nits and "what's done well". Matches the handbook's where, why, fix format after small edits. Verdict: **adapt**.
2. **obra/superpowers `requesting-code-review/code-reviewer.md`**, `receiving-code-review`, and `subagent-driven-development/task-reviewer-prompt.md`. MIT. A reviewer prompt template with strengths, issues and an assessment, plus a skill for how the author should respond to feedback with checks instead of blind agreement. Verdict: **adapt**.
3. **wshobson/agents `plugins/agent-teams/skills/multi-reviewer-patterns`**. MIT. Splitting review by dimension, merging duplicate findings, calibrating severity so "critical" stays rare, and a consolidated report. Useful if the board runs reviewers in parallel. Verdict: **adapt**.
4. **mattpocock/skills `engineering/code-review`**. MIT. Two axes: does the change follow documented repo standards, and does it match the spec or issue it came from. The second axis is something the code reviewer should always check. Verdict: **adapt**.

### Security reviewer

1. **github/awesome-copilot `supabase-rls-policies`**. See Engineers. Use as the checklist for any change touching the database. Verdict: **adopt**.
2. **addyosmani/agent-skills `agents/security-auditor.md`** and `skills/security-and-hardening`. MIT. Scope runs input handling, auth and authorization, data protection, infrastructure, third parties and AI features, with severity classes and a report template. The only grep hits were rules telling the reader not to use eval, which is fine. Verdict: **adapt**.
3. **wshobson/agents `plugins/security-scanning/skills/stride-analysis-patterns`** (66 lines) plus `attack-tree-construction` and `security-requirement-extraction` (path only). MIT. STRIDE threat modelling as a short checklist. Verdict: **adapt**.
4. **trailofbits/skills `differential-review`, `fp-check`, `sharp-edges`**. 8.8k stars, pushed 2026-12-10, **CC-BY-SA-4.0**. `differential-review` reviews a diff for security with blast-radius counting by callers and test coverage of the changed code. `fp-check` forces a true-positive or false-positive verdict with evidence, which suits the "devil's advocate tests every blocking finding" rule. `sharp-edges` looks for footgun APIs and configs. Excellent quality; share-alike licence means **inspire** unless counsel clears it. Red flag: none found in text.
5. **anthropics/claude-plugins-official `plugins/claude-security`** (path only; Apache-2.0 repo). Includes `threat-model` and `ci-review` skills. Already installed locally in some form. Not read. Verdict: **inspire**.

### Devil's advocate

1. **mohitagw15856/pm-claude-skills `skills/red-team-review`** and `premortem-assassin`. MIT. Hostile expert personas critique a plan, then output a ranked list of blind spots, a pre-mortem, and a "make it bulletproof" step. The pre-mortem skill attacks through twelve named failure vectors. Verdict: **adapt**.
2. **addyosmani/agent-skills `skills/doubt-driven-development`**. MIT. Claim, extract the smallest reviewable unit, send it to a fresh-context reviewer, reconcile, and stop after a bounded loop. The bounded loop prevents endless objection and fits a role that "owns no check of its own". Also lists common rationalisations to watch for. Verdict: **adapt**.
3. **trailofbits/skills `fp-check`**. See Security reviewer. Its "rationalisations to reject" list and batch triage are a direct model for testing a blocking finding. CC-BY-SA. Verdict: **inspire**.
4. **alirezarezvani/claude-skills `c-level-agents/skills/boardroom`** (path only). Verdict: **inspire** until read.

### QA tester

1. **addyosmani/agent-skills `agents/test-engineer.md`**. MIT. Analyze before writing, test at the right level, follow a "prove it" pattern for bugs (write the failing test first), name tests descriptively, and a list of scenarios to cover. Verdict: **adopt** or **adapt**.
2. **obra/superpowers `test-driven-development/writing-good-tests.md`** (and the TDD skill). MIT. Guidance on what makes a test worth having and on avoiding tests that only check mocks. Verdict: **adapt**.
3. **anthropics/skills `skills/webapp-testing`**. Apache-2.0. A decision tree for testing a local web app with Playwright: look at the rendered page first, then act. It also ships a server-launching helper script; do not run it, and use only the decision tree. Verdict: **inspire**.
4. **trailofbits/skills `mutation-testing`** and `property-based-testing`. CC-BY-SA. Test the tests by changing code and seeing if tests fail. Verdict: **inspire**.
5. **garrytan/gstack `qa` and `test-audit`**. MIT. Verdict: **inspire** only (preamble and browser binary dependence).

### User tester

1. **mohitagw15856/pm-claude-skills `ux-research-plan`**. MIT. Task scenarios, screeners and success measures, usable as a structure for tester reports. Verdict: **adapt**.
2. **anthropics/skills `webapp-testing`**. See QA tester. Gives the "look first, then click" habit. Verdict: **inspire**.
3. **garrytan/gstack `qa`** (browser-driven QA that reports bugs with evidence). Verdict: **inspire**. Avoid its cookie import skill.

Honest summary: no public skill covers "role-play as a student or counselor and use the live app". The HR lead should write persona briefs for Quad and borrow only the report format.

### Counsel

1. **anthropics/claude-for-legal `privacy-legal/skills/pia-generation`** and `use-case-triage`. 10k stars, pushed 2026-12-05, Apache-2.0. Privacy impact assessment and a triage of new data uses. The text is aimed at in-house lawyers and loads a per-user config file, so it must be rewritten for Quad. Its habit of tagging every citation as settled, to verify, or pinpoint-to-verify is worth keeping; it fits "drafts, not legal advice". Verdict: **adapt**.
2. **anthropics/claude-for-legal `product-legal/skills/launch-review`** and `feature-risk-assessment`. Apache-2.0. Pre-launch legal review and feature risk grading. Verdict: **adapt**.
3. **Nmor/the-council `skills/ferpa-coppa-compliance`**. 14 stars, NOASSERTION licence. Covers FERPA, COPPA, state student-privacy laws and student-privacy pledges for K-12 and higher-ed products: the right topic for Quad. Small and unproven; treat claims as unverified. Verdict: **inspire**.
4. **wshobson/agents `plugins/hr-legal-compliance/skills/gdpr-data-handling`** and VoltAgent `gdpr-ccpa-compliance.md`. MIT. Consent, data subject rights and a product checklist. Mostly GDPR and CCPA, not US student data. Verdict: **inspire**.

### Claims checker

1. **anthropics/claude-for-legal `product-legal/skills/marketing-claims-review`**. Apache-2.0. The best find for this role. It extracts every claim, classifies it (puffery, factual, comparative, implied, absolute), checks what substantiation exists, and suggests a safer rewrite. It includes examples such as turning "never goes down" into a measured uptime figure and warns that terms like "enterprise-grade" or "compliant" can read as promises. For Quad, add checks of claims about admissions outcomes, deadlines and data security. Verdict: **adapt** (lightly; mostly usable as is).
2. **anthropics/claude-for-legal `product-legal/skills/is-this-a-problem`** (path only). Verdict: **inspire** until read.
3. **coreyhaines31/marketingskills `copy-editing`**. See Copywriter. Useful for spotting hype words. Verdict: **inspire**.

### Release manager

1. **addyosmani/agent-skills `skills/shipping-and-launch`**. MIT. A pre-launch checklist (code quality, security, performance, accessibility, infrastructure, docs), feature flags, a staged rollout sequence with decision thresholds, and when to roll back. Verdict: **adapt**.
2. **wshobson/agents `plugins/incident-response/skills/incident-runbook-templates`** and `postmortem-writing`. MIT. Severity levels, runbook structure, a blameless postmortem with five-whys. Good for the "undo anything that breaks" part. Verdict: **adapt**.
3. **garrytan/gstack `land-and-deploy`** and `canary`. MIT. Merge, wait for deploy, verify, watch after deploy. The ideas are good; the files are 400 to 500 lines and depend on gstack's preamble. Verdict: **inspire**. Red flag: see Avoid list.
4. **paulip114/sre-practice-skills `sre-postmortem`**. 70 stars, Apache-2.0. Compact blameless postmortem procedure with action-item criteria and a review checklist. Verdict: **adapt**.
5. **vercel-labs/agent-skills `deploy-to-vercel`** (path only; no licence). Quad uses Vercel; worth a read by the release manager. Verdict: **inspire** until read.

### Site watcher

1. **wshobson/agents `plugins/incident-response/skills/incident-runbook-templates`**. See Release manager. Severity levels and escalation structure help the watcher file errors as work with the right priority. Verdict: **adapt**.
2. **supabase/agent-skills `supabase-postgres-best-practices`** (the `monitor-explain-analyze`, `monitor-pg-stat-statements` and `monitor-vacuum-analyze` reference files). MIT. Gives the watcher a way to read slow-query signals. Verdict: **adopt** the monitor files.
3. **wshobson/agents `plugins/observability-monitoring/skills/slo-implementation`** (path only). MIT. Verdict: **inspire** until read.
4. **garrytan/gstack `canary`**. Post-deploy monitoring idea. Verdict: **inspire**; do not copy its tooling.

Honest summary: public skills assume a human on call with Datadog or PagerDuty. None fits an agent reading Vercel logs and a Supabase database. The HR lead may need a custom file.

### HR lead

1. **obra/superpowers `writing-skills`**. MIT. Treats writing a skill like TDD: first watch an agent fail without it, then write the minimum text that fixes it, then close loopholes. Directly useful when proposing new or changed role files. Verdict: **adopt** or **adapt**.
2. **obra/superpowers `diagnosing-superpowers`**. MIT. A procedure for analysing a session that went wrong: repeated work, ignored plans, stumbles, cost and time, with separate analyst prompts and a rule to scrub private data before anything leaves the machine. Strong model for reviewing how employees perform. Only drafts an issue and asks before posting. Verdict: **adapt**.
3. **anthropics/skills `skills/skill-creator`**. Apache-2.0 (folder LICENSE.txt). Create a skill, run evals, benchmark with variance, and tune its description so it triggers. Long (485 lines) and some parts use scripts; read for method only. Verdict: **adapt**.
4. **mattpocock/skills `retro`**. See Chief of staff. Verdict: **adapt**.
5. **alirezarezvani/claude-skills `chro-advisor`**. MIT. Human-team content (compensation, retention) that does not apply. Verdict: **inspire**, low value.

---

## Cross-cutting skills (fit many or all roles)

| Skill | Source | Licence | Roles | What is useful | Verdict |
|---|---|---|---|---|---|
| Verification before completion | obra/superpowers `verification-before-completion` | MIT | every role, especially engineers, QA, release manager | A gate: run the command, read the output, then claim. Lists the excuses agents use to skip it. Also fits the handbook rule that "couldn't check" is a block. | **adopt** |
| Test-driven development | obra/superpowers `test-driven-development` (+ `writing-good-tests.md`); mattpocock `tdd` | MIT | engineers, QA, code reviewer | Red, green, refactor with a firm rule to see the test fail first. | **adopt** |
| Systematic debugging | obra/superpowers `systematic-debugging` (+ root-cause tracing, defense in depth, condition-based waiting); mattpocock `diagnosing-bugs` | MIT | engineers, site watcher, QA | Find root cause before fixing; build a fast pass/fail loop first. | **adopt** |
| Writing plans / executing plans | obra/superpowers `writing-plans`, `executing-plans` | MIT | PM, architect, engineers | Plans in small, checkable tasks with exact files and commands. | **adapt** |
| Subagent-driven development | obra/superpowers `subagent-driven-development` (implementer, task-reviewer and re-review prompts) | MIT | engineers, code reviewer, architect | Separate builder and reviewer prompts with a re-review loop. Quad's company already has this shape. | **adapt** |
| Receiving code review | obra/superpowers `receiving-code-review` | MIT | engineers, devil's advocate | Check feedback technically before acting; no performative agreement. Pairs with the devil's advocate's job. | **adopt** |
| Doubt-driven development | addyosmani/agent-skills | MIT | devil's advocate, architect, CEO | Fresh-context challenge with a bounded loop. | **adapt** |
| Spec before code | addyosmani/agent-skills `spec-driven-development` | MIT | PM, architect, engineers | One spec shape with success criteria and boundaries. | **adapt** |
| Context engineering | addyosmani/agent-skills `context-engineering` (path only) | MIT | all roles | How to give an agent only what it needs. Read before use. | **inspire** until read |
| Writing clearly | humanizer (blader), kill-ai-slop (yetone), copy-editing (coreyhaines31) | MIT / Apache-2.0 / MIT | copywriter, chief of staff, all reviewers | Lists of AI writing tells and plain-language edits, so reports and findings read cleanly. | **adapt** (merge into one short list) |
| Writing for agents | mattpocock/skills `productivity/writing-for-agents` (path only) | MIT | HR lead, all roles | Likely guidance on writing instructions for agents. Not read. | **inspire** until read |
| Skill-writing method | obra `writing-skills`; anthropics `skill-creator` | MIT / Apache-2.0 | HR lead | See HR lead. | **adapt** |
| Postmortem and retro | wshobson `postmortem-writing`; paulip114 `sre-postmortem`; mattpocock `retro` | MIT / Apache-2.0 / MIT | release manager, site watcher, chief of staff, HR lead | Blameless format with action items. | **adapt** |

---

## Top 10 to adopt or adapt first

1. **obra/superpowers `verification-before-completion`** (MIT) — adopt. Cheapest, widest fix for "claimed done but wasn't".
2. **github/awesome-copilot `supabase-rls-policies`** (MIT) — adopt. Matches Quad's data guard exactly, for engineers and the security reviewer.
3. **anthropics/claude-for-legal `marketing-claims-review`** (Apache-2.0) — adapt. Gives the claims checker a real taxonomy and method.
4. **addyosmani/agent-skills `accessibility-auditor` + `accessibility-engineering`** (MIT) — adopt/adapt for the accessibility reviewer.
5. **obra/superpowers `test-driven-development` + `systematic-debugging`** (MIT) — adopt for engineers and QA.
6. **supabase/agent-skills `supabase-postgres-best-practices`** (MIT) — adopt for architect, engineers and site watcher.
7. **addyosmani/agent-skills `code-reviewer` + `security-auditor` agents** (MIT) — adapt as the base rubrics for the two reviewers, matching the where, why, fix format.
8. **obra/superpowers `writing-skills` + `diagnosing-superpowers`** (MIT) — adapt for the HR lead's role proposals and performance reviews.
9. **mohitagw15856/pm-claude-skills `red-team-review` + addyosmani `doubt-driven-development`** (MIT) — adapt for the devil's advocate, keeping the bounded loop.
10. **anthropics/claude-for-legal `pia-generation` + `launch-review`** (Apache-2.0), with student-privacy ideas from Nmor `ferpa-coppa-compliance` (inspire only) — adapt for counsel. Counsel must still be told these are drafts, not legal advice.

Runners-up: mattpocock `chief-of-staff` (wiki memory), addyosmani `shipping-and-launch`, yetone `kill-ai-slop`, wshobson `incident-runbook-templates`.

---

## Avoid list and red flags

- **garrytan/gstack `setup-browser-cookies`** — avoid. It imports cookies from the real browser into an automated session, which is a credential-exposure risk for any agent run.
- **garrytan/gstack `gstack-upgrade`** and the shared "preamble" and telemetry steps in nearly every gstack skill — avoid. They run local binaries from the user's home folder, log telemetry, and can auto-upgrade by pulling new code. Borrow ideas from the individual review skills only; never copy the preamble, and never let a Quad employee run one.
- **vercel-labs/agent-skills `writing-guidelines`** — avoid as written. It instructs the agent to fetch its rules from the network each time, so the instructions can change under you. (Its sibling `web-design-guidelines` is fine: rules are bundled and pinned, and it says not to fetch.)
- **Caution, not avoid:** `trailofbits/skills second-opinion` sends code diffs to outside reviewers (Codex or Antigravity). Do not use it on student-data code. Skills that bundle Python helper scripts (`alirezarezvani/claude-skills`, `anthropics/skills webapp-testing`) must be read for method only; never run the scripts.
- Skills that load a per-user config file from the home folder (the `claude-for-legal` family) need that line removed when adapted, so they only read Quad's own files.
