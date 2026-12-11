import { describe, expect, it, vi } from "vitest";
import type { SeatMapSeat } from "@/agent/events";
import { SeatFacts } from "@/server/seats";
import {
  createSeatDetails,
  seatFactRows,
  SeatResponse,
  type SeatDetailsState,
  type SeatFactsView,
} from "./seat-details";

// US-8b AC6-AC8 (plan D1-D13; Decision log "Seat details", "US-8b details"):
// the selection and its request, without React. `fetch` is injected and
// answered by hand, so every order of answers is deterministic.

const seat = (number: number, patch: Partial<SeatMapSeat> = {}) =>
  ({
    section: "stalls",
    row: 7,
    number,
    x: 0,
    y: 0,
    angle: 0,
    isWheelchair: false,
    state: "available",
    ...patch,
  }) satisfies SeatMapSeat;

const A = seat(1);
const B = seat(2);

const facts = (
  s: SeatMapSeat,
  patch: Partial<SeatFactsView> = {},
): SeatFactsView => ({
  section: s.section,
  row: s.row,
  number: s.number,
  priceZone: "stalls-rear",
  pricePence: 3500,
  isWheelchair: false,
  viewDescription: "Rear stalls, with a full view of the stage.",
  ...patch,
});

const ok = (s: SeatMapSeat, patch: Partial<SeatFactsView> = {}) =>
  Response.json({ seat: facts(s, patch) });
const status = (code: number) =>
  Response.json({ error: "Server text" }, { status: code });

interface Call {
  url: string;
  init: RequestInit | undefined;
  answer: (response: Response) => void;
  fail: () => void;
}

function setup() {
  const calls: Call[] = [];
  const onUnauthorized = vi.fn();
  const details = createSeatDetails({
    hallKey: "large",
    fetch: (input, init) =>
      new Promise<Response>((resolve, reject) => {
        calls.push({
          url: String(input),
          init,
          answer: resolve,
          fail: () => reject(new TypeError("Failed to fetch")),
        });
      }),
    onUnauthorized,
  });
  const states: SeatDetailsState["status"][] = [];
  details.subscribe(() => states.push(details.getState().status));
  return { details, calls, onUnauthorized, states };
}

// Lets every settled promise run its continuations.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// Selects a seat; its request is the last call.
function choose(t: ReturnType<typeof setup>, s: SeatMapSeat): Call {
  const before = t.calls.length;
  void t.details.select(s);
  expect(t.details.getState()).toEqual({ status: "loading", seat: s });
  expect(t.calls).toHaveLength(before + 1);
  return t.calls[before];
}

describe("selecting a seat", () => {
  it("D1: loads at once from the seat route, then holds the facts", async () => {
    const t = setup();
    expect(t.details.getState()).toEqual({ status: "idle" });
    const call = choose(t, A);
    expect(call.url).toBe("/api/halls/large/seats/stalls/7/1");
    expect(call.init?.cache).toBe("no-store");
    call.answer(ok(A));
    await settle();
    expect(t.details.getState()).toEqual({
      status: "loaded",
      seat: A,
      facts: facts(A),
    });
    expect(t.states).toEqual(["loading", "loaded"]);
  });

  it("D2: 404 is not found, not an error", async () => {
    const t = setup();
    choose(t, A).answer(status(404));
    await settle();
    expect(t.details.getState()).toEqual({ status: "not_found", seat: A });
  });

  it("D3: 401 goes to the login screen once, with no error", async () => {
    const t = setup();
    choose(t, A).answer(status(401));
    await settle();
    expect(t.onUnauthorized).toHaveBeenCalledTimes(1);
    expect(t.states).not.toContain("error");
    expect(t.states).not.toContain("not_found");
  });

  it.each([
    ["D4: a network error", (call: Call) => call.fail()],
    ["D5: a 500", (call: Call) => call.answer(status(500))],
    [
      "D6: a body that is not JSON",
      (call: Call) => call.answer(new Response("<html>")),
    ],
    ["D6: an empty object", (call: Call) => call.answer(Response.json({}))],
    [
      "D6: a wrong field",
      (call: Call) =>
        call.answer(Response.json({ seat: { ...facts(A), pricePence: "35" } })),
    ],
  ])("%s is the error state", async (_, answer) => {
    const t = setup();
    answer(choose(t, A));
    await settle();
    expect(t.details.getState()).toEqual({ status: "error", seat: A });
    expect(t.onUnauthorized).not.toHaveBeenCalled();
  });

  it("D7: retry asks again for the same seat", async () => {
    const t = setup();
    choose(t, A).answer(status(500));
    await settle();
    void t.details.retry();
    expect(t.details.getState()).toEqual({ status: "loading", seat: A });
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1].url).toBe(t.calls[0].url);
    t.calls[1].answer(ok(A));
    await settle();
    expect(t.details.getState().status).toBe("loaded");
  });

  it("D7: retry does nothing outside the error state", async () => {
    const t = setup();
    void t.details.retry();
    expect(t.calls).toHaveLength(0);
    const call = choose(t, A);
    void t.details.retry();
    expect(t.calls).toHaveLength(1);
    call.answer(status(404));
    await settle();
    void t.details.retry();
    expect(t.calls).toHaveLength(1);
    expect(t.details.getState().status).toBe("not_found");
  });

  it("D11: selecting the selected seat again changes nothing", async () => {
    const t = setup();
    const call = choose(t, A);
    void t.details.select({ ...A });
    expect(t.calls).toHaveLength(1);
    call.answer(ok(A));
    await settle();
    void t.details.select({ ...A });
    expect(t.calls).toHaveLength(1);
    expect(t.states).toEqual(["loading", "loaded"]);
    // Another seat with the same number is another seat.
    void t.details.select({ ...A, row: 6 });
    expect(t.calls).toHaveLength(2);
  });
});

