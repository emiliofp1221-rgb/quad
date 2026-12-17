/**
 * Which Settings tab a URL opens on (#95). No Supabase import, so specs can
 * load it.
 *
 * - `?billing=…` is the Stripe Checkout return and opens Billing.
 * - `?tab=workspace` opens Workspace. Only the tabs some screen links into are
 *   accepted; anything else, or nothing, opens Profile.
 */
export type SettingsTab = 'profile' | 'workspace' | 'notifications' | 'security' | 'billing' | 'data'

const LINKABLE_TABS: readonly SettingsTab[] = ['workspace']

/** The id of the Home state select on the Workspace tab, used as the URL hash. */
export const HOME_STATE_FIELD_ID = 'home-state'

/** Where Aid & costs sends an owner to set their home state. */
export const HOME_STATE_SETTINGS_PATH = `/app/settings?tab=workspace#${HOME_STATE_FIELD_ID}`

export function settingsTabFrom(search: string): SettingsTab {
  const q = new URLSearchParams(search)
  if (q.get('billing')) return 'billing'
  const asked = q.get('tab')
  return LINKABLE_TABS.find((t) => t === asked) ?? 'profile'
}
