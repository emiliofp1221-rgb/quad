/* Words for the Planner heading and tab title (#191).
 *
 * A counselor or a parent of siblings opens Planner for one student at a
 * time, so for a supporting adult the heading and the tab title name the
 * student whose dates these are, as Messages does (#91). The owner reads the
 * plain heading.
 *
 * Pure module with no Supabase import, so specs can load it. The copywriter
 * owns the words. */

export const PLANNER_COPY = {
  heading: 'Planner',
  /** Visually hidden joiner, so the heading is read "Planner for Maya". */
  forWho: ' for ',
  /** Browser tab title, in the "<Screen> · Quad" style of PAGE_TITLES. */
  title: 'Planner · Quad',
  titleFor: (name: string) => `Planner for ${name} · Quad`,
} as const
