import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { showsOnDay } from "@/db/seed/repertoire";

// US-11a AC1 (SPEC §7.1; Decision log "US-11 details"): the knowledge base
// holds no live data and no contact channels. No calendar dates, no
// performance titles, no prices, no URLs, emails or phone numbers.

const dir = path.join(process.cwd(), "kb");
const files = readdirSync(dir)
  .filter((name) => name.endsWith(".md"))
  .sort()
  .map((name) => ({ name, text: readFileSync(path.join(dir, name), "utf8") }));

const MONTHS =
  "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec";
const WEEKDAYS =
  "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun";

const FORBIDDEN: [string, RegExp][] = [
  ["a year", /\b(1[89]|2\d)\d{2}\b/],
  [
    "a day before a month",
    new RegExp(`\\b\\d{1,2}(st|nd|rd|th)?\\s+(of\\s+)?(${MONTHS})\\b`, "i"),
  ],
  [
    "a month before a day",
    new RegExp(`\\b(${MONTHS})\\.?\\s+\\d{1,2}(st|nd|rd|th)?\\b`, "i"),
  ],
  [
    "a weekday with a date",
    new RegExp(
      `\\b(${WEEKDAYS})\\b,?\\s+(the\\s+)?\\d{1,2}(st|nd|rd|th)?\\b`,
      "i",
    ),
  ],
  ["a numeric date", /\b\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\b/],
  [
    "a URL",
    /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|co\.uk|org|org\.uk|uk|net|io|london)\b/i,
  ],
  ["an email", /[^\s@]+@[^\s@]+\.[^\s@]+/],
  ["a phone number", /\+?\d[\d ()-]{7,}\d/],
  ["a pound price", /£|\bgbp\b|\bpence\b|\d+p\b/i],
  [
    "a contact channel",
    /\b(phone|telephone|call us|e-?mail|website|web site|contact us|contact the|online)\b/i,
  ],
];

// Every title of the repertoire, collected from a year of days.
function repertoireTitles(): string[] {
  const titles = new Set<string>();
  const start = Date.UTC(2027, 0, 4);
  for (let i = 0; i < 366; i++) {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    for (const show of showsOnDay(day)) titles.add(show.title);
  }
  return [...titles];
}

describe("knowledge base content", () => {
  it("K1: has files to check", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(FORBIDDEN)("K2: contains no %s", (_label, pattern) => {
    for (const { name, text } of files) {
      expect(text.match(pattern)?.[0], name).toBeUndefined();
    }
  });

  it("K3: names no performance title", () => {
    const titles = repertoireTitles();
    expect(titles.length).toBeGreaterThan(0);
    for (const { name, text } of files) {
      for (const title of titles) {
        expect(text.toLowerCase(), `${name}: ${title}`).not.toContain(
          title.toLowerCase(),
        );
      }
    }
  });

  it("K4: covers every §7.1 topic", () => {
    const all = files.map((f) => f.text.toLowerCase()).join("\n");
    for (const topic of [
      "return",
      "late",
      "cloakroom",
      "park",
      "dress code",
      "age limit",
      "wheelchair",
    ]) {
      expect(all, topic).toContain(topic);
    }
  });

  // The patterns must catch what they are for (they guard the tests above).
  it.each([
    ["a year", "Since 2019."],
    ["a day before a month", "On 12 March."],
    ["a month before a day", "On March 12th."],
    ["a weekday with a date", "On Friday 12."],
    ["a numeric date", "On 12/03/27."],
    ["a URL", "See candlewick.co.uk now."],
    ["an email", "Write to box@candlewick.co.uk."],
    ["a phone number", "Ring 020 7946 0000."],
    ["a pound price", "It costs £5."],
    ["a contact channel", "Please call us."],
  ])("K5: the %s pattern catches a sample", (label, sample) => {
    const pattern = FORBIDDEN.find(([name]) => name === label)?.[1];
    expect(pattern).toBeDefined();
    expect(pattern!.test(sample)).toBe(true);
  });
});
