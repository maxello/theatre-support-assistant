---
name: frontend-design
description: "Applies DESIGN.md (The Candlewick Theatre visual system) to UI work in this project: tokens, type, card recipes, seat map, motion, contrast, accessibility, copy. Use when writing or changing markup, components or styles in src/app or src/ui (pages, layouts, cards, seat map, chat, operator panel, globals.css). Not for route handlers, server or agent code, or tests that don't touch markup."
user-invocable: false
---

# Frontend design

`DESIGN.md` is the source of truth for how the UI looks; SPEC §9 for what the screens contain. This skill says how to apply them. It does not repeat their values: read the `DESIGN.md` sections for what you build before writing markup (cards: §5.1-§5.7; seat map: §5.8; chat states: §5.9-§5.10; any screen: §1-§4, §6-§10).

## Changing the design

- `DESIGN.md` doesn't cover a case, or the story needs a new colour, size, component or motion: stop and ask. Don't invent a style.
- An agreed change goes in order: SPEC Decision log row, then `DESIGN.md`, then code (CLAUDE.md "Source of truth").
- A new or changed colour token also updates `DESIGN.md` §2, the contrast pairs in `src/ui/design-tokens.test.ts` and the table in `DESIGN.md` §8, together.

## Tokens and CSS

- Colours only through the theme tokens (`bg-crimson`, `text-paper-muted`, `var(--color-gold)`). No hex, `rgb()`, `oklch()`, alpha or Tailwind arbitrary colour values (`bg-[#…]`, `text-white/80`) in components or CSS. Tailwind's default palette is removed (`--color-*: initial`), so a default colour class silently produces nothing.
- Type sizes only from the `--text-*` scale (`text-display`, `text-label`, …). No size below `text-label`.
- The `DESIGN.md` recipes (header rule, pinstripe, perforation, tear line, flourish) go into `globals.css` once, when the first component needs them, as written there; components reuse those classes and never copy the CSS.
- No arbitrary size values (`text-[12.3px]`, `w-[10.4444px]`, `mt-[7px]`, `leading-[1.37]`). Spacing and sizes come from Tailwind's spacing scale (0.25rem step: 10px is `gap-2.5`, 22px is `p-5.5`), type from the `--text-*` scale. Exact pixel values only where `DESIGN.md` gives them (stripe widths, holes, notches, seat radii, the 480px container breakpoint), and only inside its recipes in `globals.css`, never as ad hoc utilities. A value off the scale that you think is needed: ask, don't approximate the design with a magic number.
- Layout utilities and spacing from Tailwind's defaults (`DESIGN.md` §4). A card switches its layout with a container query on the card itself, never a viewport media query.
- Tailwind 4 only emits tokens something uses: a token missing from the built CSS is expected until a consumer exists, not a bug.
- No component library, icon set, animation library, image files for decoration or CSS-in-JS. New packages need the CLAUDE.md approval step.

## Type

- Prata and Great Vibes: weight 400 only, never `font-bold`/`font-semibold`/`italic` on them (`font-synthesis: none` hides the mistake by showing regular text).
- Great Vibes only for fixed, short English words written in the component ("Now showing", "Admit one", "Good evening"). Never for data, user, model or translated text.
- Labels: Inter 600, upper case via CSS (`uppercase`) with the `text-label` size and tracking; the source string stays in normal case.
- Numbers that line up (tables, seat details, legend, prices in lists): Inter with `tabular-nums lining-nums`. Single large numbers (time, row, seat): Prata.

## Look

- Gold only for the uses `DESIGN.md` §1 lists. At most one flourish and one script word per card.
- No shadows, no colour fades (gradients only as hard-stop patterns).
- Motion only from the `DESIGN.md` §7 table, with `--ease-theatre`. The base layer turns everything off under reduced motion: don't override it with `!important` or inline styles.
- Notices and errors are marked by frame, rule and wording; there is no error colour.

## Data and safety in markup

- Cards, seat maps and citations render from tool or database data (typed, Zod-validated props), never from model text (CLAUDE.md hard rules).
- Dates and times are formatted by code, relative to the injected `now`, in London time (`DESIGN.md` §10). No calendar dates in components, fixtures or stories.
- All user and model text goes through React escaping. No `dangerouslySetInnerHTML`; Markdown without raw HTML.
- Users see the generic error copy from SPEC §9.1; real errors go to server logs.

