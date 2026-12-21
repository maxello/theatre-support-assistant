import { describe, expect, it } from "vitest";
import { toModelMessages, type HistoryMessage } from "./history";

// US-17a AC5 (SPEC §5.3; Decision log "History sent to the model", "US-17
// scope" (3)): earlier operator rows reach the model as assistant text
// labelled "Duty manager: "; notices stay out. Consecutive same-role rows
// stay separate entries: the Messages API joins consecutive same-role turns
// (claude-api skill, TypeScript README, "Multi-Turn Conversations").

describe("toModelMessages (US-17a)", () => {
  it("HI1: an operator row becomes labelled assistant text", () => {
    expect(
      toModelMessages([
        { role: "user", text: "I want to complain." },
        {
          role: "operator",
          text: "I'm sorry to hear that. I'll look into it.",
        },
      ]),
    ).toEqual([
      { role: "user", content: "I want to complain." },
      {
        role: "assistant",
        content: "Duty manager: I'm sorry to hear that. I'll look into it.",
      },
    ]);
  });

  it("HI2: notice rows are left out", () => {
    expect(
      toModelMessages([
        { role: "user", text: "I want to complain." },
        {
          role: "notice",
          text: "I've passed this to our duty manager. Their reply will appear here.",
        },
        { role: "user", text: "Hello?" },
      ]),
    ).toEqual([
      { role: "user", content: "I want to complain." },
      { role: "user", content: "Hello?" },
    ]);
  });

  it("HI3: an operator row with blank text is skipped", () => {
    expect(
      toModelMessages([
        { role: "user", text: "Hi" },
        { role: "operator", text: "  \n " },
        { role: "operator", text: "" },
      ]),
    ).toEqual([{ role: "user", content: "Hi" }]);
  });

  it("HI4: consecutive same-role rows stay separate entries, in order", () => {
    const history: HistoryMessage[] = [
      { role: "user", text: "The usher was rude." },
      { role: "notice", text: "Passed on." },
      { role: "user", text: "Is anyone there?" },
      { role: "operator", text: "Sam here." },
      { role: "operator", text: "I've spoken to the usher." },
      { role: "user", text: "Thank you." },
    ];
    expect(toModelMessages(history)).toEqual([
      { role: "user", content: "The usher was rude." },
      { role: "user", content: "Is anyone there?" },
      { role: "assistant", content: "Duty manager: Sam here." },
      { role: "assistant", content: "Duty manager: I've spoken to the usher." },
      { role: "user", content: "Thank you." },
    ]);
  });
});
