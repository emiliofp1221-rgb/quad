# Before and after pictures: buttons (work item #203)

The first part of the revamp: button sizes, an ivy main button and no resting
shadow in the app. Rules C1, P1, P2 and P3 in [the design rules](../../design-rules.md).

- `before/`: main at commit `586c1b0`. Keep these: the change is undone if people
  say the new screens look worse than them.
- `after/`: the same screens with the change.
- `website/`: the public website. One set only, because before and after were the
  same file, byte for byte, at 375 and 1360 px and with the main button hovered.
- `capture.ts`: takes the pictures. Its header says how.

`-375` and `-320-touch` are a touch screen. `-1360` and `-320-mouse` are a mouse.
`billing-subscribe` shows Billing as it will be once counselors pay. `states` is a
strip of the main and outlined buttons: rest, hover, pressed, focus, disabled.

/for-counselors is sometimes 154px taller at 1360 px from one load to the next,
with the same code. The pictures compared are the two of the same height.

Nora Whitfield, Daniel Reyes, Ellen Whitfield and the other students are
invented. The schools are real; the plans for them are not.
