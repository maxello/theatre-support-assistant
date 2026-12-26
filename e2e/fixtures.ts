import { expect, test as base } from "@playwright/test";

// Every spec imports `test` and `expect` from here, not from
// "@playwright/test": the automatic fixture fails a test in which the browser
// reported a Content-Security-Policy violation (SPEC §8.4, Decision log
// "Security headers"). Chromium writes each one to the console; the listener
// is on the context, so it hears all of its pages and popups. A context that
// a test opens itself (browser.newContext()) is not covered.

export * from "@playwright/test";

interface CspFixtures {
  // The violations so far. A test that causes one on purpose checks it and
  // empties the list (`splice(0)`).
  cspViolations: string[];
}

export const test = base.extend<CspFixtures>({
  cspViolations: [
    async ({ context }, provide) => {
      const violations: string[] = [];
      context.on("console", (message) => {
        if (message.text().includes("Content Security Policy")) {
          violations.push(message.text());
        }
      });
      await provide(violations);
      expect(violations, "Content-Security-Policy violations").toEqual([]);
    },
    { auto: true },
  ],
});
