/**
 * Section names in the "Export your data" file (#21). Kept apart from
 * account.ts so specs can import them without loading the Supabase client.
 * Raw table names are never used as headings for these sections.
 */
export const EXPORT_SECTION_NAMES = {
  essayReads: 'When you last opened each essay',
  chatReads: 'When you last read each conversation',
  billing: 'Billing',
  billingSubscriptions: 'Your plans',
  billingCustomer: 'Your Stripe customer reference',
} as const
