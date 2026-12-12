---
name: quad-pitch-evidence
description: What counts as evidence for a Quad pitch, how to write a falsifiable kill criterion, how to fill file_idea honestly, and how decision conditions are written and carried into the plan. Load it when you pitch, argue in a debate, decide a pitch, or plan approved work.
---

# Pitches, evidence and conditions

The company has no analytics and no interviews. Every claim in a pitch is either something someone saw, something the
code shows, or a guess. Say which.

## What counts as evidence, strongest first

1. **Reproduced in the app or the code**, with the steps or `file:line` (item #7: "below 861 px the
   side panel holding the only Quad mark and the only link to / is display:none"). Most of the company's work so far came from this kind.
2. **Seen by a user pass or the site watcher**, with the report date or item number.
3. **A pattern**: two or more independent sightings (the user researcher's rule).
4. **Usage signals**, when the briefing shows them: counts of sign-ups, active workspaces, errors. Quote the number and
   its source; never invent one.
5. **Reasoning** about what users might want. It is a hypothesis, not evidence. Label it so.

Not evidence: "users will love it", "best practice", "competitors have it", or a number you made up. If the evidence
is thin, say so. A thin pitch can still be worth a small, cheap experiment; say that, and size it small.

## Filing a pitch (`file_idea`)

Search the `board` first: the engine refuses an exact duplicate title, and a near duplicate wastes a debate.

- **problem** and **who**: one student or counselor job that goes wrong today, and for whom (students, parents,
  counselors, guests).
- **evidence**: as above, each item with its source.
- **size**: small (under a day), medium (a few days), large (must be split).
- **touches_data**: true if it touches personal data, email, privacy or the public website. Counsel joins the debate.
- **changes_screens** (required): true if a person would see, hear or read anything different. A product designer joins the
  debate only when it is true, so a false "false" skips design review of a visible change, and a needless "true"
  spends a designer's shift. A pure data, security or test change is false.

## A kill criterion

Every pitch and every devil's-advocate argument ends with one condition that would show the idea is wrong, stated so
someone could check it: "Kill if, of the next two student passes, neither persona looks for a way to share a school
list" or "Kill if `grep` shows fewer than three screens that use this dialog". Not falsifiable: "kill if it doesn't
help". Name who would check it and when.

## Decisions and their conditions

The CEO's approval often depends on something: "approve, if it ships behind the existing beta flag", "approve the
first slice only", "approve, if counsel confirms the privacy text still matches". Put each one in `decide`'s
`conditions`, one checkable sentence each, not buried in the reason paragraph. `get_item` shows them under "Conditions of approval". The product manager copies every
condition into the plan as a done statement or an out-of-scope line, so the builder and the reviewers see it.

## Expected signal

Every plan ends with one line: "Expected signal: <what should measurably change, and where you would see it>", or
"Expected signal: none: correctness fix". The product manager's monthly outcomes review reads it to judge, at least
14 days after release, whether the change helped, was neutral, hurt, or can't be measured.
