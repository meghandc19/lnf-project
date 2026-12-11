const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "with", "in", "on", "at", "of", "for", "my", "this", "that", "near", "from", "to", "is",
]);

const GENERIC_ITEM_NOUNS = new Set([
  "phone",
  "mobile",
  "cellphone",
  "smartphone",
  "wallet",
  "bag",
  "backpack",
  "watch",
  "smartwatch",
  "headphones",
  "earbuds",
  "laptop",
  "keys",
  "key",
  "bottle",
  "book",
  "notebook",
  "card",
  "id",
  "holder",
  "item",
  "belonging",
  "electronics",
  "accessories",
  "clothing",
  "jewellery",
  "other",
]);

function normalizeTokens(value: string | null | undefined): string[] {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[‐‑‒–—-]+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function closeWord(left: string, right: string): boolean {
  if (left === right) return true;
  if (left.length >= 4 && right.length >= 4 && (left.includes(right) || right.includes(left))) return true;
  if (Math.abs(left.length - right.length) > 1 || left.length < 4 || right.length < 4) return false;
  let row = Array.from({ length: right.length + 1 }, (_, idx) => idx);
  for (let i = 1; i <= left.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= right.length; j += 1) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + Number(left[i - 1] !== right[j - 1]));
    }
    row = next;
  }
  return row[right.length] <= 1;
}

function overlapRatio(source: string[], target: string[]): number {
  if (!source.length || !target.length) return 0;
  const matched = source.filter((tok) => target.some((cand) => closeWord(tok, cand))).length;
  return matched / source.length;
}

export type InventoryMatchSubject = {
  name: string;
  category?: string | null;
  brand?: string | null;
  model?: string | null;
  color?: string | null;
  details?: string | null;
};

export type ReportMatchTarget = {
  title: string;
  category?: string | null;
  subcategory?: string | null;
  brand?: string | null;
  model?: string | null;
  color?: string | null;
  description?: string | null;
  identifyingMarks?: string | null;
  material?: string | null;
};

export type FoundMatchTarget = ReportMatchTarget;

export type InventoryMatchEvaluation = {
  matched: boolean;
  score: number;
  reasons: string[];
  summaryReason: string;
};

/**
 * Weighted similarity check connecting Personal Inventory items to approved Found reports.
 * Never triggers on generic single-category / single-noun similarities alone (e.g., "Phone").
 * Never inspects privateIdentifier / serial numbers for public or friend comparison outputs.
 */
