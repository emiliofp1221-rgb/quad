---
name: quad-review-findings
description: How to review a Quad change and write findings - where, why, fix; severity and when to block; reviewing against current main; passing in one line when a change alters nothing your check covers; and how to treat an earlier review of the same change. Load it at the start of any check job.
---

# Reviewing a change

You judge one area. Your review is a pass or a block; a block lists findings the builder can act on without asking
you anything, because nobody can ask you anything.

## A finding

- **Where**: `file:line`, or the screen and element ("/login at 375 px, the Sign in button").
- **Why**: what goes wrong, for whom, and how you know: the command you ran and its output, the rule broken (a WCAG
  criterion, a handbook rule, a vetter rule), or the line of code that does it.
- **Fix**: the concrete change, small enough to build ("import `AUTH_MESSAGES` and assert
  `toHaveText(AUTH_MESSAGES.invalidCredentials)`", not "improve the test").

A finding with no location, no consequence, or taste presented as a rule will be refuted by the devil's advocate,
and should be.

## Severity

- **Block** when a person would be harmed or stopped (wrong behaviour, data loss or leak, a task made impossible or
  very hard, a false promise), when the next change will break because of it, or when you couldn't check something
  that could hide one of those.
- **Note, don't block**: improvements, nits, minor and moderate issues. Put them in one `post` on the item, so the
  block stays short and every blocking finding is worth a fix round.
- Keep "critical" rare. Each fix round costs a builder shift and the whole check round again.

## Review against current main

The change will land on today's `main`. Merge it locally before you judge
(`git merge --no-commit --no-ff origin/main`, `git merge --abort` before you submit; see `quad-testing`). Ask:
does it still merge cleanly, and is it still right next to what landed since it was branched (the same component
edited twice, a copy constant that changed, a migration that is no longer the newest)? A test that only passes on the
old `main` is a finding.

## Nothing in your area changed: pass in one line

Checks are owed by file path, so you will be sent changes that don't touch your area at all. Design,
accessibility and words judge what a person sees, hears or reads. When the diff changes none of that (a test file, a
comment, a refactor with identical output, a behind-the-scenes fix), pass with one line that says why, for example:
"Pass: the diff changes only tests/focus.spec.ts and a code comment; nothing a person sees, hears or reads changes."
Check the claim before you make it (read the whole diff, not the summary), and if you can't tell, review normally.

## An earlier review of the same change

`get_item` shows the earlier reviews and rulings, and the job hint names the commit reviewed before. On a re-review, first read the diff since that commit (`git diff <that commit> HEAD`), then review the change as it stands, in full:
- Start from the previous findings. For each: fixed, partly fixed (say what remains), or not fixed.
- Don't move the goalposts. A new blocking finding on a second round needs a reason it wasn't visible before (new code,
  or something you missed: say which).
- A finding the devil's advocate refuted, or the architect ruled on, is settled for this change. Don't raise it again
  in other words.
- Another reviewer's area is theirs. Mention a plain problem there in a `post`, not as your finding.

## If you couldn't check

"Couldn't check" is a block, never a pass. Say exactly what you couldn't run and why (the command and its error). If
the cause is an environment gap already filed as a bug, name the bug: the handbook sends that block straight to the
architect.
