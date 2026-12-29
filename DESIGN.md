# DESIGN.md: The Candlewick Theatre

The visual system for the support assistant (SPEC §9.1, Decision log "Visual direction 2"). One dark theme. The look is an evening at the theatre: a velvet house curtain, punched tickets, a gilt flourish.

Everything here is implemented with Tailwind CSS v4 tokens in [`src/app/globals.css`](src/app/globals.css) and plain CSS. No component library, no image files for decoration, no animation library.

## 1. Principles

- **One surface family.** Cards (event, ticket) and the seat map sit on the crimson pinstripe. The page around them is the near-black curtain.
- **Gold is the accent.** It marks the large time numerals, the script word, the flourish, the customer's seat and the selected-seat ring; on the login screen (§5.12), the monogram initials and ring, the ticket-count numeral, and the signed-in card's outline and marker dot. Nothing else is gold.
- **No shadows.** The only highlight in the design is the thin light rim on punched holes and notches.
- **No colour fades.** Gradients are used only as hard-stop patterns (the pinstripe, the holes), never as a fade from one colour to another.
- **Colour never carries meaning alone.** Seat states differ by shape and fill; notices and errors by frame and wording.
- **Restraint.** At most one flourish and one script word per card. No curtain or mask drawings, no 3D, no motion for its own sake.

## 2. Colour tokens

Declared in `@theme` in `globals.css`, in Tailwind's `--color-*` namespace, so each is a CSS variable (`var(--color-curtain)`) and a utility (`bg-curtain`, `text-paper`, `border-paper-muted`, …). `--color-*: initial` removes Tailwind's default palette: only these colours exist. Values are `#rrggbb` only (no `oklch()`, `rgb()` or alpha); the contrast test reads them from the file.

| Token | Value | Use |
|---|---|---|
| `--color-curtain` | `#1c0d12` | Page background; the stage on the seat map; punched holes and notches (the page showing through) |
| `--color-crimson` | `#7a0e16` | Pinstripe, wide (lighter) stripe; available-seat fill |
| `--color-crimson-deep` | `#5e0a11` | Pinstripe, narrow (darker) stripe; button hover |
| `--color-crimson-light` | `#cf5560` | Light rim of holes and notches (decorative only) |
| `--color-paper` | `#f3e9d7` | Text, titles, focus ring |
| `--color-paper-muted` | `#c9b9a3` | Labels and secondary text; seat and stage outlines; button and error frames |
| `--color-gold` | `#d4a84b` | Large numerals, script word, flourish, your seat, selected ring |
| `--color-seat-sold` | `#a8958a` | Sold-seat fill on crimson |

All colours are shades of four hues: curtain (burgundy black), crimson (the burgundy hue, saturated), paper (cream) and gold. No red, no new hue.

Tailwind 4 drops theme variables that nothing uses from the built CSS; a token appears in the output once a component (or the base layer) references it.

## 3. Type

Fonts load through `next/font/google` in [`src/app/layout.tsx`](src/app/layout.tsx): downloaded at build time and self-hosted, so the browser makes no request to Google. Each gets a CSS variable on `<html>`; `@theme inline` maps them to `--font-display`, `--font-script` and `--font-sans` (utilities `font-display`, `font-script`, `font-sans`).

| Role | Face | Where |
|---|---|---|
| Display | Prata 400 | Titles, dates, large numerals (times, row and seat, price on the stub), headings |
| Script | Great Vibes 400 | Only fixed, short English UI words ("Admit one", "Now showing", "Good evening"). Never titles, user text, model text or anything from data |
| Label | Inter 600, upper case, tracking 0.14em | Small labels above values and on bands ("MAIN HALL", "TOMORROW · CURTAIN UP", "ROW") |
| Body | Inter 400/600; 700 only for bold in citation quotes (§5.13) | Running text, values, chat messages, buttons |
| Code | Tailwind's default `font-mono` (a system monospace stack: `ui-monospace`, SFMono-Regular, Menlo, Monaco, Consolas, …), `small` | Only the tool-call JSON in the operator panel (§5.15); no font is downloaded |

- **One weight only.** Prata and Great Vibes ship a single weight (400). `font-synthesis: none` is set on `html`, so the browser never fakes bold or italic. Never set `font-weight` above 400 on Prata or Great Vibes text.
- **Figures.** Prata's figures are lining by default (all digits at cap height on the baseline) but proportional: it has no `tnum` (and no `lnum` feature, which it doesn't need). Large single numbers (a time, a seat) are set in Prata. Numbers that must line up in columns (tables, seat details, the legend) are set in Inter with `font-variant-numeric: lining-nums tabular-nums`. Prata's figure one has a flag and no foot serif, close to a lower-case l; keep times large enough that this reads as a digit.
- **Lining figures everywhere.** `body` sets `font-variant-numeric: lining-nums`. A `font` shorthand resets `font-variant-numeric`: set it again after any shorthand.

### Scale (`--text-*` tokens)

| Token | Size / line-height | Use |
|---|---|---|
| `numeral` | 3.5rem / 0.85 | Gold time on cards and the map header |
| `numeral-sm` | 2.75rem / 0.9 | Row and seat on the ticket stub |
| `display` | 2.625rem / 0.95 | Card titles, `h1` |
| `title` | 2rem / 1.05 | Ticket title, `h2` |
| `heading` | 1.625rem / 1.1 | `h3`, price on the stub |
| `script` | 2rem / 1 | The script word |
| `body` | 1rem / 1.55 | Body text |
| `small` | 0.875rem / 1.45 | Secondary text |
| `label` | 0.8125rem / 1.4, tracking 0.14em, weight 600 | Labels (used upper case) |

No text below 0.8125rem.

### Cyrillic check

Replies may be in other languages (SPEC §6.4), so every face must cover Cyrillic. Checked:

