# Product

<!-- impeccable:product-schema 1 -->

<!-- Updated 2026-12-11 for the technical redesign. The owner's direction, in his words: "I really want a particularly
     beautiful experience for the dashboard", then, after seeing mock-ups, "id like the dashboard to be more technical
     less stylish". Facts marked (inferred) are the builder's reading, not the owner's. -->

## Platform

web

## Users

One person: the owner of Quad Company. He is not an engineer, but he wants to see the machine working: real numbers,
real times, the actual log. He checks in from a laptop or a phone, often briefly, to see whether the AI employees are
working, what they decided and why, what it costs, and whether anything needs him.

## Product Purpose

The control room is the owner's window into Quad Company, about twenty AI employees who build and run Quad (a
college-application planner) in shifts. It shows whether the engine is running, what needs him, what changed since he
last looked, who is working on what, every shift of the last day, the pipeline and the job queue, what it all costs,
and a live log of every step. It also lets him take part: pitch an idea or report a bug, leave a note on an item, set
the company's focus, run a routine now, move an item to the front of the queue, and set the usage cap, the boost,
how many shifts run at once, and pause or resume.

Success: in under a minute the owner can answer "is it running, does anything need me, what happened, and what did it
cost", and can trace any piece of work from its pitch to its look-back without reading code.

## Operating Context

- Live data from the company's Supabase notebook, readable only by the owner's signed-in account (row-level security).
  Realtime changes keep it current: one coalesced reload at most every 5 seconds; heartbeats, new posts and new events
  are applied in place; detail pages re-read only when their own rows change.
- Role facts are built into the bundle from the role files' frontmatter; job descriptions and the handbook are fetched
  from the public GitHub repository at runtime.
- **Writes**: every write is an owner-only Postgres function that checks `is_owner()` and validates its arguments
  again: `set_paused`, `set_usage_cap`, `set_boost`, `clear_boost`, `owner_file`, `owner_post`, `set_focus`,
  `set_max_concurrent`, `owner_run_routine`, `owner_do_next`. All of them live in `src/actions.ts`, each in one place.
- The owner's ideas, bugs and notes are weighed like anyone's. The company never waits for him or asks him anything.

## Capabilities and Constraints

- No secrets and no role prompts in the JS bundle (`scripts/check-bundle.ts`, `test/bundle.test.ts`).
- All notebook text and fetched markdown is untrusted: it renders as text or through the small safe `<Markdown>`
  renderer, never as HTML.
- The content security policy allows no inline script and no inline `<style>`; the theme is applied from the bundle.
- No chart library: the shift timeline, meters and sparklines are plain SVG and CSS.
- `public.cost_report()` may be missing on an older notebook; the page then shows tokens without money.

## Brand Commitments

A precise, data-dense engineering console, in the spirit of a good observability or developer console. Beauty comes
from alignment, rhythm, restraint, one type scale and one spacing scale, and real numbers. No editorial headlines,
serif display type, illustration or marketing copy.

- IBM Plex Sans for words, IBM Plex Mono with tabular figures for every number, time and log line.
- A dark and a light theme from the same tokens; it follows the system setting, with a toggle remembered in the browser.
- Status colours (ok, warn, bad, info, off) always come with a word, never colour alone.
- Labels stay understandable to a non-engineer even where the content is technical ("Dispatcher ran 4 min ago",
  "Held by the usage cap", "Cache read share").

## Product Principles

1. Most important first: status, then what needs him, then what changed, then the detail.
2. Real numbers over adjectives: counts, times, tokens and dollars, with their units.
3. Show what exists, and say plainly what has not happened yet or is empty, in one line.
4. Everything is reachable from home, and every view has its own bookmarkable address.
5. Never slow home down to serve a detail view; never reload everything for a heartbeat.
6. Anything that stops the company asks first, and sits away from routine controls like Sign out.

## Accessibility & Inclusion

Text contrast at least 4.5:1 in both themes; 44 px tap targets on touch screens; works at 375 px wide with no
sideways-scrolling primary content (tables stack into cards); a skip link; visible focus rings; semantic headings and
tables; empty, loading and result states announced (`role="status"`, errors as `role="alert"`); every timeline bar is a
focusable button with a full text label; reduced motion turns off the pulse and shimmer.
