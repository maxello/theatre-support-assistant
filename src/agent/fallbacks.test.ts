import { describe, expect, it } from "vitest";
import { FALLBACK, TICKET_LOGGED_FALLBACK } from "./fallbacks";

// US-15a AC9 (SPEC §5.3; Decision log "US-15 scope"; plan Q6/Q7): the fixed
// fallback texts.
describe("fallback texts (US-15a)", () => {
  it("B1: the iteration limit offers a support ticket and still invites a rephrase", () => {
    expect(FALLBACK.iterationLimit).toMatch(
      /would you like me to log a support ticket for our staff/i,
    );
    expect(FALLBACK.iterationLimit).toMatch(/asking in a different way\?/);
  });

  it("B2: the other fallbacks are unchanged", () => {
    expect(FALLBACK.refusal).toBe(
      "I'm afraid I can't help with that here. Is there anything about our performances or your tickets I can help with?",
    );
    expect(FALLBACK.tooLong).toBe(
      "I'm sorry, my answer ran on too long. Could you ask me again, perhaps a little more narrowly?",
    );
    expect(FALLBACK.generic).toBe(
      "I'm sorry, something went wrong on our side. Please try again in a moment.",
    );
  });

  it("B3: after a logged support ticket: logged, the rest unfinished, nothing to send again, no promise", () => {
    expect(TICKET_LOGGED_FALLBACK).toMatch(/logged a support ticket/);
    expect(TICKET_LOGGED_FALLBACK).toMatch(/couldn't finish the rest/);
    expect(TICKET_LOGGED_FALLBACK).toMatch(
      /no need to send that request again/,
    );
    expect(TICKET_LOGGED_FALLBACK).not.toMatch(
      /try again|ask (me )?again|\?|soon|shortly|hour|minute|email|call|phone/i,
    );
  });
});
