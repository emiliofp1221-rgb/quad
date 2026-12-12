---
name: quad-a11y-patterns
description: The accessibility patterns already in Quad's code (live regions, field errors, focus on step change, tabs, dialogs, focus rings, reduced motion), with file references, so new work reuses them and reviews can point at them. Load it when you design, build or review anything people use with a keyboard or screen reader.
---

# Accessibility patterns Quad already uses

Reuse these before inventing one. A review finding that says "do it the way `AuthPage.tsx` does" is one the builder
can act on. Line numbers are as of 2026-12-11; search for the names if they moved.

## Errors and announcements

- **An error region that is always there.** `src/auth/AuthPage.tsx:106`: the region exists before any error, so screen
  readers are already watching it when one lands. It is visually hidden and empty until then, and re-keyed per error
  so the same message twice is announced twice:
  ```tsx
  <div id={errorId} role="alert" className={error ? 'auth-error' : 'visually-hidden'}>
    {error && <span key={errorSeq}>{error}</span>}
  </div>
  ```
  The inputs point at it only while it has text: `aria-describedby={error ? errorId : undefined}` with
  `const errorId = useId()`. Covers `/login`, `/signup`, `/join/:token` and `/counselor-invite/:token`.
- **An error under one field.** `src/auth/OnboardingPage.tsx:333-343`: the input gets
  `aria-invalid={pasteError ? 'true' : undefined}` and `aria-describedby={pasteError ? 'paste-error' : undefined}`;
  the message is `<span id="paste-error" role="alert" className="field-error">`. Editing clears all three.
- **An error inside a dialog.** `src/app/SettingsPage.tsx:845`: the dialog's error slot is `role="alert"`
  (`className="field-error"`), so "We couldn't delete all of your uploaded files…" is heard.
- **Polite updates that aren't errors.** Toasts render in `<div className="toast-region" aria-live="polite">`
  (`src/components/ui.tsx:80`); use `useToast()` rather than a new region. `src/app/notes/NotesPage.tsx:84` does the
  same for a board hint.
- **Hidden but read.** `.visually-hidden` in `src/styles/base.css:210`. Use it for text a screen reader needs and
  sighted users don't.

## Focus

- **Move focus to the new content when a step replaces the page.** `src/auth/OnboardingPage.tsx:48-60`: each step's
  `<h1 ref={headingRef} tabIndex={-1}>`; `goToStep()` sets a flag and the effect on `[step]` focuses the heading only
  when the flag is set, so loading or auto-resuming doesn't steal focus. `src/styles/app.css:170`
  (`.flow-card h1[tabindex='-1']:focus`) drops the ring on the heading, since it is not a control.
- **Don't pull the rug.** An auto-advancing carousel pauses while focus is inside it:
  `if (document.activeElement?.closest('.ed-tour')) return` (`src/marketing/StudentsMarketing.tsx:423`). Anything
  that re-renders on a timer must not remount the element someone is focused on.
- **Visible focus.** One global rule, `:focus-visible` in `src/styles/base.css:93`, draws `--focus-ring`. Don't
  remove outlines locally; a component with its own `box-shadow` covers this ring (item #8 is changing it to an
  outline).
- **Busy buttons.** A button that becomes `disabled` while it works drops keyboard focus to the page. Item #26 (open)
  uses `aria-disabled` plus an early return instead; prefer that for new work.

## Widgets

- **Tabs.** `role="tablist"` (with an `aria-label` when there is no visible heading) and `role="tab"` buttons with
  `aria-selected`: `src/app/SettingsPage.tsx:951`, `src/app/PeoplePage.tsx:197`, `src/app/notes/NotesPage.tsx:755`,
  the tour dots at `src/marketing/StudentsMarketing.tsx:628` (icon-only tabs named with `aria-label={s.place}`).
  Item #17 (open) adds arrow-key movement to the counselor desk tabs.
- **Dialogs.** `Dialog` in `src/components/ui.tsx:110` gives `role="dialog"`, `aria-modal="true"`, Escape and backdrop
  click to close, and a Close button with `aria-label="Close"`. On `main` it does not yet move focus in, trap Tab, or
  return focus on close (item #26 is adding that). Use `Dialog` or `ConfirmDialog`, never a new modal, so every
  dialog gets the fix.
- **Icon-only buttons** need a name: `aria-label="Close"`, `aria-label="Dismiss"` (`ui.tsx`). Decorative icons and
  the logo are `aria-hidden` (`src/components/QuadMark.tsx:4`, `<t.icon aria-hidden />` in the Settings tabs); the
  visible text next to them is the name.
- **Real elements.** Buttons are `<button>`, navigation is `<Link>`/`<a>`, inputs sit in `<label className="field">`
  with a `field-label` span. ARIA only where HTML can't say it.

## Motion and colour

- `prefers-reduced-motion`: a global rule in `src/styles/base.css:238` shortens every animation and transition; code
  that animates in JavaScript checks it itself (`src/components/confetti.ts:8`,
  `src/marketing/StudentsMarketing.tsx:374`).
- Colours come from `src/styles/tokens.css`. Text needs 4.5:1, large text and controls 3:1. Never show state by colour
  alone: a coloured chip (`.chip-reach`, `.chip-target`, `.chip-safety` in `src/styles/ui.css`) needs its word.

## Testing these

Playwright can check most of them without a screen reader: `toBeFocused()`, `toHaveAttribute('aria-describedby', id)`,
`getByRole('alert')`, the computed style of the focus ring, and a `MutationObserver` count for repeat announcements
(`tests/a11y-form-errors.spec.ts`). Say when you didn't run a real screen reader.
