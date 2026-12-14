/**
 * Words for the privacy notice and terms of use chrome (#14), kept here so specs
 * assert the constants and the copywriter edits one place. The documents' own
 * prose lives in src/marketing/PrivacyPage.tsx and TermsPage.tsx, so every edit
 * to it owes the words, legal and claims checks.
 */

export const LEGAL_TITLES = {
  privacy: 'Privacy notice',
  terms: 'Terms of use',
} as const

/** document.title for each page; the previous title is restored on leaving. */
export const LEGAL_DOC_TITLES = {
  privacy: 'Privacy notice · Quad',
  terms: 'Terms of use · Quad',
} as const

export const LEGAL_UPDATED_LABEL = 'Last updated'
export const LEGAL_SUMMARY_HEADING = 'In plain words'
export const LEGAL_TOC_LABEL = 'On this page'

/** The line under the 13+ checkbox at sign-up: before, link, middle, link, after. */
export const SIGNUP_LEGAL = {
  before: 'By creating an account you agree to the ',
  terms: 'Terms of use',
  middle: ' and ',
  privacy: 'Privacy notice',
  after: '.',
  newTab: ' (opens in a new tab)',
} as const
