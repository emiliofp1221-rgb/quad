# Product

<!-- impeccable:product-schema 1 -->

<!-- Written unattended (2026-12-10): the owner was asleep and no question tool was available, so every fact below is
     inferred from the repository and the build request. Facts marked (inferred) are the agent's reading, not the owner's. -->

## Platform

web

## Users

One person: the owner of Quad Company, who is non-technical. They check in from a laptop or a phone, often briefly,
to see whether the AI employees are working, what they decided and why, and whether anything needs them (inferred).

## Product Purpose

The "Control room" is the owner's only window into Quad Company, a team of AI employees that builds and runs Quad (a
college-application planner) without the owner. It shows who is working, what is being debated, built, checked and
released, what it costs in Claude usage, and lets the owner pause the company or change the usage cap.

Success: the owner can answer "is the company healthy, what did it do, and why" in under a minute, and can trace any
piece of work from its pitch to its look-back without reading code (inferred).

## Operating Context

- Live data from the company's Supabase notebook, readable only by the owner's signed-in account (row-level security).
- Role job descriptions and the handbook live in the public GitHub repository, fetched at runtime.
- Read-mostly: the only writes are pause/resume, usage cap and boost.

## Capabilities and Constraints

- No secrets and no full role prompts in the JS bundle (scripts/check-bundle.ts, test/bundle.test.ts).
- No SQL changes can be applied while the owner is away; only what `authenticated` can already select is usable.
- All notebook text and fetched markdown is untrusted and renders as text or through a small safe renderer.
- Must work at 375 px wide with 44 px tap targets.

## Brand Commitments

Design B, "Control room": dark header, light page, white cards, IBM Plex Sans and Mono, status chips. Plain language
everywhere: the owner is non-technical.

## Product Principles

1. Plain words over engine words: say "Changes asked", not "block".
2. Show what exists, and say clearly what has not happened yet.
3. Everything is reachable from the overview, and every view has its own bookmarkable address.
4. Never slow the overview down to serve a detail view.

## Accessibility & Inclusion

44 px tap targets, readable at 375 px, semantic headings and tables, keyboard reachable (inferred from the existing build).