const LATE: [string, (call: Call) => void][] = [
  ["success", (call) => call.answer(ok(A))],
  ["404", (call) => call.answer(status(404))],
  ["500", (call) => call.answer(status(500))],
  ["401", (call) => call.answer(status(401))],
  ["network error", (call) => call.fail()],
];

describe("late answers", () => {
  it.each(LATE)(
    "D8: a late %s for an earlier seat changes nothing",
    async (_, answer) => {
      const t = setup();
      const first = choose(t, A);
      const second = choose(t, B);
      second.answer(ok(B));
      await settle();
      const expected = { status: "loaded", seat: B, facts: facts(B) };
      expect(t.details.getState()).toEqual(expected);
      answer(first);
      await settle();
      expect(t.details.getState()).toEqual(expected);
      expect(t.onUnauthorized).not.toHaveBeenCalled();
    },
  );

  it.each(LATE)(
    "D8: a late %s does not end the newer seat's loading",
    async (_, answer) => {
      const t = setup();
      const first = choose(t, A);
      choose(t, B);
      answer(first);
      await settle();
      expect(t.details.getState()).toEqual({ status: "loading", seat: B });
      expect(t.onUnauthorized).not.toHaveBeenCalled();
    },
  );

  it("D8: a seat left while its body is being read changes nothing", async () => {
    const t = setup();
    const first = choose(t, A);
    let body!: (value: unknown) => void;
    first.answer({
      ok: true,
      status: 200,
      json: () => new Promise((resolve) => (body = resolve)),
    } as Response);
    await settle();
    choose(t, B);
    body({ seat: facts(A) });
    await settle();
    expect(t.details.getState()).toEqual({ status: "loading", seat: B });
  });

  it.each(LATE)(
    "D9: a late %s after closing changes nothing",
    async (_, answer) => {
      const t = setup();
      const call = choose(t, A);
      t.details.close();
      expect(t.details.getState()).toEqual({ status: "idle" });
      answer(call);
      await settle();
      expect(t.details.getState()).toEqual({ status: "idle" });
      expect(t.onUnauthorized).not.toHaveBeenCalled();
    },
  );

  it("D10: closed and selected again: only the newest request counts", async () => {
    const t = setup();
    const first = choose(t, A);
    t.details.close();
    const second = choose(t, A);
    first.answer(ok(A, { viewDescription: "The first answer." }));
    await settle();
    expect(t.details.getState()).toEqual({ status: "loading", seat: A });
    second.answer(ok(A));
    await settle();
    expect(t.details.getState()).toEqual({
      status: "loaded",
      seat: A,
      facts: facts(A),
    });
  });
});

describe("the panel's facts", () => {
  const rows = (s: SeatMapSeat, f: SeatFactsView) =>
    seatFactRows(s, f).map(({ label, value }) => [label, value]);

  it("D12: the eight facts in order", () => {
    expect(rows(A, facts(A))).toEqual([
      ["Section", "Stalls"],
      ["Row", "7"],
      ["Seat", "1"],
      ["Status", "Available"],
      ["Zone", "Rear stalls"],
      ["Price", "£35"],
      ["Access", "Standard seat"],
      ["View", "Rear stalls, with a full view of the stage."],
    ]);
  });

  it("D12: the status is the snapshot's", () => {
    const of = (state: SeatMapSeat["state"]) =>
      new Map(
        rows(seat(1, { state }), facts(A)).map(([l, v]) => [l, v] as const),
      ).get("Status");
    expect(of("available")).toBe("Available");
    expect(of("sold")).toBe("Sold");
    expect(of("yours")).toBe("Your seat");
  });

  it("D12: the other facts are the route's", () => {
    // The snapshot's flag differs: the route wins.
    const got = new Map(
      rows(seat(1, { isWheelchair: false }), {
        ...facts(A),
        isWheelchair: true,
        pricePence: 2250,
        priceZone: "balcony",
      }).map(([l, v]) => [l, v] as const),
    );
    expect(got.get("Access")).toBe("Wheelchair space");
    expect(got.get("Price")).toBe("£22.50");
    expect(got.get("Zone")).toBe("Balcony");
  });

  it("D12: a missing view is worded, an unknown zone is left out", () => {
    const got = rows(
      A,
      facts(A, { viewDescription: null, priceZone: "royal-box" }),
    );
    expect(got.map(([l]) => l)).toEqual([
      "Section",
      "Row",
      "Seat",
      "Status",
      "Price",
      "Access",
      "View",
    ]);
    expect(got.at(-1)).toEqual(["View", "No view description for this seat."]);
    expect(JSON.stringify(got)).not.toContain("royal-box");
  });
});

describe("the route's contract", () => {
  it.each([["Rear stalls, with a full view of the stage."], [null]])(
    "D13: the UI's schema reads what the server sends (view: %s)",
    (viewDescription) => {
      const sent: SeatFacts = SeatFacts.parse({
        hall: { key: "large", name: "Main Hall" },
        section: "stalls",
        row: 7,
        number: 1,
        priceZone: "stalls-rear",
        pricePence: 3500,
        isWheelchair: false,
        viewDescription,
      });
      expect(SeatResponse.parse({ seat: sent }).seat).toEqual(
        facts(A, { viewDescription }),
      );
    },
  );
});
