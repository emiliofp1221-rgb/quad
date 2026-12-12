---
name: quad-codebase-map
description: Where things live in Quad's code and how the app is wired - routes, pages, shared UI, styles and tokens, copy constants, auth, accounts, invites, sharing, billing - and what not to touch. Load it when a job needs you to find or change code you haven't read this shift.
---

# Finding your way in Quad

Start with `docs/quad/field-guide.md`. It is the maintained map (directory table, the people and permission model,
the kinds of spec, known gaps). This skill adds how to search and the conventions that keep changes small. If the
guide is wrong, say so in your change or file a bug; don't work around it silently.

## Find before you build

- A route → `src/App.tsx` (every `<Route path=…>`), then the page file it names. Signed-in pages are under `/app` and
  `src/app/`; public pages under `src/marketing/`; sign-in, sign-up, join and onboarding under `src/auth/`.
- A word on screen → `grep -rn "<the words>" src`. If it comes from a constant (`AUTH_MESSAGES`, `src/lib/*-copy.ts`,
  `ROLE_LABELS`, `MODULE_LABELS`, `NAV`), change the constant, not the screen.
- A table → `grep -ln "create table public.<name>" supabase/migrations` for its columns and the first policies, then
  `grep -ln "<name>" supabase/migrations` for every later change. Its row type is in `src/lib/types.ts`.
- Who may do something → the policies on the table (`can_view`, `can_comment`, `can_edit`, `is_owner`), mirrored for
  the UI by `defaultPerm()` and `useWorkspace()` (`src/lib/workspace-context.tsx`).
- A shared piece of UI → `src/components/ui.tsx` (`Dialog`, `ConfirmDialog`, `Menu`, `useToast`, `EmptyState`,
  `Spinner`, `Avatar`) and the classes in `src/styles/ui.css` (`.btn`, `.btn-primary`, `.btn-secondary`,
  `.btn-ghost`, `.btn-danger`, `.btn-icon`, `.field`, `.field-label`, `.field-error`, `.card`, `.chip-*`, `.tabs`,
  `.seg`, `.empty`).
- A colour, size or spacing → `src/styles/tokens.css`, section 2 (semantic names: `--brand`, `--accent`,
  `--surface-card`, `--border-subtle`, `--danger`, `--text-link`) and sections 3 to 7 (`--text-*`, `--space-*`,
  `--radius-*`, `--shadow-*`, `--dur-*`). Section 8 is a legacy alias layer (`--moss`, `--paper`, `--ink`) kept so old
  CSS works; don't add new uses.

## Conventions that keep changes small

- Match the file you're in: its components, names and patterns. Reuse before adding; a new component or dependency
  needs a reason in the summary.
- Logic a spec must import lives in a module with no Supabase import (`src/lib/billing-prices.ts` split out of
  `billing.ts`, `src/lib/exportTables.ts` in item #12, `src/lib/account-copy.ts`), so tests load it without a client.
- Security-sensitive client code (`src/lib/supabase.ts`, `src/lib/supabase-guest.ts`) has long comments explaining why it is shaped that way (PKCE, separate guest storage key, no URL detection). Read the
  comment before touching it; the security check will.
- Server code in `api/` never trusts a user id from the request: `requireUser()` in `api/_lib/auth.ts` reads it from
  the token.
- Some files are edited by more than one open change (item #26 and item #16 both edited the delete dialog in
  `src/app/SettingsPage.tsx`). Merge `origin/main` before you open a change, and say in the summary when you know of
  another open change in the same file.

## Don't touch

- `.env*` files: never read, print, edit or name them in a command.
- `company/harness/`, `dashboard/`, `.github/`, `.claude/`, `company/checks.json`: locked; the owner changes them.
- `main`: only the release tool merges.
- Existing migrations: never edit one; add a new file (`quad-migrations`).
- Anything outside your plan: file it with `file_bug` or `file_idea`.
