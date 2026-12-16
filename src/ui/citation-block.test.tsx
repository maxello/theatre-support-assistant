import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StoredCitation } from "@/agent/events";
import { CitationBlock, ReplyCitations } from "./citation-block";

// US-11c AC1, AC3, AC6 (plan B1-B4; DESIGN.md §5.13; Decision log "Citation
// block look"): a programme note per citation: figure lang="en", a caption
// with the label and the section path, the quote as a blockquote with a
// left rule. Server markup.

const RETURNS: StoredCitation = {
  chunkId: "tickets/returning-a-ticket#0",
  sectionPath: "Tickets > Returning a ticket",
  quote: "You can return a ticket up to **48 hours** before.",
};
const CLOAKROOM: StoredCitation = {
  chunkId: "visiting/cloakroom#0",
  sectionPath: "Visiting the theatre > Cloakroom",
  quote: "The cloakroom is free.",
};

const tag = (html: string, pattern: RegExp) => {
  const match = html.match(pattern);
  if (!match) throw new Error(`No match for ${pattern}`);
  return match[0];
};

describe("CitationBlock (US-11c)", () => {
  it("B1: a figure in English with the caption, then the quote", () => {
    const html = renderToStaticMarkup(<CitationBlock citation={RETURNS} />);
    expect(tag(html, /^<figure[^>]*>/)).toContain('lang="en"');
    expect(html).toMatch(/<\/figure>$/);

    const caption = tag(html, /<figcaption[^>]*>.*<\/figcaption>/);
    const label = tag(caption, /<[^>]*>From our house rules</);
    expect(label).toContain("text-label");
    expect(label).toContain("text-paper-muted");
    expect(label).toContain("uppercase");
    const path = tag(caption, /<[^>]*>Tickets · Returning a ticket</);
    expect(path).toContain("font-display");
    expect(caption.indexOf("From our house rules")).toBeLessThan(
      caption.indexOf("Tickets · Returning a ticket"),
    );

    const quote = tag(html, /<blockquote[^>]*>.*<\/blockquote>/);
    expect(html.indexOf("</figcaption>")).toBeLessThan(
      html.indexOf("<blockquote"),
    );
    const open = tag(quote, /^<blockquote[^>]*>/);
    expect(open).toContain("border-l");
    expect(open).toContain("border-paper-muted");
    expect(open).toContain("wrap-anywhere");
    expect(quote).toMatch(
      /<p[^>]*>You can return a ticket up to <strong[^>]*>48 hours<\/strong> before\.<\/p>/,
    );
    // The chunk id is never shown.
    expect(html).not.toContain("tickets/returning-a-ticket#0");
  });

  it("B2: a hostile section path and quote are escaped text", () => {
    const html = renderToStaticMarkup(
      <CitationBlock
        citation={{
          chunkId: "x#0",
          sectionPath: "<img src=x onerror=alert(1)> > Rules",
          quote: "<script>alert(1)</script>",
        }}
      />,
    );
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; · Rules");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toMatch(/<(img|script)[\s>]/);
  });

  it("B3: nothing in the block takes focus", () => {
    const html = renderToStaticMarkup(<CitationBlock citation={RETURNS} />);
    expect(html).not.toMatch(/tabindex/i);
    expect(html).not.toMatch(/<(a|button|input|textarea|select)[\s>]/);
    expect(html).toContain("<blockquote");
  });

  it("B4: ReplyCitations renders one block per citation, in order", () => {
    const html = renderToStaticMarkup(
      <ReplyCitations citations={[CLOAKROOM, RETURNS]} />,
    );
    expect(html.match(/<figure/g)).toHaveLength(2);
    expect(html.indexOf("Visiting the theatre · Cloakroom")).toBeLessThan(
      html.indexOf("Tickets · Returning a ticket"),
    );
  });

  it("B4: no citations render nothing", () => {
    expect(renderToStaticMarkup(<ReplyCitations citations={[]} />)).toBe("");
  });
});
