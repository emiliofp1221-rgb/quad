# Spike findings (Task 1)

Run on 2026-12-10, owner's Mac, `claude auth status` = loggedIn true, claude.ai auth, subscription max. SDK `@anthropic-ai/claude-agent-sdk`, four runs (sonnet, opus, fable, sonnet with Code Mode). All four ended `subtype: "success"`. No token or secret was printed; only env lines were counted.

## Prerequisite found: the child env needs USER, LOGNAME and TMPDIR

The brief's env (`PATH`, `HOME`, `LANG` only) made every run fail with `Not logged in · Please run /login`, even though `claude auth status` was fine. Adding `USER`, `LOGNAME`, `TMPDIR` (and `SHELL`) fixed it; the login lives in the macOS keychain, which needs them. Passing the full parent env also worked. Task 7's env allowlist for the child must include these on the Mac. On a CI runner the auth is `CLAUDE_CODE_OAUTH_TOKEN`, which the allowlist then has to pass explicitly. Not tested here.

## 1. Aliases
`sonnet`, `opus` and `fable` all work as `model`. `init.model` resolved to `claude-sonnet-5-5`, `claude-opus-5-5` and `claude-fable-5-2`. `haiku` was not run. The full ids were not needed as a fallback. Every run also lists `claude-haiku-5-5` in `modelUsage` (a small internal call, about 1.2k input tokens). `MODEL_IDS` may keep the aliases, but pinning to the full ids is safer if aliases move.

## 2. rate_limit_event
It arrives on a short run: 5 events over 4 runs (fable sent 2). Fields of `rate_limit_info`, exactly: `status`, `resetsAt`, `rateLimitType`, `overageStatus`, `overageDisabledReason`, `isUsingOverage`, `unifiedWindows`.
- Top-level `rateLimitType` was always `five_hour`. `seven_day` never appeared as a top-level type.
- There is no top-level `utilization`. It lives in `unifiedWindows.<type>.utilization`, next to `resetsAt` and `status`. Window keys seen: `five_hour`, `seven_day`, and `seven_day_overage_included` (fable runs only).
- Evidence: `"unifiedWindows":{"five_hour":{"utilization":0.07,"resetsAt":1796959800,"status":"allowed"},"seven_day":{"utilization":0.13,"resetsAt":1797512400,"status":"allowed"}}`.
- `utilization` ran 0 to 1 (0.07, 0.13, 0.03), a fraction. Only low values were seen, so a 0 to 100 scale cannot be ruled out (a value of 1 would be ambiguous).
- `resetsAt` is in seconds (1796959800 = 2026-12-10 22:30 EST; 1797512400 = 2026-12-17 08:00 EST).
- `status` seen: `allowed`. `overageStatus: "rejected"`, `overageDisabledReason: "org_level_disabled"`.

## 3. Env scrub
Not proven by the spike prompt. With `bypassPermissions`, the two original commands were refused by a Bash permission check in all four runs ("A variable in this command can't be checked before it runs"; "env ... requires approval"), so they printed nothing. A retry with a script file (`sh check.sh`, `allowedTools: ['Bash']`) did run: it printed `canary=canary-visible` and `0`. So `SPIKE_CANARY` passed through, and no line matching `oauth|anthropic_api` was in the Bash child env. Caveat: the run itself authenticates via the keychain, so no OAuth variable existed to scrub in the first place. Keep the Task 7 guards as the real protection. Also note `bypassPermissions` did not bypass the Bash checks here, so the engine must set `allowedTools` explicitly and run commands from script files where it needs variables.

## 4. Code Mode
No visible difference headless. `init.tools` was 25 in both, the tool-use list was `Bash, Bash` in both, and no code-execution tool appeared. Cost was lower on the Code Mode run ($0.011 against $0.131), but that is cache warmth (68k cache-read tokens, no cache creation), not Code Mode. Recommended default for the `CODE_MODE` variable: `0` (off), since there is no measured benefit.

## 5. apiKeySource and modelUsage
`init.apiKeySource` is `"none"` (claude.ai login, no API key). `modelUsage` is keyed by model id and gives per-model `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, `webSearchRequests`, `costUSD`, `contextWindow`, `maxOutputTokens`, `thinkingTokens`, plus `canonicalModel`, `provider`, `costBasis`. Example (sonnet run): `claude-sonnet-5-5` input 4, output 420, cacheRead 37881, cacheCreation 30692. Cost per run: sonnet $0.131, opus $0.356, fable $0.712 (list-price basis, not billed on the plan).

## 6. rate_limit_event, all types seen
Top-level `rateLimitType`: `five_hour` only. Window keys under `unifiedWindows`: `five_hour`, `seven_day`, `seven_day_overage_included`. Field names are listed in section 2.

## 7. Code against the findings
- `normUtil` (governor.ts:9): matches for a 0 to 1 scale (passes through, divides only above 1). The weak point is a true 1% on a 0 to 100 scale reading as 100%. Fine for the observed fractions.
- `resetDate` (governor.ts:10): matches. Seconds are multiplied by 1000, and the `> 1e12` guard keeps milliseconds working.
- `recordRateLimit` (governor.ts:80, not asked but affected): MISMATCH. It reads `info.utilization`, which does not exist at top level, so utilization is always null and the gate's percent cap never fires. It also stores only the top-level type (`five_hour`) with the five-hour reset, and the `seven_day` boost-end branch (governor.ts:82) never runs, because `rateLimitType` is never `seven_day`. Fix: iterate `info.unifiedWindows`, record one row per window key using that window's `utilization`, `resetsAt` and `status`, and drive the boost end from `unifiedWindows.seven_day.resetsAt`.
- `MODEL_IDS` (roles.ts:12): matches (aliases `fable`, `opus`, `sonnet` all resolve). `haiku` is untested. Optional hardening: map to `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`.
