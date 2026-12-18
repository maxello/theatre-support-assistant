// Reciprocal rank fusion of the FTS and vector rank lists (SPEC §7.3;
// Decision log "Hybrid retrieval plan"; US-14a). Pure: shared by the hybrid
// search, the vector-only ranking and the 14b comparison.
//
// An id's score is the sum of 1 / (RRF_K + rank) over the lists it is in
// (ranks from 1, equal weights); higher first, equal scores by id
// ascending. Each list is a leg's top FAQ_CANDIDATE_DEPTH.

export const RRF_K = 60;
export const FAQ_CANDIDATE_DEPTH = 20;

export function fuseRanks(
  ftsIds: readonly string[],
  vectorIds: readonly string[],
  limit: number,
): string[] {
  const scores = new Map<string, number>();
  for (const list of [ftsIds, vectorIds]) {
    list.forEach((id, index) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + index + 1));
    });
  }
  return [...scores]
    .sort(([a, sa], [b, sb]) => sb - sa || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, limit)
    .map(([id]) => id);
}
