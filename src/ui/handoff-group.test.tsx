import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HandoffGroup } from "./handoff-group";

// US-16b AC6, AC9 (plan HG2, HG3; answer 5; Decision log "US-16b details"
// (2), (3)): the waiting message and the demo hint with the link-button to
// the operator panel in a new tab. Server markup.

const TICKET = "0193a6f0-0000-7000-8000-0000000000d1";
const WAITING =
  "No one has replied yet. Your messages are saved for the duty manager.";
const HINT =
  "Demo: no one is on duty here, so you can answer as the operator yourself.";

const render = (waiting: boolean, ticketId: string | null) =>
  renderToStaticMarkup(<HandoffGroup waiting={waiting} ticketId={ticketId} />);

const link = (html: string) => {
  const match = html.match(/<a\s[^>]*>[\s\S]*?<\/a>/);
  if (!match) throw new Error("No link");
  return match[0];
};

// The accessible text: aria-hidden parts dropped, tags removed, spaces
// collapsed.
const accessibleText = (html: string) =>
  html
    .replace(/<([a-z]+)[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();

const visibleText = (html: string) =>
  html
    .replace(
      /<([a-z]+)[^>]*class="[^"]*\bsr-only\b[^"]*"[^>]*>[\s\S]*?<\/\1>/g,
      "",
    )
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();

describe("HandoffGroup (US-16b)", () => {
  it("HG2: waiting with a ticket: the waiting message, the hint and the link to the ticket in a new tab", () => {
    const html = render(true, TICKET);
    expect(html).toContain(WAITING);
    expect(html).toContain(HINT);
    expect(html.indexOf(WAITING)).toBeLessThan(html.indexOf(HINT));
    const a = link(html);
    expect(a).toContain(`href="/operator?ticket=${TICKET}"`);
    expect(a).toContain('target="_blank"');
    expect(a).toContain('rel="noopener noreferrer"');
    expect(accessibleText(a)).toBe("Open operator panel (opens in a new tab)");
    expect(visibleText(a)).toBe("Open operator panel ↗");
  });

  it("HG3: without the waiting flag the hint and link stay, the waiting message goes", () => {
    const html = render(false, TICKET);
    expect(html).not.toContain(WAITING);
    expect(html).toContain(HINT);
    expect(link(html)).toContain(`href="/operator?ticket=${TICKET}"`);
  });

  it("HG3: with no ticket id yet there is no link; the texts still show", () => {
    const html = render(true, null);
    expect(html).toContain(WAITING);
    expect(html).toContain(HINT);
    expect(html).not.toContain("<a");
    expect(html).not.toContain("/operator");
    // The same group with an id does have the link.
    expect(render(true, TICKET)).toContain("<a");
  });
});
