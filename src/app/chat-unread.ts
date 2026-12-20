import { createContext, useContext } from 'react'

/** The Messages badge count for the active workspace, shared by AppShell with
    the pages it renders, so Today's parent subtitle (#162) shows the same
    number as the badge. null until the first count for this workspace lands. */
export const ChatUnreadContext = createContext<number | null>(null)

export function useChatUnreadCount(): number | null {
  return useContext(ChatUnreadContext)
}
