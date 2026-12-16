import { describe, expect, it } from "vitest";
import { displaySectionPath, spokenSectionPath } from "./section-path";

// US-11c (plan S1-S2; DESIGN.md §5.13): the citation's `sectionPath` (parts
// joined with " > ", US-11b) is shown with " · " and announced with ", "
// (a screen reader may read "·" aloud).

describe("section path", () => {
  it("S1: two parts", () => {
    expect(displaySectionPath("Tickets > Returning a ticket")).toBe(
      "Tickets · Returning a ticket",
    );
    expect(spokenSectionPath("Tickets > Returning a ticket")).toBe(
      "Tickets, Returning a ticket",
    );
  });

  it("S2: one part is unchanged", () => {
    expect(displaySectionPath("Tickets")).toBe("Tickets");
    expect(spokenSectionPath("Tickets")).toBe("Tickets");
  });

  it("S2: three parts, no doubled spaces", () => {
    const path = "Accessibility > Main Hall > Wheelchair spaces";
    expect(displaySectionPath(path)).toBe(
      "Accessibility · Main Hall · Wheelchair spaces",
    );
    expect(spokenSectionPath(path)).toBe(
      "Accessibility, Main Hall, Wheelchair spaces",
    );
  });
});
