import { useEffect } from 'react'
import { DEFAULT_TITLE } from './auth-copy'

/**
 * Set the browser tab title while a screen is shown, and put the default back
 * when it goes, so the next page never shows a stale title (#11, WCAG 2.4.2).
 */
export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = title
    return () => {
      document.title = DEFAULT_TITLE
    }
  }, [title])
}
