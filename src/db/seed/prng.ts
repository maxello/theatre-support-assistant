// Deterministic pseudo-random numbers for the seed: mulberry32 seeded by a
// 32-bit FNV-1a hash of a stable string (e.g. an event's stable_key).
// Never Math.random.

// 32-bit FNV-1a hash of a string (UTF-16 code units), as an unsigned integer.
export function fnv1a32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

// mulberry32 generator: returns numbers in [0, 1).
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Picks n distinct items in a deterministic order for the given generator
// (a partial Fisher-Yates shuffle of a copy; the input is not changed).
export function pickDistinct<T>(
  rng: () => number,
  items: readonly T[],
  n: number,
): T[] {
  if (n > items.length) {
    throw new Error(`Cannot pick ${n} of ${items.length} items`);
  }
  const pool = [...items];
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(rng() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n);
}
