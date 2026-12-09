import { NextRequest, NextResponse } from "next/server";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { buildHalls } from "@/db/seed/halls";
import { handleGetSeat, type SeatPathParams } from "./seat-handlers";
import { signIn, type PersonaChoice } from "./session";

// US-8a AC5 (SPEC §5.6, §8.1; Decision log "Seat details"; plan D4, D5):
// GET /api/halls/:key/seats/:section/:row/:n against theatre_test seeded at
// a fixed NOW. Real Requests with session cookies from signIn; the clock is
// injected. Order: customer session (401), then params and seat (404).

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2027-01-13T12:00:00Z");
const LATER = new Date(NOW.getTime() + HOUR);

const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;

const NO_STORE = "private, no-store";
const NOT_FOUND = '{"error":"Not found"}';
const UNAUTHORIZED = '{"error":"Unauthorized"}';

type Jar = Record<string, string>;

const HALLS = new Map(buildHalls().map((hall) => [hall.key, hall]));

function getRequest(path: string, jar: Jar = {}): NextRequest {
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  return new NextRequest(`${ORIGIN}${path}`, {
    method: "GET",
    headers: cookie ? { cookie } : {},
  });
}

// A fresh browser signed in as `persona` at `now`: its cookies.
async function signInAs(persona: PersonaChoice, now: Date = NOW): Promise<Jar> {
  const jar: Jar = {};
  const response = NextResponse.json({});
  await signIn(getRequest("/api/demo-login"), response, persona, {
    db: getDb(),
    now,
  });
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  return jar;
}

const seat = (jar: Jar, params: SeatPathParams, now: Date = NOW) =>
  handleGetSeat(
    getRequest(
      `/api/halls/${encodeURIComponent(params.key)}/seats/${encodeURIComponent(
        params.section,
      )}/${encodeURIComponent(params.row)}/${encodeURIComponent(params.n)}`,
      jar,
    ),
    params,
    { db: getDb(), now },
  );

const WHEELCHAIR: SeatPathParams = {
  key: "large",
  section: "stalls",
  row: "7",
  n: "1",
};

function expectNoStore(response: Response) {
  expect(response.headers.get("cache-control")).toBe(NO_STORE);
}

let jarA: Jar;

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  jarA = await signInAs("a");
}, TIMEOUT);

describe("GET /api/halls/:key/seats/:section/:row/:n", () => {
  it(
    "H1: gives a customer the seat's facts",
    async () => {
      const hall = HALLS.get("large")!;
      const planSeat = hall.seats.find(
        (s) => s.section === "stalls" && s.row === 7 && s.number === 1,
      )!;
      const response = await seat(jarA, WHEELCHAIR);
      expect(response.status).toBe(200);
      expectNoStore(response);
      expect(await response.json()).toEqual({
        seat: {
          hall: { key: "large", name: hall.name },
          section: "stalls",
          row: 7,
          number: 1,
          priceZone: planSeat.priceZone,
          pricePence: planSeat.price,
          isWheelchair: true,
          viewDescription: planSeat.viewDescription,
        },
      });
    },
    TIMEOUT,
  );

  it(
    "H2: gives a balcony seat's facts",
    async () => {
      const hall = HALLS.get("large")!;
      const planSeat = hall.seats.find(
        (s) => s.section === "balcony" && s.row === 2 && s.number === 10,
      )!;
      const response = await seat(jarA, {
        key: "large",
        section: "balcony",
        row: "2",
        n: "10",
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.seat.priceZone).toBe(planSeat.priceZone);
      expect(body.seat.pricePence).toBe(planSeat.price);
      expect(body.seat.isWheelchair).toBe(false);
    },
    TIMEOUT,
  );

  it.each([
    ["an unknown hall", { ...WHEELCHAIR, key: "medium" }],
    ["an unknown seat", { ...WHEELCHAIR, row: "99" }],
    ["a number past the row", { ...WHEELCHAIR, n: "99" }],
    [
      "the Studio section in the Main Hall",
      { ...WHEELCHAIR, section: "studio", row: "1" },
    ],
    [
      "the balcony in the Studio",
      { key: "small", section: "balcony", row: "1", n: "1" },
    ],
  ])(
    "H3: %s gets 404",
    async (_label, params) => {
      const response = await seat(jarA, params);
      expect(response.status).toBe(404);
      expectNoStore(response);
      expect(await response.text()).toBe(NOT_FOUND);
    },
    TIMEOUT,
  );

  it.each([
    ["a capitalised hall", { ...WHEELCHAIR, key: "Large" }],
    ["an upper-case section", { ...WHEELCHAIR, section: "STALLS" }],
    ["row 0", { ...WHEELCHAIR, row: "0" }],
    ["a negative row", { ...WHEELCHAIR, row: "-1" }],
    ["a leading zero", { ...WHEELCHAIR, row: "07" }],
    ["a fraction", { ...WHEELCHAIR, n: "1.5" }],
    ["a word", { ...WHEELCHAIR, n: "abc" }],
    ["a row past 9999", { ...WHEELCHAIR, row: "10000" }],
    ["a huge number", { ...WHEELCHAIR, n: "99999999999" }],
  ])(
    "H4: invalid params (%s) get 404, as an invalid ticket id does",
    async (_label, params) => {
      const response = await seat(jarA, params);
      expect(response.status).toBe(404);
      expectNoStore(response);
      expect(await response.text()).toBe(NOT_FOUND);
    },
    TIMEOUT,
  );
});

describe("the seat route needs a live customer session", () => {
  const sessions: [string, () => Promise<{ jar: Jar; now: Date }>][] = [
    ["no cookie", async () => ({ jar: {}, now: NOW })],
    [
      "only an operator session",
      async () => ({ jar: await signInAs("operator"), now: NOW }),
    ],
    [
      "an operator token sent as sess_customer",
      async () => {
        const operator = await signInAs("operator");
        return { jar: { sess_customer: operator.sess_operator }, now: NOW };
      },
    ],
    [
      "an expired customer session",
      async () => ({ jar: await signInAs("a", NOW), now: LATER }),
    ],
  ];

  it.each(sessions)(
    "H5: %s gets 401",
    async (_label, makeSession) => {
      const { jar, now } = await makeSession();
      const response = await seat(jar, WHEELCHAIR, now);
      expect(response.status).toBe(401);
      expectNoStore(response);
      expect(await response.text()).toBe(UNAUTHORIZED);
    },
    TIMEOUT,
  );

  it(
    "H6: checks the session before the params: no session and invalid params is 401",
    async () => {
      const response = await seat({}, { ...WHEELCHAIR, key: "medium" });
      expect(response.status).toBe(401);
      expect(await response.text()).toBe(UNAUTHORIZED);
    },
    TIMEOUT,
  );
});
