// Contrast of the design tokens (SPEC §9.1, Decision log "Contrast check").
// Reads the colour tokens from the `@theme` blocks of globals.css and checks
// WCAG 2.x contrast: 4.5:1 for text pairs, 3:1 for non-text pairs. The pair
// list matches the contrast table in DESIGN.md.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const GLOBALS_CSS = fileURLToPath(
  new URL("../app/globals.css", import.meta.url),
);

// Declarations of every `@theme` block (`@theme`, `@theme inline`, ...) whose
// name starts with `--color-`. Only top-level declarations of the block are
// read; nested blocks (e.g. `@keyframes`) are skipped whole. The namespace
// reset `--color-*: initial` is not a token. Declarations outside `@theme`
// are ignored.
function parseThemeColors(css: string): Record<string, string> {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const colors: Record<string, string> = {};
  const record = (declaration: string) => {
    const decl = /^\s*(--color-[\w-]+)\s*:\s*([\s\S]*?)\s*$/.exec(declaration);
    if (decl) colors[decl[1]] = decl[2];
  };
  const themeStart = /@theme\b[^{;]*\{/g;
  while (themeStart.exec(source)) {
    let depth = 1;
    let i = themeStart.lastIndex;
    let current = "";
    while (i < source.length && depth > 0) {
      const ch = source[i++];
      if (ch === "{") {
        // A nested block starts: drop its prelude (e.g. `@keyframes x`).
        if (depth === 1) current = "";
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) record(current);
      } else if (depth === 1) {
        if (ch === ";") {
          record(current);
          current = "";
        } else {
          current += ch;
        }
      }
    }
    themeStart.lastIndex = i;
  }
  return colors;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

// WCAG 2.x relative luminance of an sRGB colour given as #rrggbb.
function relativeLuminance(hex: string): number {
  const channel = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort(
    (x, y) => y - x,
  );
  return (hi + 0.05) / (lo + 0.05);
}

type Pair = [foreground: string, background: string, usage: string];

// Cards sit on a pinstripe of two crimson shades, so every pair on a card is
// checked against both stripes (the worst case).
//
// Not asserted, because nothing relies on them (decorative only): the punched
// holes and notches (page colour on crimson), their light rims, and the edge
// of a card against the page.

// Text, 4.5:1. Gold is text: the script word and the large numerals.
const TEXT_PAIRS: Pair[] = [
  ["--color-paper", "--color-curtain", "text on the page"],
  ["--color-paper-muted", "--color-curtain", "secondary text on the page"],
  ["--color-paper", "--color-crimson", "text on cards, light stripe"],
  ["--color-paper", "--color-crimson-deep", "text on cards, dark stripe"],
  ["--color-paper-muted", "--color-crimson", "labels on cards, light stripe"],
  [
    "--color-paper-muted",
    "--color-crimson-deep",
    "labels on cards, dark stripe",
  ],
  ["--color-gold", "--color-crimson", "script word, numerals, light stripe"],
  [
    "--color-gold",
    "--color-crimson-deep",
    "script word, numerals, dark stripe",
  ],
  ["--color-curtain", "--color-gold", "number on your seat, expanded map"],
  ["--color-gold", "--color-curtain", "script word on the login page"],
];

// Non-text, 3:1.
const NON_TEXT_PAIRS: Pair[] = [
  ["--color-gold", "--color-crimson", "your seat, flourish, light stripe"],
  ["--color-gold", "--color-crimson-deep", "your seat, flourish, dark stripe"],
  ["--color-paper-muted", "--color-crimson", "outlines, frames, light stripe"],
  ["--color-paper-muted", "--color-crimson-deep", "outlines, frames, dark"],
  ["--color-seat-sold", "--color-crimson", "sold seat, light stripe"],
  ["--color-seat-sold", "--color-crimson-deep", "sold seat, dark stripe"],
  ["--color-paper", "--color-crimson", "focus ring, light stripe"],
  ["--color-paper", "--color-crimson-deep", "focus ring, dark stripe"],
  ["--color-paper", "--color-curtain", "focus ring on the page"],
  ["--color-gold", "--color-curtain", "signed-in outline and dot, login page"],
  [
    "--color-paper-muted",
    "--color-curtain",
    "operator card frame and rule, frames on the page",
  ],
];

const tokens = parseThemeColors(readFileSync(GLOBALS_CSS, "utf8"));

function token(name: string): string {
  expect(tokens).toHaveProperty([name]);
  return tokens[name];
}

describe("WCAG contrast function", () => {
  it("matches known ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 2);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 2);
    expect(contrastRatio("#7a6a60", "#7a6a60")).toBeCloseTo(1, 2);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });
});

describe("theme parser", () => {
  it("reads colour tokens only from @theme blocks", () => {
    const css = `
      @import "tailwindcss";
      :root { --color-root: #111111; }
      @layer base { body { --color-layer: #222222; color: red; } }
      /* @theme { --color-comment: #555555; } */
      @theme inline { --color-inline: #333333; --font-x: serif; }
      @theme {
        --color-*: initial;
        --color-plain: #444444;
        --animate-x: x 1s;
        @keyframes x { 0% { opacity: 0 } 100% { opacity: 1 } }
        --color-after-keyframes: #666666;
      }
    `;
    expect(parseThemeColors(css)).toEqual({
      "--color-inline": "#333333",
      "--color-plain": "#444444",
      "--color-after-keyframes": "#666666",
    });
  });
});

describe("design tokens in globals.css", () => {
  it("declares colour tokens, each as #rrggbb", () => {
    const entries = Object.entries(tokens);
    expect(entries.length).toBeGreaterThan(0);
    for (const [name, value] of entries) {
      expect(value, name).toMatch(HEX);
    }
  });

  const named = [
    ...new Set([...TEXT_PAIRS, ...NON_TEXT_PAIRS].flatMap(([f, b]) => [f, b])),
  ];
  it.each(named)("declares %s", (name) => {
    expect(tokens).toHaveProperty([name]);
  });

  it.each(TEXT_PAIRS)("text %s on %s (%s) is at least 4.5:1", (fg, bg) => {
    expect(contrastRatio(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(NON_TEXT_PAIRS)(
    "non-text %s on %s (%s) is at least 3:1",
    (fg, bg) => {
      expect(contrastRatio(token(fg), token(bg))).toBeGreaterThanOrEqual(3);
    },
  );
});
