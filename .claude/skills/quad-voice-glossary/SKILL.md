---
name: quad-voice-glossary
description: Quad's voice and its one-word-per-thing glossary, drawn from the real copy in the code. Load it when you write or review any text a person reads in Quad or on its website - labels, buttons, errors, empty states, marketing.
---

# Quad's voice and words

## The voice

Plain and warm, in the second person, in short sentences a 14-year-old reads easily. Say what happened and what to
do next. Many readers are students applying for the first time, often on a phone; the rest are parents and
counselors with little time. Neither should have to decode anything.

The best of Quad's own copy, to imitate:

- `AUTH_MESSAGES` (`src/auth/authErrors.ts`): "That email and password don’t match. Check them and try again." /
  "We couldn’t reach Quad. Check your connection and try again." / "There’s already an account with that email.
  Sign in instead." What happened, then what to do; no blame, no backend words.
- `FILES_NOT_DELETED_MESSAGE` (`src/lib/account-copy.ts`): "We couldn’t delete all of your uploaded files, so your
  account has not been deleted. Some files may already have been removed. Please try again." Honest about a partial
  result.
- `src/auth/JoinPage.tsx`: "This invite has expired. Ask for a fresh link."
- Empty states name the thing and offer the first step: "No schools yet" with "Add your first school".

Older copy that falls short, so don't copy it: toasts such as "Upload failed" and "Could not save"
(`src/app/MaterialsPage.tsx` and others) say nothing about what to do next. Fix one only when your change touches it.

## Rules

- Buttons say what they do: "Create account", "Add your first school", "Use invite link", "Delete my account". Never "Submit",
  "OK" or "Click here".
- Errors: what happened, then the next step. No "An error occurred", no codes, no raw backend text (the reason
  `friendlyAuthError()` exists). No exclamation marks in errors.
- Honest: never promise admission results. "Never", "always", "guaranteed", "free", "secure", "private" only when the
  claims checker could prove them for every reader (item #4 removed "students never pay" because a self-pay price
  exists; item #6 removed "and never will be" about AI).
- Curly apostrophes and quotes in strings people read: `don’t`, `couldn’t`, `There’s`.
- Sentence case for headings and buttons ("Name your workspace", "Save changes").
- Cut: filler ("simply", "just", "easily", "in order to"), inflated words (seamless, unlock, elevate, empower,
  journey, leverage, robust), "not X but Y" contrasts, stacked adjectives, forced lists of three, dashes everywhere.
- New strings live in a constant in `src/lib/<area>-copy.ts` (or next to an existing set such as `AUTH_MESSAGES`), so
  specs assert the constant and the copywriter edits one place.

## One word per thing

| Thing | Say | Not | Source |
|---|---|---|---|
| The people in a workspace (database role key → word) | Student, Parent, Counselor, Other, Observer | owner, supporter, advisor, teacher, viewer | `ROLE_LABELS`, `src/lib/permissions.ts` |
| A parent choosing their role in onboarding | Parent / guardian | | `src/auth/OnboardingPage.tsx:25` |
| The shared space for one student | workspace | account, space, team, project | "Name your workspace" |
| The pages | Today, Students, Essays, Schools, Planner, People, Notes, Profile, Materials, Aid & costs, Decisions, Messages, Settings | Dashboard, Chat, Documents | `NAV`, `src/app/AppShell.tsx:179` |
| Permission rows in the access grid | Schools, Planner & Materials, Essays, Profile, Aid & costs, Decisions, Document vault, Notes | | `MODULE_LABELS`, `src/lib/permissions.ts` |
| A link that adds someone to a workspace | invite link | invitation URL, join link | `src/lib/invites.ts`, `/join/:token` |
| The short code alternative | join code | invite code, PIN | `PeoplePage.tsx` |
| A link that lets a non-member see one essay | share link | public link | `src/lib/shares.ts`, `/essay/:token` |
| The paid plan | Quad Plus | Premium, Pro | `src/marketing/PricingMarketing.tsx` |
| Getting in | Sign in; Create account; Continue with Google | Log in, Sign up (as a button), Register | `src/auth/AuthPage.tsx:161` |
| Electronic mail | email | e-mail | |
| A student's colleges | school list, schools | college list, universities | |

Before you object to a term or add a new one, check how Quad already says it: `grep -rn "<term>" src`. If two words
are in use for one thing, pick the one the nav or `ROLE_LABELS` uses and say so in your finding.
