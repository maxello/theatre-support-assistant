import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuoteMarkdown } from "./quote-markdown";

// US-11c AC3 (plan Q1-Q10; SPEC §7.4, §8.4; Decision log "Markdown in
// chat"): the own renderer for the knowledge base's markdown subset:
// paragraphs, `- ` and `1. ` lists, `**bold**`. Everything else is plain,
// escaped text. Markup is compared with class attributes removed, so the
// tests pin the structure, not the styling.

const html = (text: string) =>
  renderToStaticMarkup(<QuoteMarkdown text={text} />).replace(
    / class="[^"]*"/g,
    "",
  );

describe("QuoteMarkdown: the subset", () => {
  it("Q1: one line is one paragraph", () => {
    expect(html("Coats go to the cloakroom.")).toBe(
      "<p>Coats go to the cloakroom.</p>",
    );
  });

  it("Q2: blank-line blocks are paragraphs; a single newline joins with a space", () => {
    expect(html("First line\nsame paragraph.\n\nSecond paragraph.")).toBe(
      "<p>First line same paragraph.</p><p>Second paragraph.</p>",
    );
  });

  it("Q3: `- ` lines are an unordered list", () => {
    expect(html("- Coats\n- Bags")).toBe(
      "<ul><li>Coats</li><li>Bags</li></ul>",
    );
  });

  it("Q4: `1. ` lines are an ordered list, numbered from 1", () => {
    expect(html("1. Queue\n2. Show your ticket")).toBe(
      "<ol><li>Queue</li><li>Show your ticket</li></ol>",
    );
  });

  it("Q4: an ordered list starts at its first number; later numbers are ignored", () => {
    expect(html("3. Third\n7. Next")).toBe(
      '<ol start="3"><li>Third</li><li>Next</li></ol>',
    );
  });

  it("Q5: a paragraph line followed directly by list lines is a paragraph, then a list", () => {
    expect(html("You may bring:\n- Coats\n- Bags")).toBe(
      "<p>You may bring:</p><ul><li>Coats</li><li>Bags</li></ul>",
    );
  });

  it("Q6: a change of list kind starts a new list, with or without a blank line", () => {
    const expected = "<ul><li>a</li></ul><ol><li>b</li></ol>";
    expect(html("- a\n1. b")).toBe(expected);
    expect(html("- a\n\n1. b")).toBe(expected);
  });

  it("Q7: **bold** is strong, in a paragraph and in a list item", () => {
    expect(html("Up to **48 hours** before.")).toBe(
      "<p>Up to <strong>48 hours</strong> before.</p>",
    );
    expect(html("- Bring **your ticket** please")).toBe(
      "<ul><li>Bring <strong>your ticket</strong> please</li></ul>",
    );
    expect(html("**Subheading**")).toBe("<p><strong>Subheading</strong></p>");
  });
});

describe("QuoteMarkdown: anything else is plain text", () => {
  it("Q8: an unclosed ** stays literal", () => {
    expect(html("a **b")).toBe("<p>a **b</p>");
    expect(html("****")).toBe("<p>****</p>");
  });

  it.each([
    ["<script>alert(1)</script>", "&lt;script&gt;alert(1)&lt;/script&gt;"],
    ["<b>x</b>", "&lt;b&gt;x&lt;/b&gt;"],
    ["<img src=x onerror=y>", "&lt;img src=x onerror=y&gt;"],
  ])("Q9: HTML %s is shown as escaped text", (input, escaped) => {
    const out = html(input);
    expect(out).toBe(`<p>${escaped}</p>`);
    expect(out).not.toMatch(/<(script|b|img)[\s>]/);
  });

  it.each([
    ["[link](https://x.test)", "<p>[link](https://x.test)</p>"],
    ["# Heading", "<p># Heading</p>"],
    ["* item", "<p>* item</p>"],
    ["1) item", "<p>1) item</p>"],
    ["__b__", "<p>__b__</p>"],
    ["\\*x\\*", "<p>\\*x\\*</p>"],
  ])("Q10: %s is plain text", (input, expected) => {
    const out = html(input);
    expect(out).toBe(expected);
    expect(out).not.toMatch(/<(a|h\d|em)[\s>]/);
  });

  it("Q10: an indented line after a list item joins the item as text", () => {
    expect(html("- Coats\n  and hats\n- Bags")).toBe(
      "<ul><li>Coats and hats</li><li>Bags</li></ul>",
    );
  });

  it("Q10: a nested list marker is plain text in its item", () => {
    expect(html("- Coats\n  - hats")).toBe("<ul><li>Coats - hats</li></ul>");
  });
});