- next/font's font data lists a `cyrillic` subset for Prata (cyrillic, cyrillic-ext, latin, vietnamese), Great Vibes (cyrillic, cyrillic-ext, greek-ext, latin, latin-ext, vietnamese) and Inter (cyrillic, cyrillic-ext, greek, greek-ext, latin, latin-ext, vietnamese). The layout requests `latin` and `cyrillic` for each.
- In Chromium all three render a Ukrainian sample line with their own glyphs (the browser reports the face's Cyrillic subset as loaded), and the production build ships an `@font-face` with the Cyrillic range (U+0400–045F) for each face.
- The script face is still only for fixed English words; its Cyrillic coverage is a safety net, not a licence to set user text in it.

## 4. Space and layout

- Spacing uses Tailwind's default 0.25rem step. Card padding is 20–22px; gaps inside a card 8–14px; between stacked cards in a chat reply 12px.
- **Label-to-value gap: 10px.** A label above its value (stub, facts, seat details) keeps 10px; a label above a large numeral keeps 12px (the numeral's line-height is tight).
- Content width: chat cards are fluid and switch layout with a container query on the card itself (§5.1), never with a viewport media query.

## 5. Components

The cards and the seat map are built in US-6/7/8. The recipes below are the reference; they are not in `globals.css` until the first card needs them.

### 5.1 Header rule (event card, ticket, seat map)

Every card header has two groups: the **title group** (hall label, optional script word, title) and the **when group** (the "Tomorrow · Curtain up" label above the gold time).

- **Wide card** (the card's own width ≥ 480px): two columns. The title group on the left, the when group on the right, right-aligned. Both groups align at the top (`align-items: start`), so their two labels sit on one line. The labels use the same class (size, line-height, no top margin), so the alignment is by their text. The title's longest word sets the least width of its column, so a long day label wraps (balanced, `text-wrap: balance`) and no word of the title is split.
- **Narrow card**: one column. The when group sits under the title, left-aligned: label, then time.
- Switch with a container query:

```css
.card { container-type: inline-size; }
.hdr { display: grid; gap: 12px; }
.hdr-l, .hdr-r { display: grid; justify-items: start; }
.hdr-l { gap: 8px; }
.hdr-r { gap: 12px; }
@container (min-width: 480px) {
  .hdr { grid-template-columns: minmax(min-content, 1fr) auto; column-gap: 28px; align-items: start; }
  .hdr-r { justify-items: end; text-align: right; text-wrap: balance; }
}
```

### 5.2 Pinstripe surface

A velvet-curtain pattern of two close crimson shades: a 5px wide stripe and a 2px darker stripe (7px period), vertical, hard stops.

```css
.surface {
  background: repeating-linear-gradient(90deg,
    var(--color-crimson) 0 5px, var(--color-crimson-deep) 5px 7px);
  color: var(--color-paper);
}
```

All text and marks on the surface are checked against both stripe shades (§8).

### 5.3 Perforation (punched holes)

Rows of punched holes replace rules: dividers inside cards, the ticket's tear line, the seat-map legend separator, the top and bottom of notices and the page separator. Holes show the page colour; a 0.7px light rim on the lower edge reads as the cut catching the light.

- Holes: 4px diameter, 9px pitch (centre to centre), row height 8px.
- Rim: `--color-crimson-light`, the same circle offset 0.7px down, under the hole.
- Decorative only (§8): nothing relies on seeing them.

```css
.holes {
  height: 8px;
  background:
    radial-gradient(circle at 4.5px 3.5px, var(--color-curtain) 0 2px, transparent 2.35px),
    radial-gradient(circle at 4.5px 4.2px, var(--color-crimson-light) 0 2px, transparent 2.35px);
  background-size: 9px 8px;
  background-repeat: repeat-x;
}
```

A divider row spans the full width of its card (cancel the card's horizontal padding with negative margins).

### 5.4 Ticket tear line and notches

The tear line is a `.holes` row (offset 12px so the first hole clears the notch) with a half-round notch at each end. Notches: 14px circles in the page colour with a 0.8px rim, clipped to the half inside the card.

```css
.tear { position: relative; /* plus the .holes background */ background-position: 12px 0; }
.tear::before, .tear::after {
  content: ""; position: absolute; top: -3px; width: 14px; height: 14px; border-radius: 50%;
  background:
    radial-gradient(circle at 50% calc(50% - 0.8px), var(--color-curtain) 0 6.5px, transparent 6.9px),
    var(--color-crimson-light);
}
.tear::before { left: -7px; clip-path: inset(0 0 0 50%); }
.tear::after { right: -7px; clip-path: inset(0 50% 0 0); }
```

### 5.5 Flourish

A short gold rule with a small flourish in the middle, inline SVG (150 × 14), `aria-hidden="true"`, colour `currentColor` set to gold. **At most once per card**, under the title.

```html
<svg class="orn" viewBox="0 0 150 14" aria-hidden="true">
  <g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round">
    <path d="M4 7H58M92 7H146"/>
    <path d="M58 7c4 0 6-5 10-5s5 5 7 5s3-5 7-5s6 5 10 5"/>
    <path d="M58 7c4 0 6 5 10 5s5-5 7-5s3 5 7 5s6-5 10-5"/>
  </g>
  <circle cx="75" cy="7" r="1.6" fill="currentColor"/>
</svg>
```

### 5.6 Event card

On the pinstripe. Header (§5.1): hall and genre label, script word "Now showing", Prata title; when group with the gold time. A long word in the title breaks inside the card at 320px: `hyphens: auto` (the page is `lang="en"`) with `overflow-wrap: anywhere` as the fallback where the browser has no hyphenation (seen on the US-17b preview: "Cartographer's" at `display` size overflowed a 320px card by 14px). This is for narrow cards only: from a card width of 480px words are never split (`hyphens: manual`, `overflow-wrap: break-word`). Then the flourish, the description (Inter), a divider row, and a footer: "Seats from" label and the price in Prata. All data comes from the tool result; times and dates are formatted by code (relative wording such as "Tomorrow", London time).

### 5.7 Ticket card

On the pinstripe. Header (§5.1): hall label, script word "Admit one", Prata title; when group with the gold time. Then facts (Holder, Status as label/value pairs; Status in a 1px frame) and, for a returned ticket, the sentence "This ticket has been returned and is no longer valid." Then the tear line (§5.4) and the stub.

**Stub rule.** The stub is a two-row grid: row 1 holds the three labels (Row, Seat, price zone), row 2 the three values (row, seat in `numeral-sm`, price in `heading`). Each row shares a baseline, so the labels sit on one line and the values on one baseline although their sizes differ.

```css
.stub { display: grid; grid-template-columns: auto auto 1fr; gap: 10px 28px; align-items: last baseline; }
```

**Returned ticket**: the word "Returned" in the status frame, the explanatory sentence, and the time, row, seat and price struck through (2px). Not colour alone.

### 5.8 Seat map

Inside its own card, on the pinstripe, stacked under the ticket when both are in a reply. Header (§5.1): hall label and the show title; when group with the gold time. A divider row under the header; a tools row (the label "Your seat in gold" or "Your seats in gold", by the number of `yours` seats, and from US-8 the "Expand map" button); the SVG; the seat details panel; a divider row; the legend.

- The SVG is drawn from `halls.layout` and seat coordinates from the database (SPEC §4), no library. The stage outline is a smooth curve through the seed points: vertices where the outline turns by less than 20° are drawn as Catmull-Rom curves (cubic Béziers), sharper vertices stay corners. The points themselves are never changed.
- Stage: `curtain` fill, 1.5px `paper-muted` outline, "Stage" in Prata, 20 units, at the mean of the stage points. Aisles: `paper-muted` lines, 1px, dash array `1 6`, round caps. Section labels in Prata, 22 units. Row numbers in Inter, 11 units, at the left end of each row, 24 units beyond the end seat along the line from the next seat in the row. All sizes are SVG user units and scale with the map.
- Legend: a list of a 26px seat icon and a label (label style, `paper-muted`): Available, Sold, Your seat, Wheelchair space; from US-8 also Selected and Keyboard focus.

**Seat states** (precedence: yours > sold > available):

| State | Shape |
|---|---|
| Available | Circle r=10, `crimson` fill, 1.75px `paper-muted` outline |
| Sold | Small filled circle r=5.5, `seat-sold`, no outline |
| Yours | Circle r=10.5, `gold` fill, a `curtain` dot (r=3) in the centre |
| Wheelchair | The same state drawn as a square (rotated with the seat), on any state: side = the state's circle diameter (available 20, sold 11, yours 21), corner radius 2 |

**Overlays**, combinable with any state and with each other:

| Overlay | Mark |
|---|---|
| Selected (the seat whose details are shown) | Dashed gold ring, r=14.5, 2px |
| Focus | Solid `paper` ring, r=18.5, 2px |

States differ by shape and fill (outline vs small fill vs gold with a dot; circle vs square), never by colour alone.

**Labels.** Each seat has an accessible name: "Stalls, row 7, seat 16, wheelchair space, sold". Seat numbers are drawn inside seats only in the expanded map.

**Keyboard.** The map is a single tab stop (roving `tabindex`; the customer's seat is the initial stop). Arrow keys move between seats (left/right along the row, up/down to the nearest seat in the next row, across sections). Enter or Space selects the seat and shows its details. Escape closes the details and returns focus to the seat (in the expanded map it closes the dialog). Clicking a seat selects it and makes it the tab stop. Focus stays on the seat when it is selected.

**Details panel.** Under the map, an `aria-live="polite"` region that is always there (SPEC Decision log "US-8b details"):
- Nothing selected: "Select a seat to see its view and price." in small `paper-muted` text.
- Selected: label/value facts as on the ticket card (§5.7): section, row, seat, status (from the card snapshot), zone, price, access and view (from the seat route, SPEC §5.6), and a "Close" button. Selecting the same seat again does not close it. The facts sit in a fixed grid (a fact's place does not depend on the length of its value); View takes the full width and keeps room for two lines.
- Loading: the same grid, with section, row, seat and status filled in from the card snapshot and a still `crimson-deep` bar in place of each other value, hidden from assistive technology; "Looking up this seat." is visually hidden text. The panel has the same height as when loaded (SPEC Decision log "Seat details loading").
- Seat not found: "We couldn't find that seat." Any other failure: the error look (§5.10) with "Try again".

**Narrow cards (crop).** Prototype: the "Seat map on a phone" section of the direction 2 artifact, variant 1. When the map area (the SVG's box inside the card) is narrower than 480px, the map shows the part of the hall around the customer's seats instead of the whole hall scaled down (the Main Hall would put seats at about 9px on a 360px phone). From 480px up it shows the whole hall.
- The window is computed in code from the seat map payload, never from model text: the box around the `yours` seats and the stage vertex nearest their centre, padded by 34 units, widened to at least 360 units and to a height of at least 0.75 of its width, centred on that box and clamped to the hall's `viewBox`. A window that would not fit shows the whole hall. On a 360px phone this gives seats of about 16px and a seat pitch of about 27px.
- Drawn the same way as the whole hall (same states, stage, aisles, labels), with the crop's `viewBox`. Row numbers sit at both ends of each row, because the crop can cut off the left end. Only seats whose centre is inside the window can be selected; a seat cut by the edge is drawn and named, but is not a control. A row cut at both ends has no number in the crop (tapping a seat shows its row in the details panel, and "Expand map" shows the whole hall with numbers; SPEC Decision log "Seat map by touch").
- A 1px dashed `paper-muted` outline, 2px outside the SVG, marks the cut edges; under it "Part of the hall around your seats." in small `paper-muted` text.
- Which view shows is decided by a container query on the card, not by script, so the server render and the first client render match.

**Expand.** Prototype: the "Expanded seat map (US-8c)" section of the direction 2 artifact, scale 1.4, phone A. "Expand map", in the card's tools row, opens a modal `<dialog>` at every width (SPEC Decision log "Seat map by touch", "US-8c details").
- Frame: the pinstripe with a 1px `paper-muted` border on an opaque `curtain` backdrop. Full screen in a viewport narrower than 768px; from 768px inset 24px on every side, at most 1240px wide, centred.
- Header, in view except in a window lower than 480px (below): the hall in label style above the title (an `h2` in Prata at `heading` size, which names the dialog), "Close map" at the right, a row of holes below. When the title's longest word and the button do not fit side by side, "Close map" moves under the title. No date or time.
- Map: the whole hall at 1.4px per unit, centred when there is room, in an area that scrolls both ways. Nothing else in the dialog scrolls sideways. It opens centred on the selected seat, else on the customer's seats, else on the stage. Same states, overlays, row numbers (left end only) and keyboard as the whole hall in the card.
- Seat numbers: 9.3 units (13px), Inter 600, centred in the seat and never rotated. `paper` on available seats; `curtain` on the customer's seats, in place of the dot; none on sold seats.
- Details: the card's panel. Dialog narrower than 768px: under the map behind a 1px `paper-muted` rule, at most 56% of the dialog's height, then it scrolls vertically. From 768px: a 320px column at the right of the map behind the same rule. After a selection the selected seat and its ring stay in view in the map.
- In a window lower than 480px the whole dialog scrolls vertically, header included, and the map is 75% of the window's height, so neither the map nor the details are squeezed out.
- No legend (it is in the card) and no motion.
- Opening puts focus on "Close map".
- Closing: "Close map" or Escape, anywhere in the dialog; the selection stays in the card and focus returns to "Expand map".

**Touch targets.** The seat itself is the target, with no enlarged hit area: every interactive view keeps the seat pitch at 24px or more, which meets WCAG 2.5.8 by its spacing exception (SPEC Decision log "Seat map by touch").

### 5.9 "Assistant is replying"

One small themed detail: a gold candle flame (inline SVG, 12 × 18) with a wick, beside "One moment, please." in an `aria-live="polite"` region. The flame flickers (scale, 1.6s, alternate).

The full stop is drawn as three dots that light up in turn, a familiar "still working" cue:
- The text stays "One moment, please." for assistive technology: the full stop is in a visually hidden span, and the dots are `aria-hidden` empty spans drawn in CSS, never text characters (changing text in a live region would be read out again).
- Each dot is a circle of 0.25em in `paper-muted` (currentColor), 0.15em apart, sitting on the baseline. Opacity goes from 0.2 to 1 and back, 1.2s, infinite, `--ease-theatre`, the second and third dot delayed by 0.2s and 0.4s.

Under reduced motion the flame stays still and the dots stay fully visible.

### 5.10 Notices and errors

- **Notice** (handoff, limits): on the pinstripe between two divider rows, a "Notice" label and the message in Prata.
- **Error**: a double frame, both lines inside the box (1px `paper-muted` border plus a 1px outline 3px inside it, `outline-offset: -5px`; 20px padding), a plain sentence in Inter 600 and a "Try again" button. Errors never blame the visitor (copy: SPEC §9.1).

### 5.11 Chat

Prototype: the "Chat screen" section of the direction 2 artifact, variant B2. The page reads as a stage: the header and the composer are pinstripe bands (curtain above, apron below), and the message log is the dark curtain between them.

- **Layout:** a full-height column: header band, the message log (the only scrolling part), composer band. The log is at least 160px high: in a low window, where the three do not fit, the page scrolls too. The content of all three sits in one centred column of at most 1024px (`max-w-5xl`); the bands' background spans the full width. From `xl` (1280px) the log has `scrollbar-gutter: stable both-edges`, so a scrollbar that takes space does not shift its column against the header and the composer. The log has `scroll-padding-top` and `scroll-padding-bottom`, so a focused element is never hidden and an auto-scrolled message keeps space between its label and the header band. Auto-scroll to the end when a message is added and once when a reply starts streaming, not on every `text_delta`. When a turn fails, a failed "Try again" included, the whole error frame (§5.10) is scrolled into view, 16px (the scroll padding) above the composer band; focus does not move.
- **Loading after browser back:** the log is blank with `aria-busy="true"`, no text and no empty state, and is not a tab stop; the message field and "Send" have their disabled look. The header keeps its name until the log is loaded, and its actions stay usable. Then the log shows its end, as on a normal load; focus does not move.
- **Header band:** `.surface`, with one row of holes (§5.3) along its bottom edge instead of a rule, spanning the full width. Left: "Signed in as" in label style (`paper-muted`) above the persona name in Prata at `heading` size. Right: the "Switch persona" link and the "Sign out" button (base styles). The row wraps on narrow screens, the two actions together.
- **Composer band:** `.surface`, with one row of holes along its top edge. Inside, from the top: the replying indicator (§5.9), then the message field.
- **Message field:** one framed slot: `curtain` fill, 1px `paper-muted` border. The `textarea` inside has no border or fill of its own and takes the full width; the "Send" button (base styles) sits at the bottom right inside the slot; it stays enabled with an empty field, and an empty submit does nothing. The focus ring goes round the whole slot (`:focus-within`), not the `textarea`. Placeholder in `paper-muted`: "Ask about the playbill, your tickets or house rules". The visually hidden label "Your message" stays. The field grows with its text up to 6 lines, then scrolls; no scrollbar before that, and the log shrinks to make room (down to its minimum height). It also refits when its width changes, such as when a phone is turned. **Disabled** (a closed chat, US-9b): the slot frame turns dashed `paper-muted`, the `textarea` shows `cursor: not-allowed`, and "Send" has the base disabled look (§6), so the cue is the frame, cursor and the notice, not colour alone.
- **Messages:** on the dark log, no pinstripe (that is for cards, notices and the two bands). Every message has a visible label in label style: "You" or "Box office", so the log reads without colour or position.
- **User message:** right-aligned, with a 1px `paper-muted` rule on its right edge only. No full frame (it would read as a button, §6) and no fill (`crimson-deep` is the button hover).
- **Assistant message:** left-aligned, no frame; plain text with line breaks kept.
- **Empty state:** "Good evening" as the script word, then "Ask me about the playbill, your tickets or house rules." in body text, then the suggested-question chips as buttons.
- Spacing from the Tailwind scale; no new tokens.

### 5.12 Login screen

The first page a visitor sees (SPEC §3.2, §3.3, §9.2; Decision log "Login screen look", "Login screen details"). Each guest is a ticket stub: who they are above the tear line, what they hold below it. No new tokens.

**Order and headings.** One `main`, one column, top to bottom:

1. The script word "Good evening" (a `p`, `script`, gold).
2. `h1` "The Candlewick Theatre" (base layer, `display`).
3. The intro in body text, `paper-muted`: "Ask our box office assistant about the playbill, your tickets or house rules. Choose a guest to begin; there is no password."
4. The disclaimer "All data is fictional. Do not enter personal information." in `small` `paper` text, with a 1px `paper-muted` rule on its left and 12px between the rule and the text.
5. `h2` "Choose a guest", then the guest grid: a `ul` with one `li` per stub, personas A, B, C, then the operator.
6. `h2` "Things to ask", then the suggested questions.
7. `h2` "Try the full flow", then its three steps (below).

All three `h2`s are set in the label style (Inter 600, upper case via CSS, `text-label`, `paper-muted`, 12px above their content). This is a deliberate departure from the base-layer `h2` (Prata `title`): on this short page the section titles work as labels, and the names in Prata carry the weight. Persona and operator names are `h3` in Prata `heading`. The outline reads h1, h2, h3, h2, h2 with no skipped level.

**Page layout.** The page wrapper is a size container (`container-type: inline-size`), at most 1100px wide and centred. Narrow: padding 28px top, 16px sides, 32px bottom, 26px between the blocks above. From a container width of 640px: 40px top, 36px sides, 44px bottom, 32px between blocks. All of these are Tailwind steps (`pt-7 px-4 pb-8 gap-6.5`, then `pt-10 px-9 pb-11 gap-8`).

**Guest grid.** Columns at least 230px wide, as many as fit; one column at 320px. Every stub spans three rows of the grid (top, tear line, stub) through `subgrid`, so stubs in one grid row share their row heights: the tear lines line up, and so do the actions at the bottom.

```css
.guests { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); column-gap: 18px; row-gap: 0; }
.guest { display: grid; grid-row: span 3; grid-template-rows: subgrid; row-gap: 0; margin-bottom: 18px; }
```

The vertical space between stubs is a margin, not `row-gap`, because a subgrid inherits the parent's row gap between its own rows.

**Persona stub.** On the pinstripe (§5.2), with the look of the ticket card (§5.7):

- **Top** (padding 18px, 14px at the bottom; a row, 14px gap, centred vertically): the monogram, then the name (`h3`) above the role line "Customer" (`small`, `paper-muted`).
- **Monogram:** a 60px circle (`size-15`), `crimson-deep` fill, 1px `gold` ring, the initials in Prata `heading`, `gold`, centred. Code takes the initials from the display name (first letter of the first and the last word: "EC"). Decorative: `aria-hidden="true"`; the name is in the `h3` beside it.
- **Tear line:** the tear line and notches of §5.4, unchanged.
- **Stub** (padding 14px top, 18px sides, 16px bottom; a column, 10px gap), in this order:
  1. The count: a numeral in Prata `numeral-sm`, `gold`, and its label (label style, `paper-muted`) beside it on one baseline, 10px apart.
  2. The show: the title in Prata `heading`, and under it "Hall · time" in `small` `paper`.
  3. Extra lines, if any, in `small` `paper` (data rules below).
  4. The actions, pushed to the bottom of the stub (`margin-top: auto`), wrapping, 6px between lines and 14px between items.

**Data rules.** Everything on a stub comes from typed server data, never from model text; code picks the plural.

- **Upcoming shows only:** every count, show and time on a stub comes only from shows that start after `now` and are not cancelled. This holds for valid and returned tickets alike (as in `src/server/personas.ts`; Decision log "Returned tickets in descriptions").

- **Valid upcoming tickets:** the numeral is their number. The label is "ticket" or "tickets" when they are all for one show, and "tickets · next show" when they cover more than one show (one ticket cannot span shows). The show, hall and time are the nearest valid show's.
- **Returned tickets as well:** one extra line, "Also 1 returned ticket" or "Also N returned tickets".
- **Only returned tickets:** the numeral is their number, the label "returned ticket" or "returned tickets", or "returned tickets · next show" when they cover more than one show (the same rule as for valid tickets), then the nearest returned show, hall and time. No strike-through: on this card it would read as a cancelled show.
- **No upcoming tickets:** the numeral "0", the label "tickets", and the line "No upcoming shows." in `small` `paper-muted`, in place of the show.
- **Open support tickets:** one extra line on any persona's stub, after the returned-tickets line if there is one: "Also 1 open support ticket" or "Also N open support tickets"; no line for 0 (SPEC §3.3). Nothing is reserved for extra lines; the shared row heights keep the actions aligned.
- **Time:** worded as in Decision log "Persona card dates": relative to `now`, London time, computed by code ("Tomorrow, 19:30", "This Sunday, 15:00").

**Operator stub.** The same three rows, spacing and monogram ("SR"), for Sam Reed, role "Duty manager". No pinstripe: transparent on the page, with a 1px `paper-muted` border. Its tear line is a plain 1px `paper-muted` rule, with no holes and no notches (perforation on the dark page reads wrong). The stub holds the label "Staff" (label style, `paper-muted`), the sentence "Answers the conversations the assistant hands over." in `small` `paper`, and the actions.

**Actions and the signed-in state** (Decision log "Signed-in roles on the login screen"). Each role is marked on its own card; there is no separate list of sessions.

- **Not signed in:** one base button, "Sign in as <name>" on a persona stub (it replaces the customer session) and "Sign in as operator" on the operator stub.
- **Signed in:** the stub gets a 1px `gold` `outline` at an offset of 4px (an outline, so the stub's size does not change; the stub itself never takes focus, so it never meets the focus ring). The role line is replaced by the marker "Signed in": label style, `paper`, after a 7px `gold` dot (`aria-hidden`). The words carry the state, not the colour; the line keeps its place, so the stub's height does not change.
- **Signed-in actions:** a link, "Continue as <name>" (to `/chat`) or "Open operator panel" (to `/operator`), framed and sized like a base button (1px `paper-muted`, min-height 44px, the button hover, no underline). Beside it, "Sign out" as a text-style button: no frame and no fill, underlined, `paper`, min-height 44px, no hover change, the base focus ring. Its visible text is "Sign out"; its accessible name is `aria-label="Sign out (customer)"` or `"Sign out (operator)"`, which begins with the visible text (WCAG 2.5.3).
- **Disabled "Sign out":** it is disabled before hydration and while its request runs (`src/ui/sign-out-button.tsx`). Its disabled look: still no frame, `paper-muted` text, the underline kept, `cursor: not-allowed`, the same size. This overrides the base disabled rule (§6, the dashed frame) for this button only.
- **Action errors:** a failed sign-in or sign-out shows the existing generic alert, "Something went wrong. Please try again.", in the stub on its own line below the actions, full width, in `small` `paper` text. It never sits inside the actions row.
- The other persona stubs keep "Sign in as <name>". Customer and operator can be signed in at once; each stub shows its own state.

**Things to ask.** A `ul` with no markers, 8px between items. Each question in Inter `body`, `paper`, like the intro and the steps beside it (SPEC Decision log "Login questions font"), between curly quotation marks in `paper-muted` added in CSS (`::before`, `::after`), so the string itself stays plain. The questions are text, not controls (the chips in the empty chat are the controls, §5.11).

**Try the full flow.** Prototype: the "Login screen: "Try the full flow" (US-18)" section of the direction 2 artifact (SPEC Decision log "Full flow block").

- **Place:** from a container width of 720px, "Things to ask" and this block are two equal columns, 32px apart and aligned at the top; narrower, the block sits under the questions with the page's usual gap between blocks.
- **Markup:** a `section` named by its `h2`, and an `ol` (`role="list"`, because the markers are removed) with three `li`, 12px apart. Text only: no button, no link.
- **Step:** the number with a full stop ("1."), then the text, on one baseline: a 16px column for the number and 8px between them, so wrapped lines align with the text. Both in Inter `body`; the text `paper`, the number `paper-muted` with tabular figures. No Prata numerals (they read as separate from the text) and no gold.
- **Copy:**
  1. "Sign in as any guest and send the complaint from “Things to ask”."
  2. "The assistant passes it to the duty manager. Press “Open operator panel” under its notice and reply."
  3. "Go back to the chat: your reply appears there."

**Focus and targets.** Tab order follows the DOM: the stubs A, B, C, then the operator; inside a stub, the main action, then "Sign out". Nothing else on the page takes focus (not the monograms, questions or headings). After a successful "Sign out" here, focus moves to the same stub's "Sign in as …" button (Decision log "Focus after sign-out on the login screen"). Every action is at least 44px tall. The focus ring is the base ring (2px `paper`, offset 3px), checked on the pinstripe and on the page (§8).

**Reflow.** No horizontal scroll at 320px. Long names and actions ("Continue as James Whitaker") wrap inside their element.

### 5.13 Citation block

Prototype: the "Citation block (US-11c)" section of the direction 2 artifact, variant A (programme note). The source of a house-rules answer: the section path and the verbatim quote from the server's `citation` events (SPEC §7.4), never from model text. Variants B (a pinstripe excerpt card) and C (a folded source line) were rejected: B is heavy on a phone with quotes of up to 800 characters and the pinstripe belongs to cards from tool data; C hides the verbatim text the story is about (SPEC Decision log "Citation block look").

- **Place:** inside the assistant message, on the dark log, after the reply text and its cards; one block per citation, in the order of the events (the stored order on a restored message). No pinstripe, no frame, no gold.
- **Markup:** a `figure` with `lang="en"` (the knowledge base is English; a reply in another language keeps its own language, US-12). Its `figcaption` holds two lines, 8px apart (`space-y-2`): "From our house rules" in label style (`paper-muted`), then the section path in Prata `body`, `paper`, line-height 1.25 (`leading-tight`). The quote is a `blockquote` below it, 8px under the caption, body text `paper`, with a 1px `paper-muted` rule on its left edge only and 14px left padding.
- **Section path:** the event's `sectionPath` split on " > " and joined with " · " ("Tickets · Returning a ticket"). Code formats it; the parts are text.
- **Quote:** rendered by the own renderer for the knowledge base subset (SPEC §7.4): paragraphs and lists 10px apart (`space-y-2.5`), `-` lists as `ul` and `1.` lists as `ol` (20px indent, `pl-5`, markers outside in `paper`), `**bold**` as `strong` (Inter 700: 600 read too close to the 400 body text on the preview). Every part is a React text node; no raw HTML. Always shown in full: no folding, no "show more".
- **Spacing:** 24px between the reply text (or the last card) and the first block (`mt-6`, about one blank line of body text, so the block reads as apart from the reply's last paragraph), 18px between blocks.
- **Unsourced replies:** nothing is shown to the customer; the flag is for the operator panel (stage 5).
- **Announcement:** the reply announcer (SPEC §9.1, Decision log "Chat live regions") reads the reply text, then the card sentence (if any), then "From our house rules: <section path>." once per distinct section path, in order of first citation. Here the path parts are joined with ", " ("From our house rules: Tickets, Returning a ticket."), since a screen reader may read "·" aloud. It never reads the quote; the quote is in the log.
- **Focus:** nothing in the block takes focus.
- **Reflow:** no horizontal scroll at 320px; long words in a quote wrap (`wrap-anywhere`, as the message text).

### 5.14 Handoff: operator reply, waiting message, demo hint

US-16b; no prototype (SPEC Decision log "US-16b details"). Built only from existing tokens and recipes.

- **Operator reply:** the §5.11 assistant message (left-aligned, no frame, plain text with line breaks kept, `wrap-anywhere`) with the label "Duty manager" in label style. Never pinstripe or gold: it is a person's message, not a card.
- **Group (waiting message and demo hint):** shown while the conversation is handed off, as the last thing in the message log, after every message (later messages and replies go above it). On the dark log like the §5.13 programme note: no pinstripe, no fill, no gold, a 1px `paper-muted` rule on its left edge only and 14px left padding (`border-l pl-3.5`), parts 12px apart (`space-y-3`). It is not a list item of the messages list.
  - **Waiting message:** "No one has replied yet. Your messages are saved for the duty manager." in body text, `paper`. Shown until the first operator reply after the latest notice.
  - **Demo hint:** "Demo: no one is on duty here, so you can answer as the operator yourself." in body text, `paper-muted` (secondary text on the page, `paper-muted` on `curtain` in §8).
  - **Link-button:** "Open operator panel ↗" as an `a` with the shared `.button-link` class (`globals.css`, the §5.12 "Continue as …" link): framed and sized like a base button, its hover and focus from the base layer; no restyling here. It opens `/operator?ticket=<id>` in a new tab (`target="_blank" rel="noopener noreferrer"`). The arrow is `aria-hidden`; a visually hidden " (opens in a new tab)" completes the accessible name: "Open operator panel (opens in a new tab)". Shown only once the ticket id is known.
- **Announcements:** a polled reply goes through the reply announcer as "Duty manager: <text>" (several replies in one poll: one announcement, joined by a space). The notice and the waiting message go through `role="status"` (two always-present visually hidden statuses, notice first), never the announcer; the hint is not announced. Nothing is announced on load.
- **Scroll:** the group is the end of the log, so §5.11's auto-scroll covers it: when it first appears (after a streamed notice) and when its content changes (the button arrives, the waiting message goes), the log scrolls so the group's end is in view. Never on a `text_delta`.
- **Focus:** only the link takes focus (Tab order: after the log's messages, before the composer).
- **Reflow:** no horizontal scroll at 320px; the link wraps its text if needed.

### 5.15 Operator panel

Prototype: the "Operator panel (US-17)" section of the direction 2 artifact, variant A (two panes), with tool calls folded under each message and a confirm step on resolve (SPEC Decision log "Operator panel look", "US-17b details"), changed by the "Operator panel: preview fixes (US-17b)" section (Decision log "US-17b preview fixes") and the "Operator panel: divider lines" section (Decision log "US-17b divider lines"). Variant B (a queue table above the ticket), a separate tool-call log, panes that scroll on their own and a conversation in the panel's own style were rejected. Built from existing tokens and the chat's own components (header band, sign-out button, error frame, composer, messages, citation block, notice, hint group); no new tokens.

- **One app:** the panel reuses the chat's components, not copies of their classes, so the two tabs look like one application. A change to one of them changes both.
- **Page:** the header's content and everything below it (banner, queue, ticket) share the chat's centred column of at most 1024px (`max-w-5xl`, 16px side padding), so their edges line up with each other and with the chat. The page scrolls natively (the body), like an ordinary page; nothing scrolls inside a fixed box except the queue list. The header band stays at the top (`sticky top-0`). The page is at least the window's height and the ticket column fills it, so with little content nothing scrolls and the composer sits at the bottom of the window. From `lg` (1024px) the queue column and the ticket column sit side by side; below `lg` (tablets and narrow windows too, not only phones) one view at a time: the queue, or the ticket from its top. Never the two stacked, where a ticket opened from the queue would appear below the fold.
- **Low window** (lower than 480px, the map dialog's limit in §5.8): the header band and the composer are not sticky and scroll with the page, because together they would cover the focused controls. The scroll padding is 16px at the top and bottom, and from `lg` the queue column sticks 24px from the top of the window.
- **Auto sign-in** (`?ticket=` without an operator session): while it runs, the page shows "Signing in as the operator." in body text, `role="status"`.
- **Header band:** the chat's header band (§5.11), the same component, paddings (`px-4 pt-3.5 pb-3`) and column width. Left: "Operator" in label style (`paper-muted`) above "Sam Reed" (the session's display name) in Prata `heading`. Right: the "Updated at HH:MM" line (`small` `paper`, shown from the first render with the page's render time; it moves with every successful poll or refresh and is announced only after a refresh, through a visually hidden `role="status"`; where the row does not fit on one line, the time takes its own row below the name and the buttons, so the band's height does not change with a poll; SPEC Decision log "US-17c scope" (3), "US-17c plan answers" (7)), then "Refresh" as an icon button (a base button, 44 × 44px, an inline `aria-hidden` SVG circular arrow, 20px, `currentColor` stroke; accessible name "Refresh"), then the chat's "Sign out" button (base frame, `aria-label="Sign out (operator)"`).
- **Divider lines** (from `lg` only): a 1px `paper` line under the demo banner, as wide as the column, and a 1px `paper` line between the queue and the ticket, from the first line to the bottom of the page (the window's bottom when the content is short). 24px everywhere around them: header band to banner, banner to line, line to the queue and to the ticket, queue to the vertical line, vertical line to the ticket. A refresh error above the banner keeps the same 24px on both sides. Decoration: no role, not announced.
- **Refresh error:** the chat's error frame (§5.10: double frame, Inter 600 sentence, "Try again"), on the page below the band and above the banner, never inside the band. After a failed refresh the page scrolls so the error is in view under the sticky band (the top scroll padding covers the band); focus stays where it was.
- **Demo banner:** below the band, always shown: "Demo view: you see sample tickets and the ones you created in this browser. A real operator would see the full queue. Conversations are shown as the customer sees them." in `small` `paper`, on the page, with a 1px `paper-muted` rule on its left edge and 12px left padding (the §5.12 disclaimer recipe).
- **Queue column** (left, 320px from `lg`):
  - From `lg` the column sticks under the header band (`sticky`, top = the band's height) and is at most the rest of the window's height; while the page is scrolled, 24px stay between the band and the "Queue" heading; at rest the queue and ticket columns start on the same line. Its heading and filters stay put and **only the list scrolls** (`overflow-y-auto`, `overscroll-contain`). No pagination.
  - The rows have the same left and right edges as the filters. The list itself reaches 5px past them for the focus ring (2px at a 3px offset), and from `lg` up to the vertical line on the right, so a scrollbar sits in that space and does not narrow the rows.
  - Heading "Queue" (`h2`, label style, `paper-muted`) with the count "· N of M" in `small` normal case.
  - Filters: two native `select`s with visible labels, "Status" (All, Open, In progress, Resolved) and "Type" (All, Handoffs, Support tickets); `curtain` fill, 1px `paper-muted` border (`paper` on hover), 16px text, min-height 44px, 12px left and 40px right padding. The native arrow is removed (`appearance: none`); in its place an inline `aria-hidden` SVG chevron, 12 × 8px, 1.5px stroke in `paper-muted` (`currentColor`), 14px from the right edge, vertically centred, `pointer-events: none`, in a `relative` wrapper around the `select`. The control stays a native `select` (keyboard and the phone's own picker).
  - List: a `ul`; each row is one `button` (base frame, hover from the base layer), full width, left-aligned, 12px × 14px padding, 6px between three lines: the status tag, type and category (`small`, `paper-muted`); the subject in Prata `body`; the customer name and the opened time (`small`, `paper-muted`). The open ticket's row has `aria-current="true"` and a gold border with a 1px gold outline inset 4px (the §5.12 signed-in outline, inside the frame). 10px between rows.
  - Empty: "No tickets match these filters." in `paper-muted`.
- **Polling** (SPEC Decision log "US-17c scope"): the queue and the open ticket update in place, with no motion, spinner, `aria-busy` or "new" marker. Focus stays on its element, also when a queue row moves. If the page is scrolled to its end, a new message keeps it there; otherwise the scroll position does not change. A visually hidden `role="status"` says "New message from <customer>." or "New ticket in the queue." A failed poll shows nothing. If a poll removes the focused element, focus moves without scrolling: from the ticket column to the ticket's title, from the refresh error to "Refresh" (SPEC Decision log "US-17c plan answers" (3)).
- **Status tag:** the word in label style inside a 1px frame in its own colour: "Open" gold, "In progress" `paper`, "Resolved" `paper-muted` with a dashed frame. The word carries the meaning; colour only repeats it.
- **Ticket column** (right from `lg`; flows with the page):
  - Below `lg`, first a "Queue" text-style button (§5.12 sign-out look) with an `aria-hidden` "←", at the start of its line (left-aligned, never stretched or centred).
  - The status tag, type and category line; "Reason" (handoff) or "Subject" (support ticket) in label style; the title in Prata `title` (`h2`, `tabindex="-1"` for focus moves, no visible focus ring on that programmatic focus).
  - Facts: a `dl` in two columns: "Customer", "Opened" (relative words), "Operator" ("Not taken yet" when none), "Chat" ("Waiting for staff", "With the assistant", or "None" for a seed copy); `dt` in label style `paper-muted`, `dd` Inter 600.
  - Actions: "Mark in progress" (only while open) and "Resolve", base buttons. "Resolve" swaps the row in place for the sentence "Resolve this handoff? The conversation goes back to the assistant, and a resolved ticket cannot be reopened." (for a support ticket: "Resolve this ticket? A resolved ticket cannot be reopened.") with "Resolve" (base button) and "Cancel" (text-style button). A resolved ticket shows "Resolved <relative time> by <operator>." (plus " The conversation is back with the assistant." for a handoff) with a 1px dashed `paper-muted` rule on its left edge, and no actions.
  - "Summary" (label) with `summaryEn`, then "Customer's words" (label) with `originalText` as a `blockquote` with a 1px `paper-muted` left rule and 14px left padding.
  - **Conversation** (label-style `h3`): the chat's own message components (§5.11), in stored order, as the customer saw them: the customer's messages on the right with the rule on their right edge, labelled "Customer"; "Box office" and "Duty manager" on the left, as in the chat; a notice as the chat's notice (§5.10, pinstripe between rows of holes), labelled "Notice to the customer". The panel adds the time to each label ("Customer · HH:MM") and, below a message, its tool calls and the unsourced note. Citations are the chat's citation block (§5.13), unchanged. A seed copy shows "No conversation: a seed sample, not logged from a chat." instead.
  - **Unsourced:** under an unsourced reply, the note "Unsourced: this reply states a rule with no house-rule quote behind it." in `small` inside a 1px dashed `paper-muted` frame.
  - **Tool calls:** under the message they belong to (the notice for a handoff turn), a native `details`, closed by default. Its `summary` (min-height 44px, `small`, underlined, gold on hover) reads "1 tool call: search_faq" or "2 tool calls: search_faq, create_support_ticket", plus an "Error" tag if one failed. Open, each call shows its name (Inter 600), "<duration> ms · HH:MM:SS" (`small`, `paper-muted`), an "Error" tag when it failed (label style in a 3px double `paper` frame), then "Input" and "Output" (or "Error") labels over `pre` blocks: the JSON pretty-printed with 2 spaces, Code face (§3) at `small`, `pre-wrap` and `wrap-anywhere`, 12px left padding with a 1px `paper-muted` left rule. No fill and no pinstripe.
  - **Return hint:** after a sent reply, at the end of the conversation: the chat's hint group (§5.14: a 1px `paper-muted` rule on its left edge, 14px left padding, parts 12px apart, no pinstripe), `role="status"`, with "Reply sent. Switch back to the customer tab to see it." in body text and a "Back to chat" link with the shared `.button-link` class (to `/chat`, same tab).
  - **Composer** (only on an unresolved handoff with a live conversation): the chat's composer (§5.11), the same component: a pinstripe band with a row of holes on its top edge, the framed message slot with "Send" inside, the field growing up to 6 lines, Enter sends and Shift+Enter adds a line. It is pinned to the bottom of the window (`sticky bottom-0`), so the field is always in view: across the ticket column from `lg`; below `lg` across the full window width, its content 16px from the window's edges, as in the chat. Inside the band: "Reply to <customer>" as the visible label (label style, `paper-muted`), placeholder "Write as the duty manager", `maxlength` 1000, and under the slot, `small` `paper-muted`, tied by `aria-describedby`: "N of 1000 characters · N of 10 replies". "Send" is enabled with an empty draft (§5.11) and disabled before hydration and while sending. At 10 of 10 the slot and "Send" are disabled (dashed frame) with the limit note. After a send, the page scrolls so the new reply and the hint are in view, the hint ending 24px above the band (scroll padding at the bottom = the band's height), and focus stays in the field. Elsewhere, no composer: "Replies go to handoffs only." in `paper-muted` with a 1px dashed `paper-muted` left rule.
  - **Errors** (a failed reply or action): the chat's error frame (§5.10) with the wording from SPEC Decision log "US-17b details" (4), `role="status"`: a reply error as in the chat, on the page background after the conversation and above the composer, never inside the band, scrolled into view 24px above it; an action error above the actions. A generic reply failure has "Try again" (resends the draft), hidden while the draft is blank; a 409 has no button. The draft stays; the error goes when the draft is emptied (whitespace only counts as empty) or a new send starts, and a failed send removes the earlier return hint.
  - **Loading after browser back:** while a ticket other than the cached one loads, the column is blank with `aria-busy="true"`, no text. If the queue fails to load first, the column shows the error frame (§5.10) with its own "Try again" and is not busy.
  - **Not found:** "Ticket not found" as the title, then "It may have expired, or it was created in another browser."
- **Focus:** Tab order follows the DOM: header, filters, rows, then the ticket column. Focus moves only as in SPEC Decision log "US-17b details" (7) and "US-17b plan answers" (5). Scroll padding at the top equals the header band's height, so a focused element is never under the band. Every action is at least 44px tall.
- **Reflow:** no horizontal scroll at 320px; subjects, messages and JSON wrap.

### 5.16 Page not found

Any unknown URL (`src/app/not-found.tsx`; SPEC Decision log "Security headers"). On the page background, no card and no new tokens. One left-aligned `main`, at most 768px wide (`max-w-3xl`), padding 28px top, 16px sides, 32px bottom:

1. `h1` "Page not found" (base layer, `display`).
2. The flourish (§5.5), 14px below.
3. "There is nothing at this address." in body text, 14px below.
4. The link "Back to the start page" to `/`, framed like a base button (`.button-link`), 26px below.

The tab title is "Page not found".

## 6. Base layer (in `globals.css` now)

What existing screens inherit: `color-scheme: dark`, `font-synthesis: none`, `curtain` page and `paper` text, Inter body with lining figures, Prata 400 headings on the scale, underlined links, framed buttons (1px `paper-muted`, transparent, hover `crimson-deep` with a `paper` frame, min-height 44px) and the focus ring.

**Disabled buttons** (e.g. before hydration, or while a request is in flight): a dashed `paper-muted` frame, `paper-muted` text, `cursor: not-allowed`, and no hover change (the hover rule applies to `button:not(:disabled)` only). Tailwind's Preflight removes the browser's own disabled look, so this rule is required. The cue is the cursor and the dashed frame, not colour alone. Screens are not restyled beyond this.

## 7. Motion

Allowed only for:

| What | Property | Duration | Easing |
|---|---|---|---|
| Button (and button-style link) and seat state changes (hover of enabled buttons, selected, focus rings; disabled buttons have no hover) | colour, opacity, scale | 120ms | `cubic-bezier(0.2, 0, 0, 1)` (`--ease-theatre`) |
| The replying flame | scale | 1.6s, alternate, infinite | the same |
| The replying dots (§5.9) | opacity | 1.2s, infinite, staggered 0.2s | the same |

No motion anywhere else. Under `prefers-reduced-motion: reduce`, every transition and animation is off (base layer rule).

## 8. Contrast

WCAG 2 contrast, asserted by [`src/ui/design-tokens.test.ts`](src/ui/design-tokens.test.ts) from the tokens in `globals.css`: 4.5:1 for text, 3:1 for non-text marks. On cards every pair is checked against both pinstripe shades.

| Foreground | Background | Use | Kind | Ratio |
|---|---|---|---|---|
| paper | curtain | Text on the page | text | 15.64 |
| paper-muted | curtain | Secondary text on the page | text | 9.82 |
| paper | crimson | Text on cards, wide stripe | text | 9.17 |
| paper | crimson-deep | Text on cards, narrow stripe | text | 11.42 |
| paper-muted | crimson | Labels on cards, wide stripe | text | 5.76 |
| paper-muted | crimson-deep | Labels on cards, narrow stripe | text | 7.17 |
| gold | crimson | Script word, numerals, wide stripe | text | 5.00 |
| gold | crimson-deep | Script word, numerals, narrow stripe | text | 6.22 |
| curtain | gold | Number on your seat, expanded map | text | 8.52 |
| gold | crimson | Your seat, flourish, selected ring | non-text | 5.00 |
| gold | crimson-deep | The same, narrow stripe | non-text | 6.22 |
| paper-muted | crimson | Seat and stage outlines, frames | non-text | 5.76 |
| paper-muted | crimson-deep | The same, narrow stripe | non-text | 7.17 |
| seat-sold | crimson | Sold seat | non-text | 3.85 |
| seat-sold | crimson-deep | Sold seat, narrow stripe | non-text | 4.80 |
| paper | crimson | Focus ring on cards | non-text | 9.17 |
| paper | crimson-deep | Focus ring, narrow stripe | non-text | 11.42 |
| paper | curtain | Focus ring on the page | non-text | 15.64 |
| gold | curtain | Script word on the login page; "Open" status tag (§5.15) | text | 8.52 |
| gold | curtain | Signed-in outline and marker dot, operator card; open queue row outline, "Duty manager" rule (§5.15) | non-text | 8.52 |
| paper-muted | curtain | Operator card frame and rule; frames and rules on the page | non-text | 9.82 |

The last three rows come with the login screen (§5.12); US-21b adds them to the test's pair list.

**Not asserted (decorative, nothing relies on them):** punched holes and notches (curtain on crimson, 1.70; on crimson-deep, 1.37), their light rims (crimson-light against the hole, 4.59), the edge of a card against the page, the seat details' loading bars (crimson-deep on the pinstripe, 1.25 at most), and the monogram fill on the operator card (crimson-deep on curtain, 1.37). Information is never carried by a hole, a rim, a card edge, a loading bar or a monogram fill.

Keep this table in step with the test's pair list when either changes.

## 9. Responsive and accessible

- Chat cards are fluid; their header switches with a container query (§5.1). The seat map scales to the card width when its area is 480px or wider; below that it shows the crop around the customer's seats (§5.8). The expanded view gives the larger map.
- Touch targets at least 44px (buttons). Inputs 16px.
- Focus is always visible (`:focus-visible` ring, 2px `paper`, offset 3px; on seats the focus ring overlay).
- Every SVG either has an accessible name (seat map, seats) or is `aria-hidden` (flourish, flame, holes).
- `prefers-reduced-motion` is respected (§7).
- Colour never carries meaning alone (§1).

## 10. Copy

Tone, vocabulary and the example strings are in SPEC §9.1 (warm box office, British English, no puns, no emoji). Dates and times are worded relative to today ("Tomorrow", "This Saturday") and set by code, never by the model. All data is fictional.
