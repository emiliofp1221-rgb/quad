# Before and after pictures: form fields (work item #204)

The second part of the revamp: taller fields, a darker edge, a 2px focus outline,
a thicker error edge and darker labels. Rules C2, C4, P1 and P2 in
[the design rules](../../design-rules.md).

- `before/`: main at commit `46bdd7a`. Keep these: the change is undone if people
  say the new screens look worse than them.
- `after/`: the same screens with the change.
- `capture.ts`: takes the pictures. Its header says how.

`-320`, `-375` and `-1024` are a touch screen. `-1360` is a mouse. `states` is a
strip of the three kinds of field, on white and on the page colour: rest, hover,
focused, invalid, invalid and focused, disabled.

The public website (/, /for-counselors, /pricing) was pictured too, at 375 and
1360 px. /pricing was the same file, byte for byte. The other two differ only
inside their moving parts, and differ there as much between two runs of the same
code, so they aren't kept here.

Nora Whitfield, Ellen Whitfield, Daniel Reyes and Harborview Scholars are
invented. The schools are real; the figures and decisions are not.
