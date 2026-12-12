import type { FocusEvent } from 'react'

/**
 * onFocus for a `.tabs` tablist that scrolls sideways at narrow widths (#34).
 * Chrome won't scroll a partly visible tab into view when it gets keyboard
 * focus, so its focus outline (and label) can sit cut off at the strip's edge.
 * Focus events bubble in React, so one handler on the tablist covers every tab.
 */
export function revealFocusedTab(e: FocusEvent<HTMLElement>) {
  if (e.target === e.currentTarget) return
  e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
