import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PersonaCard } from "@/server/personas";
import { LoginScreen } from "./login-screen";

// GuestActions is a client component that calls useRouter and usePathname;
// rendered here outside the App Router, useRouter would throw. Only the
// navigation hooks are replaced; the markup and the data are real.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
}));

// US-21b (DESIGN.md §5.12 "Data rules", "Returned tickets as well"; review
// finding #1): a stub's extra lines are rendered in that stub, below the
// show and above the actions. The seed has no persona with valid and
// returned tickets together, so e2e never reaches this branch.

const card = (patch: Partial<PersonaCard> = {}): PersonaCard => ({
  personaKey: "a",
  displayName: "Emma Carter",
  initials: "EC",
  stub: {
    count: 2,
    countLabel: "tickets",
    show: { title: "The Seagull", hallName: "Studio", when: "Today, 19:30" },
    extraLines: ["Also 1 returned ticket"],
  },
  ...patch,
});

// The markup of one <li> stub, found by its h3 name.
function stubOf(html: string, name: string): string {
  const items = html.split("<li").slice(1);
  const item = items.find((li) => li.includes(`>${name}</h3>`));
  if (!item) throw new Error(`No stub for ${name}`);
  return item;
}

describe("LoginScreen", () => {
  it("renders the extra line in its stub, below the show and above the actions", () => {
    const html = renderToStaticMarkup(
      <LoginScreen
        personas={[
          card(),
          card({
            personaKey: "c",
            displayName: "Olivia Bennett",
            initials: "OB",
            stub: {
              count: 0,
              countLabel: "tickets",
              show: null,
              extraLines: [],
            },
          }),
        ]}
        operator={null}
        signedInPersona={null}
        operatorSignedIn={false}
      />,
    );

    const emma = stubOf(html, "Emma Carter");
    const show = emma.indexOf("Studio · Today, 19:30");
    const extra = emma.indexOf("Also 1 returned ticket");
    const actions = emma.indexOf("Sign in as Emma Carter");
    expect(show).toBeGreaterThan(-1);
    expect(extra).toBeGreaterThan(show);
    expect(actions).toBeGreaterThan(extra);

    expect(stubOf(html, "Olivia Bennett")).not.toContain("Also");
  });
});
