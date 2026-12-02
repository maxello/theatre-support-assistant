import { describe, expect, it } from "vitest";
import { fnv1a32, mulberry32, pickDistinct } from "./prng";

// US-3a part 2: deterministic randomness for the seed (no Math.random).

describe("fnv1a32", () => {
  it("matches the published FNV-1a 32-bit test vectors", () => {
    expect(fnv1a32("")).toBe(0x811c9dc5);
    expect(fnv1a32("a")).toBe(0xe40c292c);
    expect(fnv1a32("foobar")).toBe(0xbf9cf968);
  });
});

describe("mulberry32", () => {
  it("gives the same sequence for the same seed, in [0, 1)", () => {
    const a = mulberry32(fnv1a32("2027-03-27:large:1930"));
    const b = mulberry32(fnv1a32("2027-03-27:large:1930"));
    const first = Array.from({ length: 100 }, () => a());
    const second = Array.from({ length: 100 }, () => b());

    expect(first).toEqual(second);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
    // Not a constant sequence.
    expect(new Set(first).size).toBeGreaterThan(90);
  });

  it("gives different sequences for different seeds", () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    const first = Array.from({ length: 10 }, () => a());
    const second = Array.from({ length: 10 }, () => b());

    expect(first).not.toEqual(second);
  });
});

describe("pickDistinct", () => {
  const items = Array.from({ length: 20 }, (_, i) => i);

  it("picks n distinct items from the list", () => {
    const picked = pickDistinct(mulberry32(7), items, 5);

    expect(picked).toHaveLength(5);
    expect(new Set(picked).size).toBe(5);
    for (const item of picked) expect(items).toContain(item);
  });

  it("is deterministic for the same seed and leaves the input unchanged", () => {
    const copy = [...items];

    expect(pickDistinct(mulberry32(7), items, 5)).toEqual(
      pickDistinct(mulberry32(7), items, 5),
    );
    expect(items).toEqual(copy);
  });

  it("depends on the seed", () => {
    expect(pickDistinct(mulberry32(7), items, 5)).not.toEqual(
      pickDistinct(mulberry32(8), items, 5),
    );
  });
});
