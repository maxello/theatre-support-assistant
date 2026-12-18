import { describe, expect, it } from "vitest";
import { fuseRanks } from "./faq-fusion";

// US-14a AC5 (plan F1-F7, D6): reciprocal rank fusion with k = 60 and equal
// weights; an id's score is the sum of 1 / (k + rank) over the lists it is
// in (ranks from 1); higher first, equal scores by id ascending.

describe("fuseRanks", () => {
  it("F1: the result is the union of both lists", () => {
    const fused = fuseRanks(["a", "b"], ["c", "a"], 10);
    expect([...fused].sort()).toEqual(["a", "b", "c"]);
  });

  it("F2: an id in both lists beats one ranked first in one list only", () => {
    // b: 1/62 + 1/61; a: 1/61; c: 1/62.
    expect(fuseRanks(["a", "b"], ["b", "c"], 10)).toEqual(["b", "a", "c"]);
  });

  it("F3: equal scores are ordered by id ascending", () => {
    // z and a are both first in one list; m and b both second.
    expect(fuseRanks(["z", "m"], ["a", "b"], 10)).toEqual(["a", "z", "b", "m"]);
  });

  it("F4: FTS-only input gives the FTS order", () => {
    expect(fuseRanks(["c", "a", "b"], [], 10)).toEqual(["c", "a", "b"]);
  });

  it("F5: vector-only input gives the vector order", () => {
    expect(fuseRanks([], ["c", "a", "b"], 10)).toEqual(["c", "a", "b"]);
  });

  it("F6: the result is cut to `limit`", () => {
    expect(fuseRanks(["a", "b", "c"], ["d", "e"], 2)).toEqual(["a", "d"]);
  });

  it("F7: two empty lists give []", () => {
    expect(fuseRanks([], [], 4)).toEqual([]);
  });
});
