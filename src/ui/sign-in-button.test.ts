import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LIMITS } from "@/server/limits/config";
import { noticeText } from "@/server/limits/notice";
import { requestSignIn, SIGN_IN_ERROR } from "./sign-in-button";

// The hook's module imports useRouter; only the request logic runs here.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

// US-9b: the sign-in request behind useSignIn (plan S1-S3; criterion 6).

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const LOGIN_TEXT = noticeText("login", DEFAULT_LIMITS);

describe("requestSignIn", () => {
  it("S1: a 429 login notice gives the server's text as the alert", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        json(429, { notice: { kind: "login", text: LOGIN_TEXT } }),
      );
    expect(await requestSignIn(fetch, "a")).toEqual({
      ok: false,
      alert: LOGIN_TEXT,
    });
  });

  it.each([
    ["a 500", () => Promise.resolve(json(500, { error: "x" }))],
    [
      "a 429 with an invalid body",
      () => Promise.resolve(json(429, { notice: { kind: "login" } })),
    ],
    [
      "a 429 with a chat kind",
      () =>
        Promise.resolve(
          json(429, {
            notice: {
              kind: "visitor",
              text: noticeText("visitor", DEFAULT_LIMITS),
            },
          }),
        ),
    ],
    ["a network failure", () => Promise.reject(new TypeError("offline"))],
  ])("S2: %s gives the generic alert", async (_name, respond) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(respond);
    expect(await requestSignIn(fetch, "a")).toEqual({
      ok: false,
      alert: SIGN_IN_ERROR,
    });
    expect(SIGN_IN_ERROR).toBe("Something went wrong. Please try again.");
  });

  it("S3: a 200 is ok; the request posts the persona", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(json(200, { ok: true }));
    expect(await requestSignIn(fetch, "operator")).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/demo-login");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ persona: "operator" });
  });
});
