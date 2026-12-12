/**
 * Words for account deletion, kept apart from account.ts so specs can import
 * them without loading the Supabase client.
 */

/**
 * Shown in the "Delete your account" dialog when the uploaded-file sweep was
 * not clean, so deletion stopped before the account was touched (#16). A
 * partial sweep is not undone, so it must not suggest nothing changed.
 */
export const FILES_NOT_DELETED_MESSAGE =
  'We couldn’t delete all of your uploaded files, so your account has not been deleted. ' +
  'Some files may already have been removed. Please try again.'
