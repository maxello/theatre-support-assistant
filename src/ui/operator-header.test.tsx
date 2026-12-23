import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OperatorHeader, type OperatorHeaderProps } from "./operator-header";

// US-17b AC1, AC8 (DESIGN.md §5.15 "Header band", §5.12; plan review 2):
// server markup of the header band.

const noop = () => {};
const render = (overrides: Partial<OperatorHeaderProps> = {}) =>
  renderToStaticMarkup(
    <OperatorHeader
      displayName="Sam Reed"
      updatedAt={null}
      refreshing={false}
      onRefresh={noop}
      signOutDisabled={false}
      signOutFailed={false}
      onSignOut={noop}
      {...overrides}
    />,
  );

const text = (html: string | undefined) =>
  (html ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const buttons = (html: string) =>
  html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];

describe("OperatorHeader", () => {
  it("is a banner with 'Operator' above the session's name", () => {
    const html = render({ displayName: "Sam Reed" });
    expect(html).toMatch(/^<header\b/);
    expect(text(html)).toMatch(/^Operator Sam Reed\b/);
  });

  // US-17b preview fixes (round 2), U6: Refresh is an icon button and Sign
  // out is the chat's framed button (DESIGN.md §5.15 "Header band").
  it("has an icon Refresh named 'Refresh' and the chat's Sign out named 'Sign out (operator)'", () => {
    const html = render();
    const [refresh = "", signOut = ""] = buttons(html);
    expect(refresh).toContain('aria-label="Refresh"');
    expect(refresh).toMatch(/<svg\b[^>]*aria-hidden="true"/);
    expect(text(refresh)).toBe("");
    expect(refresh).toMatch(/class="[^"]*\bsize-11\b/);
    expect(signOut).toContain('aria-label="Sign out (operator)"');
    expect(signOut).not.toMatch(/\btext-button\b/);
    expect(text(signOut)).toBe("Sign out");
    expect(buttons(html)).toHaveLength(2);
  });

  it("disables Refresh while it runs and Sign out while it is busy", () => {
    const [refresh = "", signOut = ""] = buttons(
      render({ refreshing: true, signOutDisabled: true }),
    );
    expect(refresh).toMatch(/\bdisabled=""/);
    expect(signOut).toMatch(/\bdisabled=""/);
    const [refreshIdle = "", signOutIdle = ""] = buttons(render());
    expect(refreshIdle).not.toMatch(/\bdisabled=""/);
    expect(signOutIdle).not.toMatch(/\bdisabled=""/);
  });

  it("keeps an empty status line until a refresh, then 'Updated at HH:MM' in London time", () => {
    const empty = render();
    expect(empty).toMatch(/<p[^>]*role="status"[^>]*><\/p>/);
    const updated = render({ updatedAt: "2026-07-15T18:05:09.000Z" });
    expect(updated).toMatch(/<p[^>]*role="status"[^>]*>Updated at 19:05<\/p>/);
    // U6: the line comes before Refresh.
    expect(updated.indexOf('role="status"')).toBeLessThan(
      updated.indexOf('aria-label="Refresh"'),
    );
  });

  it("puts a failed sign-out's alert below the band's row", () => {
    const html = render({ signOutFailed: true });
    expect(html).toMatch(
      /<p[^>]*role="alert"[^>]*>Something went wrong\. Please try again\.<\/p>/,
    );
    // After both buttons.
    expect(html.indexOf('role="alert"')).toBeGreaterThan(
      html.indexOf("Sign out (operator)"),
    );
    expect(render()).not.toContain('role="alert"');
  });
});
