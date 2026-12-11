export type HomepageRecommendationLike = {
  id: string;
  type: "FOUND" | "LOST";
  score: number;
  matchedAgainst: string;
};

export const MAX_HOMEPAGE_RECOMMENDATIONS = 3;

/**
 * Selects up to 3 recommendations for the homepage ordered highest match percentage
 * to lowest:
 * 1. If the user has matches from their reported Lost or Found items, prioritize those.
 * 2. Otherwise, fall back to matches from the user's saved Personal Inventory.
 * 3. Returns [] when no suitable matches exist so a compact empty state is shown.
 */
export function selectHomepageRecommendations<T extends HomepageRecommendationLike>(
  matches: readonly T[],
  limit: number = MAX_HOMEPAGE_RECOMMENDATIONS,
): T[] {
  if (!matches.length) return [];

  const reportMatches = matches.filter(
    (entry) =>
      entry.matchedAgainst.startsWith("Your lost ") ||
      entry.matchedAgainst.startsWith("Your found "),
  );
  const inventoryMatches = matches.filter((entry) =>
    entry.matchedAgainst.startsWith("Saved item "),
  );

  const pool =
    reportMatches.length > 0
      ? reportMatches
      : inventoryMatches.length > 0
        ? inventoryMatches
        : [...matches];

  return pool
    .slice()
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(0, limit));
}