## Components

- Server Components by default; `"use client"` only for state, effects or browser APIs (seat map keyboard, chat input, streaming). Keep the client part small and pass data down from a server parent.
- Components live in `src/ui` (kebab-case files, PascalCase components); `src/app` holds routes and layouts only.
- Native elements first: `button` for actions, `a` for navigation, headings in order, lists for lists. The base layer already styles `button`, `a`, `h1`-`h3` and focus: don't restyle them per component unless `DESIGN.md` says so.

## Accessibility

- Target: WCAG 2.2 AA for every UI change. It is an acceptance criterion of the story (SPEC §9.1, Decision log "Accessibility target").
- Native elements first (`button`, `form`, `label`, `<dialog>`); ARIA only where they fall short.
- Every state is visible without colour (shape, fill, frame, wording, strike-through).
- Decorative SVG and patterns (flourish, flame, holes) are `aria-hidden="true"`; meaningful SVG (seat map, seats) has a role and an accessible name in the `DESIGN.md` §5.8 format.
- Focus always visible; keyboard behaviour as `DESIGN.md` specifies (seat map: one tab stop, arrows, Enter/Space, Escape).
- Touch targets at least 44px; inputs at 16px (no zoom on iOS).
- Live regions only the ones below (chat), the seat details panel (`aria-live="polite"`, `DESIGN.md` §5.8) and `role="status"` notices and errors. No other `aria-live`.

### Chat (SPEC §9.1, Decision log "Chat live regions")

Three separate elements:
- **Replying indicator** (`DESIGN.md` §5.9): its own `aria-live="polite"` region outside the message log. It says "One moment, please." while a reply streams and is emptied on `done` or an error.
- **Message log**: not live. `aria-busy="true"` while a reply streams, removed (or `false`) on `done` or an error. Streamed `text_delta` renders here and is never announced.
- **Reply announcer**: a visually hidden `aria-live="polite"` region. Empty while streaming; on `done` it gets the complete reply text, once. It is cleared when the next reply starts. A fallback reply is announced like any reply.
- Errors and the handoff notice go only through `role="status"` (look: `DESIGN.md` §5.10), never through the announcer.
- The input has a `<label>` (visible or visually hidden) and keeps focus after sending.
- The whole chat works from the keyboard: input, send, suggestion chips, "Try again", links and controls in cards, the seat map.

### WCAG 2.2 AA criteria most likely to break here

- 2.4.11 Focus not obscured: a focused element is never hidden under the sticky header or the composer (e.g. `scroll-padding` on the scroll container).
- 2.5.8 Target size: met by the 44px rule; don't shrink chips, seat-map controls or icon buttons below it.
- 1.4.10 Reflow: no horizontal scroll at 320 CSS px (cards, seat map and operator table included).
- Landmarks and headings: one `main`, `header`/`nav` where present, named regions where a screen has several; headings in order, no skipped levels.
- `lang="en"` on `<html>`.

## Copy

British English, warm box office, brief, no puns, no emoji (SPEC §9.1). Reuse the SPEC example strings verbatim where they fit. Everything in English.

## Before you report done

- Look at the result at 320px (reflow: no horizontal scroll), 360px and a wide width, in the production build (`npm run build` and `npm start`) or the Playwright browser. A card header must switch at a card width of 480px. If you couldn't look, say so in the report instead of claiming it looks right.
- Keyboard pass through every changed screen: Tab order, visible focus, the main action done without a mouse, focus never hidden under the sticky header or composer.
- Chat changes: the indicator and `aria-busy` toggle while streaming, the announcer gets the full reply once after `done`, focus stays in the input after sending.
- The story's e2e has the checks from the `e2e` skill, section "Accessibility checks".
- If you added or changed a token or a text/mark pair on a surface, the contrast test covers it and passes.
- Grep your diff for raw colours (`#`, `rgb(`, `bg-[`, `text-[`), arbitrary sizes (`-[` with `px`, `rem` or a bare number), `font-bold` on display or script text, `shadow`, `gradient` outside the recipes, and `dangerouslySetInnerHTML`.
- List anything you styled that `DESIGN.md` doesn't describe, so it can go into `DESIGN.md` or be removed.
