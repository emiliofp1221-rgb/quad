# Design comparison for work item #194

Two looks for two screens, sign-up and a student's Today, to judge before any
design rule is written. Nothing here is loaded by the app or the live site, and
nothing in the app has changed.

**Direction to judge by:** roomy, plain, one clear next step.

## The pairs

One image of each pair is today's screen and the other is version A from the
design on #194. The files don't say which, and the order was drawn at random
for each pair. The answer is posted on #194 after the design critic's verdict.

| Screen | Phone, 375 px | Laptop, 1360 px |
|---|---|---|
| Sign-up | [x](pairs/signup-375-x.png) · [y](pairs/signup-375-y.png) | [x](pairs/signup-1360-x.png) · [y](pairs/signup-1360-y.png) |
| Today | [x](pairs/today-375-x.png) · [y](pairs/today-375-y.png) | [x](pairs/today-1360-x.png) · [y](pairs/today-1360-y.png) |

The critic read version A's design before seeing these, so the comparison is
unlabelled but not blind.

## What is here

- `capture.mjs`: takes the pictures. Its header lists the commands.
- `signup.html`, `today-375.html`, `today-1360.html`: the running app's pages,
  frozen as plain HTML. Today has one per width because its markup differs.
- `base.css`: a frozen copy of the app's stylesheets, used only by those pages.
  They also read the fonts from `node_modules`, so run `npm ci` first.

Captured from the app at commit `e3bcd1b`, with the clock set to
27 December 2026. Nora Whitfield, Daniel Reyes and Ellen Whitfield are invented,
and so is their work. The schools are real; the student's plans for them are not.