export function evaluateInventoryMatch(
  inventory: InventoryMatchSubject,
  found: FoundMatchTarget,
): InventoryMatchEvaluation {
  const foundAllTokens = [
    ...new Set([
      ...normalizeTokens(found.title),
      ...normalizeTokens(found.subcategory),
      ...normalizeTokens(found.brand),
      ...normalizeTokens(found.model),
      ...normalizeTokens(found.color),
      ...normalizeTokens(found.description),
      ...normalizeTokens(found.identifyingMarks),
      ...normalizeTokens(found.material),
    ]),
  ];

  const invNameTokens = [...new Set(normalizeTokens(inventory.name))];
  const specificNameTokens = invNameTokens.filter((tok) => !GENERIC_ITEM_NOUNS.has(tok));
  const genericNameTokens = invNameTokens.filter((tok) => GENERIC_ITEM_NOUNS.has(tok));

  const specificNameHitCount = specificNameTokens.filter((tok) =>
    foundAllTokens.some((cand) => closeWord(tok, cand)),
  ).length;
  const genericNameHitCount = genericNameTokens.filter((tok) =>
    foundAllTokens.some((cand) => closeWord(tok, cand)),
  ).length;

  let score = 0;
  let signals = 0;
  const reasons: string[] = [];

  if (specificNameTokens.length > 0 && specificNameHitCount > 0) {
    score += Math.round((specificNameHitCount / specificNameTokens.length) * 28);
    signals += 1;
    reasons.push("matching item name");
  } else if (genericNameHitCount > 0) {
    // Shared generic word like "phone" or "wallet" provides weak context only.
    score += 8;
  }

  // Brand weighted check (+22 exact/fuzzy match, -30 clear conflict)
  const invBrandTokens = normalizeTokens(inventory.brand);
  const foundBrandTokens = normalizeTokens(found.brand);
  let hasBrandConflict = false;
  if (invBrandTokens.length > 0) {
    if (foundBrandTokens.length > 0) {
      const ratio = overlapRatio(invBrandTokens, foundBrandTokens);
      if (ratio >= 0.5) {
        score += 22;
        signals += 1;
        reasons.push(`brand (${inventory.brand?.trim()})`);
      } else {
        score -= 30;
        hasBrandConflict = true;
      }
    } else if (overlapRatio(invBrandTokens, foundAllTokens) >= 0.5) {
      score += 18;
      signals += 1;
      reasons.push(`brand (${inventory.brand?.trim()})`);
    }
  }

  // Model weighted check (+24 direct/shared model tokens, -18 clear conflict)
  const invModelTokens = normalizeTokens(inventory.model).filter((t) => t !== "series");
  const foundModelTarget = [...normalizeTokens(found.model), ...foundAllTokens];
  if (invModelTokens.length > 0) {
    const ratio = overlapRatio(invModelTokens, foundModelTarget);
    if (ratio >= 0.5) {
      score += 24;
      signals += 1;
      reasons.push(`model (${inventory.model?.trim()})`);
    } else if (found.model?.trim() && overlapRatio(invModelTokens, normalizeTokens(found.model)) === 0) {
      score -= 18;
    }
  }

  // Color weighted check (+14 match, -20 clear conflict)
  const invColorTokens = normalizeTokens(inventory.color);
  const foundColorTokens = normalizeTokens(found.color);
  let hasColorConflict = false;
  if (invColorTokens.length > 0) {
    if (foundColorTokens.length > 0) {
      if (overlapRatio(invColorTokens, foundColorTokens) > 0) {
        score += 14;
        signals += 1;
        reasons.push(`color (${inventory.color?.trim()})`);
      } else {
        score -= 20;
        hasColorConflict = true;
      }
    } else if (overlapRatio(invColorTokens, foundAllTokens) > 0) {
      score += 11;
      signals += 1;
      reasons.push(`color (${inventory.color?.trim()})`);
    }
  }

  // Distinguishing details / appearance check (+18 max)
  const invDetailsTokens = normalizeTokens(inventory.details).filter((t) => !GENERIC_ITEM_NOUNS.has(t));
  const detailTarget = [
    ...normalizeTokens(found.description),
    ...normalizeTokens(found.identifyingMarks),
    ...normalizeTokens(found.material),
    ...normalizeTokens(found.title),
  ];
  if (invDetailsTokens.length > 0) {
    const detailMatches = invDetailsTokens.filter((tok) => detailTarget.some((cand) => closeWord(tok, cand))).length;
    if (detailMatches >= 1) {
      const detailScore = Math.min(18, detailMatches * 6 + Math.round((detailMatches / invDetailsTokens.length) * 6));
      score += detailScore;
      if (detailMatches >= 2 || detailScore >= 10) {
        signals += 1;
        reasons.push("distinguishing details");
      }
    }
  }

  // Supporting category bonus (ONLY counts when at least one non-generic signal exists)
  const sameCategory =
    Boolean(inventory.category?.trim()) &&
    Boolean(found.category?.trim()) &&
    inventory.category!.trim().toLowerCase() === found.category!.trim().toLowerCase();
  if (sameCategory && signals > 0) {
    score += 8;
  }

  const boundedScore = Math.max(0, Math.min(100, Math.round(score)));
  const matched = !hasBrandConflict && !hasColorConflict && boundedScore >= 54 && signals >= 2;

  const summaryReason =
    reasons.length > 0
      ? `Matches ${reasons.join(", ")}`
      : `Low similarity (${boundedScore}%)`;

  return {
    matched,
    score: boundedScore,
    reasons,
    summaryReason,
  };
}
