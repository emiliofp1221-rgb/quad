/**
 * The one word for essay feedback (#136), chosen by the copywriter: "Feedback",
 * the rail's own heading. "Comments" names one filter chip and "Notes" names a
 * page, so neither may stand for all of it. No imports, so specs can load it.
 *
 * Feedback is uncountable: in a sentence a count is "piece(s) of feedback";
 * in a one-line list label it is "Feedback · N", with digits.
 */
export const FEEDBACK_COPY = {
  word: 'Feedback',
  /** For spelled counts in prose ("one piece of feedback", "six pieces of feedback"). */
  one: 'piece of feedback',
  many: 'pieces of feedback',
  action: 'Read the feedback',
  /** Essays list row: open feedback on the version the essay opens on. */
  listWaiting: (n: number): string => `Feedback waiting · ${n}`,
  /** Essays list row: feedback that arrived since the student last looked. */
  listNew: (n: number): string => `New feedback · ${n}`,
} as const
