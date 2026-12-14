import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { parseLimitsConfig } from "./config";
import { loadChatLimits } from "./chat-limits";
import { GLOBAL_KEY } from "./counters";
import { noticeText } from "./notice";

// US-9b: the chat page's limits on load (plan B1-B6; criterion 3). The
// budget check is the one admitMessage uses (limits.db.test.ts covers that
// side). The clock is injected: days a few days ahead of the real time, so
// no fixed calendar date; usage_counters is cleared before each test.

const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT = 120_000;

// Midnight UTC three days from now, and noon of that day.
const DAY = new Date(
  `${new Date(Date.now() + 3 * DAY_MS).toISOString().slice(0, 10)}T00:00:00Z`,
);
const NOW = new Date(DAY.getTime() + DAY_MS / 2);
const PREVIOUS_DAY = new Date(DAY.getTime() - DAY_MS);
const NEXT_DAY = new Date(DAY.getTime() + DAY_MS);

const DEFAULTS = parseLimitsConfig({});
const BUDGET_TEXT = noticeText("budget", DEFAULTS);

const setCost = (windowDate: Date, costUsdMicros: number) =>
  getDb().usageCounter.create({
    data: { scope: "global", key: GLOBAL_KEY, windowDate, costUsdMicros },
  });

const load = (now: Date, env: Record<string, string | undefined> = {}) =>
  loadChatLimits(getDb(), { now, env });

beforeEach(async () => {
  await getDb().usageCounter.deleteMany({});
});

describe("loadChatLimits (US-9b)", () => {
  it(
    "B1: with no global row today the chat is open",
    async () => {
      expect(await load(NOW)).toEqual({
        maxMessageChars: 1000,
        closedNotice: null,
      });
    },
    TIMEOUT,
  );

  it(
    "B2: one micro-dollar under the budget the chat is open",
    async () => {
      await setCost(DAY, DEFAULTS.dailyBudgetMicros - 1);
      expect((await load(NOW)).closedNotice).toBeNull();
    },
    TIMEOUT,
  );

  it(
    "B3: at the budget the chat is closed with the budget notice",
    async () => {
      await setCost(DAY, DEFAULTS.dailyBudgetMicros);
      expect((await load(NOW)).closedNotice).toBe(BUDGET_TEXT);
    },
    TIMEOUT,
  );

  it(
    "B4: over the budget the chat is closed",
    async () => {
      await setCost(DAY, DEFAULTS.dailyBudgetMicros + 50_000);
      expect((await load(NOW)).closedNotice).toBe(BUDGET_TEXT);
    },
    TIMEOUT,
  );

  it(
    "B5: a spent budget on another UTC day does not close today",
    async () => {
      await setCost(PREVIOUS_DAY, DEFAULTS.dailyBudgetMicros * 2);
      expect((await load(NOW)).closedNotice).toBeNull();

      // The window ends at midnight UTC: the last instant of DAY is closed,
      // the first of the next day is open.
      await setCost(DAY, DEFAULTS.dailyBudgetMicros);
      expect((await load(new Date(NEXT_DAY.getTime() - 1))).closedNotice).toBe(
        BUDGET_TEXT,
      );
      expect((await load(NEXT_DAY)).closedNotice).toBeNull();
    },
    TIMEOUT,
  );

  it(
    "B6: the budget and the character limit come from env",
    async () => {
      await setCost(DAY, 10);
      expect((await load(NOW)).closedNotice).toBeNull();
      const env = {
        DEMO_DAILY_BUDGET_USD: "0.00001",
        DEMO_MAX_MESSAGE_CHARS: "250",
      };
      expect(await load(NOW, env)).toEqual({
        maxMessageChars: 250,
        closedNotice: noticeText("budget", parseLimitsConfig(env)),
      });
    },
    TIMEOUT,
  );
});
