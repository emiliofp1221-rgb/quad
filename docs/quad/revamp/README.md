# Design comparison for work item #194

Two screens, sign-up and a student's Today, as they are today and in two mocked
versions. [The design rules](../design-rules.md) came out of this comparison and
give its result. Nothing here is loaded by the app or the live site, and nothing
in the app has changed.

- **Today's screens** (`today` in the picture names): the running app at commit
  `e3bcd1b`. Keep these pictures to compare later changes against.
- **Version A**: the same page with new token and shared-piece values (`a.css`).
- **Version B**: version A with a new layout as well (`a.css`, then `b.css`).

All three have the same elements, order and words.

## The pictures

| Screen | Phone, 375 px | Laptop, 1360 px |
|---|---|---|
| Sign-up | [today](shots/signup-375-today.png) · [A](shots/signup-375-a.png) · [B](shots/signup-375-b.png) | [today](shots/signup-1360-today.png) · [A](shots/signup-1360-a.png) · [B](shots/signup-1360-b.png) |
| Today | [today](shots/today-375-today.png) · [A](shots/today-375-a.png) · [B](shots/today-375-b.png) | [today](shots/today-1360-today.png) · [A](shots/today-1360-a.png) · [B](shots/today-1360-b.png) |

The design critic compared today's screens with version A. Those eight pictures
are the ones the critic saw, renamed. They were called x and y then, in a random
order for each pair. Version B was built after the verdict.

## What is here

- `signup.html`, `today-375.html`, `today-1360.html`: the running app's pages,
  frozen as plain HTML. The Today screen has one per width because its markup
  differs.
- The same names ending in `-a` and `-b`: the two versions. They differ from the
  frozen pages only in the stylesheets they load.
- `base.css`: a frozen copy of the app's stylesheets. The pages also read the
  fonts from `node_modules`, so run `npm ci` first.
- `capture.mjs`: takes the pictures and measures them. Its header lists the
  commands. Rendering the frozen pages again gives the same pictures, except that
  version A's sign-up at 1360 px sometimes differs by 42 pixels.

The clock is set to 27 December 2026. Nora Whitfield, Daniel Reyes and Ellen
Whitfield are invented, and so is their work. The schools are real; the
student's plans for them are not.
