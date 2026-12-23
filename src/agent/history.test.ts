import { describe, expect, it } from "vitest";
import {
  RESOLVED_HANDOFF_MARKER,
  toModelMessages,
  type HistoryMessage,
} from "./history";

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

// Decision log "Resolve marker in the history": a fixed assistant line where
// each handoff was resolved, placed by the resolve and message times.
describe("toModelMessages: resolve marker", () => {
  const START = new Date("2027-02-10T12:00:00Z").getTime();
  const at = (minute: number) => new Date(START + minute * 60_000);
  const row = (
    role: HistoryMessage["role"],
    text: string,
    minute: number,
  ): HistoryMessage => ({ role, text, createdAt: at(minute) });
  const user = (content: string) => ({ role: "user", content });
  const assistant = (content: string) => ({ role: "assistant", content });
  const MARKER = assistant(RESOLVED_HANDOFF_MARKER);

  const COMPLAINT = row("user", "The usher was rude.", 1);
  const NOTICE = row("notice", "Passed on.", 1.1);
  const OPERATOR = row("operator", "Sam here.", 3);

  it("RM1: the marker is the approved line", () => {
    expect(RESOLVED_HANDOFF_MARKER).toBe(
      "The duty manager has closed this handoff. The conversation is back with me, the assistant.",
    );
  });

  it("RM2: without resolve times nothing changes, with and without message times", () => {
    const timed = [
      COMPLAINT,
      NOTICE,
      OPERATOR,
      row("assistant", " ", 4),
      row("user", "Hello", 5),
    ];
    const untimed = timed.map(({ role, text }) => ({ role, text }));
    const expected = [
      user("The usher was rude."),
      assistant("Duty manager: Sam here."),
      user("Hello"),
    ];
    expect(toModelMessages(timed)).toEqual(expected);
    expect(toModelMessages(timed, [])).toEqual(expected);
    expect(toModelMessages(untimed)).toEqual(expected);
    expect(toModelMessages(untimed, [])).toEqual(expected);
  });

  it("RM3: after the operator's reply and before the next message", () => {
    expect(
      toModelMessages(
        [COMPLAINT, NOTICE, OPERATOR, row("user", "Hello", 5)],
        [at(4)],
      ),
    ).toEqual([
      user("The usher was rude."),
      assistant("Duty manager: Sam here."),
      MARKER,
      user("Hello"),
    ]);
  });

  it("RM4: without a reply it separates the complaint from the next message", () => {
    expect(
      toModelMessages([COMPLAINT, NOTICE, row("user", "Hello", 5)], [at(4)]),
    ).toEqual([user("The usher was rude."), MARKER, user("Hello")]);
  });

  it("RM5: a message sent while waiting stays above the marker", () => {
    expect(
      toModelMessages(
        [
          COMPLAINT,
          NOTICE,
          OPERATOR,
          row("user", "Thank you.", 3.5),
          row("user", "Hello", 5),
        ],
        [at(4)],
      ),
    ).toEqual([
      user("The usher was rude."),
      assistant("Duty manager: Sam here."),
      user("Thank you."),
      MARKER,
      user("Hello"),
    ]);
  });

  it("RM6: one marker per resolved handoff, each in its place, also on later turns", () => {
    expect(
      toModelMessages(
        [
          COMPLAINT,
          NOTICE,
          row("user", "Hello", 5),
          row("assistant", "Good evening.", 5.1),
          row("user", "The bar was closed.", 6),
          row("notice", "Passed on.", 6.1),
          row("user", "What's on?", 8),
          row("assistant", "Here you are.", 8.1),
          row("user", "Thanks", 9),
        ],
        [at(4), at(7)],
      ),
    ).toEqual([
      user("The usher was rude."),
      MARKER,
      user("Hello"),
      assistant("Good evening."),
      user("The bar was closed."),
      MARKER,
      user("What's on?"),
      assistant("Here you are."),
      user("Thanks"),
    ]);
  });

  it("RM7: a request taken just before the resolve that ran as bot: the marker is before its message, now and on later turns", () => {
    const first = [COMPLAINT, NOTICE, row("user", "Hello", 3.99)];
    const marked = [user("The usher was rude."), MARKER, user("Hello")];
    expect(toModelMessages(first, [at(4)])).toEqual(marked);
    expect(
      toModelMessages(
        [
          ...first,
          row("assistant", "Good evening.", 4.01),
          row("user", "Thanks", 5),
        ],
        [at(4)],
      ),
    ).toEqual([...marked, assistant("Good evening."), user("Thanks")]);
  });

  it("RM8: the same when that request was handed off again: its notice is the first later row", () => {
    expect(
      toModelMessages(
        [
          COMPLAINT,
          NOTICE,
          row("user", "The bar was closed.", 3.99),
          row("notice", "Passed on.", 4.01),
          row("user", "Hello", 7),
        ],
        [at(4), at(6)],
      ),
    ).toEqual([
      user("The usher was rude."),
      MARKER,
      user("The bar was closed."),
      MARKER,
      user("Hello"),
    ]);
  });

  it("RM9: a message stored at the very time of the resolve counts as before it", () => {
    expect(
      toModelMessages(
        [COMPLAINT, row("user", "Anyone?", 4), row("user", "Hello", 5)],
        [at(4)],
      ),
    ).toEqual([
      user("The usher was rude."),
      user("Anyone?"),
      MARKER,
      user("Hello"),
    ]);
  });

  it("RM10: without message times it stands before the latest message, never last", () => {
    expect(
      toModelMessages(
        [
          { role: "user", text: "The usher was rude." },
          { role: "user", text: "Hello" },
        ],
        [at(4)],
      ),
    ).toEqual([user("The usher was rude."), MARKER, user("Hello")]);
  });

  it("RM11: no marker when nothing sent to the model precedes it", () => {
    expect(toModelMessages([row("user", "Hello", 5)], [at(4)])).toEqual([
      user("Hello"),
    ]);
    expect(toModelMessages([row("user", "Hello", 3.99)], [at(4)])).toEqual([
      user("Hello"),
    ]);
    expect(toModelMessages([NOTICE, row("user", "Hello", 5)], [at(4)])).toEqual(
      [user("Hello")],
    );
  });
});
