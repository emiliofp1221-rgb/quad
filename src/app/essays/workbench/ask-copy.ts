/* Words in the "Ask for feedback" dialog (RequestReviewDialog) that specs
   assert. No imports, so a spec can load it in node. */

/** The send button: "Ask", or "Ask 2" once two people are ticked. */
export const askButtonLabel = (picked: number) => `Ask ${picked || ''}`.trim()

/** A person already asked about the version being targeted. */
export const ASK_ALREADY_ASKED = 'Already asked'
