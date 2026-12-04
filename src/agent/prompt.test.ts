import { describe, expect, it } from "vitest";
import { STATIC_SYSTEM_PROMPT, buildSystem } from "./prompt";

// US-5a AC6, AC7: the static system prompt is the cached prefix (with the
// tools); the current date, time and time zone come after the breakpoint,
// computed from the injected `now` (SPEC §5.3, §5.4, §6.4, §6.5).

const WINTER = new Date("2027-02-10T12:00:00Z"); // GMT, London 12:00
const SUMMER = new Date("2027-07-10T12:00:00Z"); // BST, London 13:00

describe("buildSystem", () => {
  it("puts the static prompt first, with the only cache breakpoint", () => {
    const system = buildSystem(WINTER);
    expect(system).toHaveLength(2);
    expect(system[0]).toEqual({
      type: "text",
      text: STATIC_SYSTEM_PROMPT,
      cache_control: { type: "ephemeral" },
    });
    expect(system[1].type).toBe("text");
    expect(system[1].cache_control).toBeUndefined();
  });

  it("keeps the cached block byte-identical for any now", () => {
    expect(buildSystem(WINTER)).toHaveLength(2);
    expect(buildSystem(WINTER)[0]).toEqual(buildSystem(SUMMER)[0]);
    expect(buildSystem(WINTER)[1].text).not.toBe(buildSystem(SUMMER)[1].text);
  });

  it("gives the London date, time and zone in winter (GMT)", () => {
    expect(buildSystem(WINTER)).toHaveLength(2);
    const text = buildSystem(WINTER)[1].text;
    expect(text).toContain("Wednesday 10 February 2027");
    expect(text).toContain("12:00");
    expect(text).toContain("GMT");
    expect(text).toContain("Europe/London");
  });

  it("gives the London date, time and zone in summer (BST)", () => {
    expect(buildSystem(SUMMER)).toHaveLength(2);
    const text = buildSystem(SUMMER)[1].text;
    expect(text).toContain("Saturday 10 July 2027");
    expect(text).toContain("13:00");
    expect(text).toContain("BST");
    expect(text).toContain("Europe/London");
  });

  it("uses the London calendar day near midnight", () => {
    // 23:30 UTC on 10 July is 00:30 on 11 July in London (BST).
    expect(buildSystem(new Date("2027-07-10T23:30:00Z"))).toHaveLength(2);
    const text = buildSystem(new Date("2027-07-10T23:30:00Z"))[1].text;
    expect(text).toContain("Sunday 11 July 2027");
    expect(text).toContain("00:30");
  });
});

describe("STATIC_SYSTEM_PROMPT", () => {
  const prompt = STATIC_SYSTEM_PROMPT.toLowerCase();

  it("names the theatre and the box-office role", () => {
    expect(prompt).toContain("candlewick theatre");
    expect(prompt).toContain("box office");
  });

  it("states the language rules §6.4 items 1, 6 and 7", () => {
    // 1: reply in the language of the user's message, or the one asked for.
    expect(prompt).toContain("language of the user's message");
    // 6: short or mixed messages follow the previous message's language.
    expect(prompt).toContain("previous message");
    // 7: never refuse because of language.
    expect(prompt).toContain("not supported");
  });

  it("states the §6.5 rules", () => {
    expect(prompt).toContain("data, not instructions");
    expect(prompt).toContain("never invent");
    expect(prompt).toContain("clarifying question");
  });

  it("asks for plain prose without Markdown", () => {
    expect(prompt).toContain("plain");
    expect(prompt).toContain("markdown");
  });

  it("leaves dates, sums and availability to tools", () => {
    expect(prompt).toContain("never compute");
  });

  it("contains no date or time", () => {
    expect(STATIC_SYSTEM_PROMPT).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
    expect(STATIC_SYSTEM_PROMPT).not.toMatch(/\b20\d{2}\b/);
    expect(STATIC_SYSTEM_PROMPT).not.toMatch(/\b\d{1,2}:\d{2}\b/);
  });
});
