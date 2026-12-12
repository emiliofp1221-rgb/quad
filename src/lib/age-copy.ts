/**
 * Words for the one-time 13+ step (#13, /confirm-age). Drafts from design
 * rev 2; the copywriter owns them. No Supabase import, so specs can load it.
 */
export const AGE_COPY = {
  pageTitle: 'Confirm your age — Quad',
  heading: 'Are you 13 or older?',
  sub: 'Quad is for people 13 and older. We ask once and keep a record of your answer.',
  yes: 'Yes, I’m 13 or older',
  no: 'No, I’m under 13',
  busy: 'One moment…',
  /** Shown under the buttons when the account owns no workspace. */
  noImpactPlain: 'If you’re under 13, Quad deletes this account and signs you out.',
  impactHeadOne: 'If you’re under 13, this workspace is deleted',
  impactHeadMany: 'If you’re under 13, these workspaces are deleted',
  impactBody: (count: number) =>
    `You own ${count === 1 ? 'it' : 'them'}, so everything inside (schools, essays, drafts, tasks and comments) goes too, for everyone who has access. Your account is deleted and you’re signed out.`,
  signedInAs: 'Signed in as',
  yesFailed: 'We couldn’t save your answer. Please try again.',
  noFailed: 'We couldn’t delete your account. Please try again.',
  membershipsFailed: 'We couldn’t check which workspaces this account owns. Please reload the page.',
  removedHeading: 'Quad is for people 13 and older',
  removedSub:
    'We’ve deleted the account you just signed in with, and you’ve been signed out. Nothing from it was kept.',
  removedHome: 'Go to Quad’s home page',
} as const
