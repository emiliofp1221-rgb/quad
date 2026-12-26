# Design rules

The rules for Quad's new look. Cite them by number, for example "rule T1", when
you design, build or review a screen.

**The direction: roomy, plain, one clear next step.**

Only buttons and form fields in the app follow these rules so far. Buttons: C1,
P1, P2 and P3 (#203, [pictures](revamp/buttons-203/README.md)), the essay
toolbar's included (#206, [pictures](revamp/toolbar-206/README.md)). Fields: C2,
C4, P1 and P2 (#204, [pictures](revamp/fields-204/README.md)). Where the tables
say what those rules still need, these have it. `.btn-sm`, `.btn-icon-sm` and
cards don't yet, and compact fields (permission menus, money fields, status
menus) are 30 to 32px with a mouse. The other rules describe where the look is
going. Changing a token value, a shared piece or a live screen each needs its own
approval (work item #194).

## Where the rules come from

We mocked two screens, sign-up and a student's Today, at 375 px and 1360 px, in
two versions. **Version A** changes only the values of tokens and shared pieces.
**Version B** changes the layout too. The design critic then compared today's
screens with version A as unlabelled pairs.

**Version A won, so the rules follow version A.** The critic preferred it on both
screens at both widths, and named four improvements on each. No text lost
contrast. The smallest text grew from 12 to 13px on sign-up, and from 9.5 to
10.5px on Today.

| Screen | Phone, 375 px | Laptop, 1360 px |
|---|---|---|
| Sign-up | [today](revamp/shots/signup-375-today.png) · [A](revamp/shots/signup-375-a.png) · [B](revamp/shots/signup-375-b.png) | [today](revamp/shots/signup-1360-today.png) · [A](revamp/shots/signup-1360-a.png) · [B](revamp/shots/signup-1360-b.png) |
| Today | [today](revamp/shots/today-375-today.png) · [A](revamp/shots/today-375-a.png) · [B](revamp/shots/today-375-b.png) | [today](revamp/shots/today-1360-today.png) · [A](revamp/shots/today-1360-a.png) · [B](revamp/shots/today-1360-b.png) |

The pages behind the pictures: sign-up [A](revamp/signup-a.html) and
[B](revamp/signup-b.html), Today on a phone [A](revamp/today-375-a.html) and
[B](revamp/today-375-b.html), Today on a laptop [A](revamp/today-1360-a.html) and
[B](revamp/today-1360-b.html). Version A's values are in
[a.css](revamp/a.css). [The folder's README](revamp/README.md) says how to open
and retake them.

**How far to trust this**
- It is our own judgement, not user evidence. No student or counselor has seen
  the versions.
- The comparison was unlabelled, not blind. The critic had read version A's
  design and recognised it in all four pairs.
- **Neither screen gained a clearer next step.** New values alone don't give one.
  Each screen needs its own layout work for that.
- Version B was built after the verdict. Nobody has compared it with anything,
  so it is an idea to draw on and not a source of rules.
- Version A has faults. On Today, the tiny lane labels now sit above bigger
  headings for less important sections. Phone pages are longer. One more section
  tab is cut off at 375 px. On a laptop, sign-up's terms line wraps to two lines
  where it used to fit on one.
- **Making the main button ivy was not an improvement in itself.** It matches
  sign-up, but orange (clay in the code) stood out more on Today, because ivy is
  also the colour of every link there.
- **P4 comes from the chosen direction, not from the comparison.** Today's
  screens and version A both have one filled button per screen already.

## The rules

**Token today** is the token to use now. **Needs a new token or value** means the
rule can't be met until that change is approved. Most of the new values are
version A's. Three changes came from the reviews afterwards, and nobody has seen
them drawn: C1's hover and pressed colours, C3's darker placeholders, and C4's
focus outline.

### Type

| Rule | Token today | Needs a new token or value |
|---|---|---|
| **T1. Words are never below 12px.** | `--text-xs` (12px) is the smallest step that meets it | New value: `--text-2xs` from 11 to 12px. The hard-coded sizes below must move too |
| **T2. Body text and labels are 15-16px.** | `--text-base` (15px). `--text-md` (16px) also fits, but only until T3 makes it 17px | New value: `--text-base` from 15 to 16px. From then on it is the only token for body text and labels. `.field-label` and `.field-check` use `--text-sm` today and must move to `--text-base` |
| **T3. The other sizes up to `--text-lg` go up by 1px too.** | `--text-xs`, `--text-sm`, `--text-md`, `--text-lg` (12, 13, 16, 19px) | New values: 13, 14, 17, 20px. `--text-xl` and above stay. At 17px, `--text-md` is no longer for body text or labels |
| **T4. Page titles are in Newsreader. The interface is in Hanken Grotesk.** | `--font-display` for titles, `--font-ui` for the interface | None for page titles. Dialog titles, empty-state titles and `.kv .v` figures also use `--font-display` today, and so do some card and section titles in `app.css`. Version A didn't show them, so leave them until a screen that uses them is designed |
| **T5. Essays and quoted words stay in Newsreader.** They are someone's writing. | `--font-editorial` | None. Today's lanes and opening line also use this token; moving them is that screen's own work |
| **T6. Dates, times and facts are in Hanken, not the typewriter face.** | None: `--font-meta` is JetBrains Mono | New value: `--font-meta` becomes `--font-sans`. This was judged on Today only. Before it ships, check that columns of numbers still line up |
| **T7. Section headings are 20px, semibold and in sentence case,** with no small capitals and no black rule above. | `--font-ui`, `--fw-semibold`, `--text-primary` | New value: `--text-lg` at 20px, and `.rule-head` must use it |

### Colour

No new colours. These are the roles.

| Rule | Token today | Needs a new token or value |
|---|---|---|
| **C1. The main action is ivy, with white text.** | `--brand` at rest, `--brand-hover` on hover, `--brand-active` when pressed, `--on-brand` for the text | `.btn-accent` is clay today. It needs `--brand` at rest, `--brand-hover` on hover and `--brand-active` when pressed. Keep its text on `--on-accent` (see "Before you build", item 3) |
| **C2. Field labels and headings use the main text colour.** | `--text-primary` | None. `.field-label` and `.field-check` use a grey today |
| **C3. Supporting text is a grey that still reads at 4.5:1.** | `--text-secondary`, or `--text-muted` as the lightest | None. `--ink-3`, `--stone-500` and `--stone-400` are for borders and icons only. Placeholders, `.kv .v.none` and other words in `app.css` still use them, and must move to `--text-muted` |
| **C4. A field's edge is easy to see:** at least 3:1 against what is around it. | None. `--border-default` is 1.60:1 on white | New token for a field border, set to `--stone-500`: 4.04:1 on white, 3.80:1 on the page colour. Ship it together with a stronger focus style: a focused field also gets the 2px `--focus-color` outline. With the darker edge, the change to ivy is only 1.89:1 (4.77:1 today) and the soft ring is 1.96:1 on white |

### Space and corners

| Rule | Token today | Needs a new token or value |
|---|---|---|
| **S1. Space groups things.** Add space first. Use a line or a box only when space isn't enough. | `--space-*` | None |
| **S2. A label sits 8px from its field. A list row has 16px above and below.** | `--space-2`, `--space-4` | None. `.field` has 6px and `.row` has 12px today |
| **S3. Corners are soft:** 12px on buttons and fields, 16px on cards. | `--radius-md`, `--radius-lg` (10, 14px) | New values: `--radius-sm`, `--radius-md`, `--radius-lg` from 6, 10, 14 to 8, 12, 16px. `.btn-lg` uses `--r-md` (`--radius-lg`) today and must move to `--radius-md`, or it gets 16px corners |
| **S4. Cite `--radius-*`, never `--r-*`.** The old names are one step off: `--r-md` is `--radius-lg`. | `--radius-*` | None. Nothing is being renamed |

### Buttons, fields and floating things

| Rule | Token today | Needs a new token or value |
|---|---|---|
| **P1. On touch screens, buttons and fields are at least 44px high.** Version A uses 48px for fields and large buttons. A checkbox and its label together make a 44px row. | None: `ui.css` writes heights as plain numbers | New tokens for control heights: 40, 44 and 48px |
| **P2. With a mouse, buttons are 40px high. Fields and large buttons are 44px.** Icon buttons are 36px. | None, as above | The same new tokens, and one for 36px |
| **P3. Shadows are only for things that float:** menus, dialogs, toasts, and anything being dragged. | `--shadow-md`, `--shadow-lg`, `--shadow-xl` | None. Resting buttons and cards must drop `--shadow-xs` and `--shadow-sm` (old names `--shadow-1`, `--shadow-2`) |
| **P4. One filled button per view.** Every other action is outlined, or a quiet link. | None: this is about composition, and no token can enforce it | None. Designers and reviewers check it |

**The exception to P1:** a link inside a sentence keeps the height of its line. A
link that stands alone, such as "Open the draft", is 44px high on touch screens.

## What the comparison did not test

The rules above cover these pieces, but no mock showed them. Treat each one as
undecided until a screen that uses it has been designed and reviewed.

- **Cards, dialogs, menus, toasts, chips, tabs, tables and empty states.** The
  designer proposes 24px of padding inside cards, up from 18px (`--space-6`).
- **Small buttons** (`.btn-sm`, 34px on touch) and small icon buttons
  (`.btn-icon-sm`, 26px). Both break P1 today.
- **`.select` and `.textarea`.** They must match `.input`; version A changed only
  `.input`.
- **Space between sections, page margins and page width.** These are set in
  `app.css`, which version A didn't touch. S1 gives the principle, not the
  amounts.
- **Segmented controls and switches.** The selected segment and the switch knob
  have a resting `--shadow-1` (`ui.css` 651 and 674). P3 doesn't settle them.
- **Cards that lift on hover** (`.card-hover`, `ui.css` 278). Whether that counts
  as floating is undecided.
- **Every other screen and role.** Only sign-up and a student's Today were drawn,
  so nothing here was judged on a counselor's, parent's or guest's screen.
- **Other widths.** Only 375 and 1360 px were drawn. Check 320 and 430 px too.
- **States.** Hover, focus, pressed, error, loading, long text and long lists.

## What won't follow a token change

Changing `tokens.css` does not reach any of these. Each needs its own edit.
Counted at `e3bcd1b`.

**25 font sizes hard-coded between 9 and 11px.** List them again with
`grep -rnE "font-size: *(9|10|11)(\.[0-9]+)?px" src --include=*.css`.

| File | Where |
|---|---|
| `src/styles/app.css` (13) | `.bell-dot` 663, `.cal-tally` 1864, `.essay-mini-cell span` 2202, `.uc-banner-mark` 2445, `.yjs-caret-label` 4162, `.chat-unread` 5190, `.brief-item .eyebrow` 5771, `.brief-foot` 5903, `.desk-item .off` 5972, `.mast-count` 6269, `.clane .eyebrow` 6626, `.cfig .l` 6693, `.table.ledger th` 6724 |
| `src/styles/ui.css` (6) | `.avatar` 362, `.avatar-sm` 378, `.table th` 695, `.kbd` 982, `.tag` 1355, `.kv .k` 1390 |
| `src/marketing/marketing.css` (6) | `.mock-date` 653, `.mock-chip` 668, `.mock-ava` 703, `.mk-sheet-old table` 1996, `.ed-ava` 2695, `.cm-sheet table` 3209 |

One more is set in rem, so that search misses it: `.version-tab-badge`,
`app.css` 2800, `0.62rem` (about 9.9px).

On Today, `.brief-item .eyebrow` and `.brief-foot` are why version A still has
10.5px text and does not meet T1.

**Four controls stay under 44px on touch in version A.** In the masthead, the
account button is 28px high and the workspace switcher about 32px. The Quad link
on sign-up is 31px and the skip link 41px.

**480 inline `style={{ }}` uses in 53 files.** Some are fine: they set something
only the code knows, such as a column template. They have not been sorted. List
them again with `grep -rc "style={{" src --include=*.tsx | grep -v ":0$"`.

| Uses in each file | Files under `src/` |
|---|---|
| 54 | `app/ProfilePage.tsx` |
| 46 | `app/MaterialsPage.tsx` |
| 36 | `app/essays/workbench/EssayWorkbench.tsx` |
| 29 | `marketing/CounselorsMarketing.tsx` |
| 24 | `marketing/StudentsMarketing.tsx` |
| 23 | `app/schools/SchoolDetailPage.tsx` |
| 16 | `app/schools/SchoolsPage.tsx`, `app/students/StudentDetailPage.tsx` |
| 15 | `app/AidPage.tsx` |
| 14 | `app/essays/EssaysPage.tsx` |
| 13 | `app/essays/workbench/ShareDialog.tsx` |
| 12 | `app/DecisionsPage.tsx`, `app/dash/ParentDashboard.tsx`, `app/guest/GuestEssayPage.tsx` |
| 10 | `app/TasksPage.tsx`, `app/billing/AddStudentDialog.tsx`, `app/essays/ActivityWritingPage.tsx` |
| 8 | `app/CalendarPage.tsx` |
| 7 | `app/AppShell.tsx`, `app/dash/CounselorDashboard.tsx`, `app/dash/StudentDashboard.tsx`, `app/essays/EssayInfoDialog.tsx` |
| 6 | `app/BragSheetPage.tsx`, `app/billing/BillingSection.tsx` |
| 5 | `app/essays/workbench/RequestReviewDialog.tsx`, `app/notes/NotesPage.tsx`, `components/ui.tsx` |
| 4 | `app/ChatPage.tsx`, `app/PeoplePage.tsx`, `app/PlannerPage.tsx`, `app/dash/TeacherDashboard.tsx`, `app/essays/workbench/DueDateDialog.tsx`, `app/essays/workbench/EssayNotes.tsx`, `auth/AuthCallback.tsx`, `components/CommentThread.tsx` |
| 3 | `app/EventDialog.tsx`, `app/dash/parts.tsx`, `app/students/StudentsPage.tsx`, `auth/AgeConfirmPage.tsx`, `auth/CounselorJoinPage.tsx`, `auth/JoinPage.tsx` |
| 2 | `app/essays/UCPiqPage.tsx`, `components/DatedRow.tsx`, `components/RoleDisclosure.tsx` |
| 1 | `App.tsx`, `app/JoinWorkspaceDialog.tsx`, `app/SettingsPage.tsx`, `app/essays/workbench/SpellPopover.tsx`, `auth/AuthPage.tsx`, `auth/OnboardingPage.tsx`, `auth/ageGate.tsx`, `components/StickerCost.tsx`, `marketing/MarketingLayout.tsx` |

## What must not get worse

These protections stay. A change that weakens one is wrong even if it follows
every rule above.

- **Contrast.** Text keeps at least 4.5:1, and no text drops below the fixes of
  #107 and #108 recorded in `src/styles/tokens.css`. `--text-muted` is the
  lightest colour for words (C3 says what still breaks this). White text sits on
  `--accent-fill`, never `--accent`. Warning words use `--warning-text`. The guards are `tests/contrast-108.spec.ts`,
  `tests/text-muted-contrast.spec.ts` and
  `tests/text-muted-contrast-browser.spec.ts`. The first two read the stylesheets
  as text, so renaming a token turns them red.
- **Focus.** Every control shows the 2px outline in `--focus-color`
  (`:focus-visible` in `src/styles/base.css`). Fields show a ring and an ivy edge
  instead (`.input:focus` in `src/styles/ui.css`). Dropping a resting shadow must
  not drop either one, and a darker field edge needs a stronger focus style (C4).
  On dark green panels the outline is `--paper`, because ivy is only 1.31:1 there
  (`src/styles/app.css` 24-27). The guards are `tests/focus.spec.ts`,
  `tests/focus-clip.spec.ts` and `tests/masthead-focus-clear.spec.ts`. The last
  keeps focused controls clear of the sticky masthead.
- **Zoom.** Never block zoom. Fields on phones keep text of at least 16px, or
  iPhones zoom the page when one is tapped (`src/styles/ui.css`, the 900px
  block). Pages still fit without sideways scrolling when zoomed.
  `tests/app-pages-reflow.spec.ts` and `tests/masthead-reflow.spec.ts` check this
  at 320 px.
- **Reduced motion.** The `prefers-reduced-motion` block in `src/styles/base.css`
  stays. Motion started in code checks the setting itself, as
  `src/components/confetti.ts` does.

## Marketing stays as it is

The public website stays visually unchanged until roadmap goal 4. It reads the
same `tokens.css` and uses shared pieces such as `.btn`, so a new value would
show there too. Any change to token values or shared pieces has to hold the
website at today's values, and prove it with before and after pictures.

## Before you build from `a.css`

It is a mock, and copying it into the app would cause these faults:

1. Its `.golink` rule makes every such link 44px high on touch, including links
   inside a sentence (`.brief-aside`). Leave those alone.
2. Its `.btn-accent` is ivy at rest, but still turns clay on hover and when
   pressed. C1 names the right steps.
3. Once `.btn-accent` is ivy, it looks the same as `.btn-primary`. Pick one.
   - If `.btn-accent` stays, keep its text colour as `--on-accent` (also white):
     `tests/contrast-108.spec.ts` checks for that name. If it goes, that spec
     needs a reviewed change, never a weaker one.
   - Look for views that show both, because they would get two identical filled
     buttons and break P4. In `app/billing/BillingSection.tsx`, "Add a student"
     and "Subscribe" sit side by side. `app/schools/SchoolsPage.tsx` and
     `app/PeoplePage.tsx` use both classes too.
4. Its `.avatar` size also overrides `.avatar-sm` and `.avatar-lg`.
5. Its checkbox is 20px with a 10px gap, so an error under it
   (`.field-check + .field-error`) needs 30px of padding, up from 24px.
6. It removes the black rule from `.rule-head`, but `.rows` still draws one of
   its own when it isn't `.plain`.
7. It darkens the field edge but keeps the old focus style, so a focused field is
   harder to spot. See C4.
8. It enlarges `.rule-head` but can't reach Today's lane labels
   (`.brief-item .eyebrow` in `app.css`). Ship those together, or the less
   important sections outrank the lanes. Check every screen that uses
   `.rule-head` for the same problem.
9. It changes `.tag` to 12px, sentence case and 4px by 10px of padding. No rule
   covers tags yet, so that needs its own decision.
