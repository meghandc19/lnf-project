import { z } from "zod";
import { scoreInventoryMatch, scorePossibleMatch } from "../items/matching";
import { prisma } from "../prisma";
import { callGeminiJson, wrapUntrustedBlock } from "./gemini";

export type RecommendedMatchItem = {
  id: string;
  type: "FOUND" | "LOST";
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  imageUrl: string | null;
  score: number;
  reason: string;
  matchedAgainst: string;
  href: string;
};

type MatchComparable = {
  id: string;
  userId: string;
  title: string;
  category: string;
  description: string;
  brand: string | null;
  color: string | null;
  location: string;
  occurredAt: Date;
  imageUrl: string | null;
};

export function buildDeterministicMatchReason(
  lost: { category: string; brand?: string | null; color?: string | null; location: string },
  found: { category: string; brand?: string | null; color?: string | null; location: string },
  score: number,
): string {
  const hints: string[] = [];
  if (lost.category === found.category) hints.push(`same category (${lost.category})`);
  if (lost.brand && found.brand && lost.brand.trim().toLowerCase() === found.brand.trim().toLowerCase()) {
    hints.push(`same brand (${found.brand.trim()})`);
  }
  if (lost.color && found.color && lost.color.trim().toLowerCase() === found.color.trim().toLowerCase()) {
    hints.push(`similar color (${found.color.trim()})`);
  }
  if (lost.location && found.location) {
    const a = lost.location.toLowerCase();
    const b = found.location.toLowerCase();
    if (a.includes(b) || b.includes(a)) hints.push("matching area");
  }
  if (hints.length === 0) return `Potential text and attribute similarity (${Math.round(score)}% score).`;
  return `Potential match: ${hints.slice(0, 3).join(", ")} (${Math.round(score)}% similarity).`;
}

const matchReasonSchema = z.object({
  reasons: z.array(
    z.object({
      id: z.string(),
      explanation: z.string().max(160),
    }),
  ).max(6),
});

export async function syncMatchesForApprovedItem(params: {
  type: "LOST" | "FOUND";
  itemId: string;
}) {
  const source =
    params.type === "LOST"
      ? await prisma.lostItem.findFirst({
        where: { id: params.itemId, deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
        select: {
          id: true,
          userId: true,
          title: true,
          description: true,
          brand: true,
          color: true,
          location: true,
          lostAt: true,
          category: { select: { name: true } },
        },
      }).then((r) => r ? { ...r, occurredAt: r.lostAt, category: r.category.name } : null)
      : await prisma.foundItem.findFirst({
        where: { id: params.itemId, deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
        select: {
          id: true,
          userId: true,
          title: true,
          description: true,
          brand: true,
          color: true,
          location: true,
          foundAt: true,
          category: { select: { name: true } },
        },
      }).then((r) => r ? { ...r, occurredAt: r.foundAt, category: r.category.name } : null);

  if (!source) return;

  const oppositeRows =
    params.type === "LOST"
      ? await prisma.foundItem.findMany({
        where: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
        orderBy: { createdAt: "desc" },
        take: 60,
        select: {
          id: true,
          userId: true,
          title: true,
          description: true,
          brand: true,
          color: true,
          location: true,
          foundAt: true,
          category: { select: { name: true } },
        },
      }).then((rows) => rows.map((r) => ({ ...r, occurredAt: r.foundAt, category: r.category.name })))
      : await prisma.lostItem.findMany({
        where: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
        orderBy: { createdAt: "desc" },
        take: 60,
        select: {
          id: true,
          userId: true,
          title: true,
          description: true,
          brand: true,
          color: true,
          location: true,
          lostAt: true,
          category: { select: { name: true } },
        },
      }).then((rows) => rows.map((r) => ({ ...r, occurredAt: r.lostAt, category: r.category.name })));

  const scored = oppositeRows
    .map((candidate) => {
      const lost = params.type === "LOST" ? source : candidate;
      const found = params.type === "FOUND" ? source : candidate;
      const score = scorePossibleMatch(lost, found);
      return { candidate, lost, found, score };
    })
    .filter((entry) => entry.score >= 48)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  if (scored.length === 0) return;

  const explanationMap = new Map<string, string>();
  for (const item of scored) {
    explanationMap.set(
      item.candidate.id,
      buildDeterministicMatchReason(item.lost, item.found, item.score),
    );
  }

  // Enrich top explanations using Gemini when free-tier quota is available; always retain deterministic fallback.
  const promptLines = [
    `Source ${params.type} item: ${wrapUntrustedBlock("source", `${source.title} | ${source.category} | ${source.color ?? ""} ${source.brand ?? ""} | ${source.location}`, 240)}`,
    "Write short factual 1-sentence match reasons (<= 120 chars each) for why each candidate might match:",
    ...scored.slice(0, 3).map((entry) =>
      `${entry.candidate.id}: ${wrapUntrustedBlock("candidate", `${entry.candidate.title} | ${entry.candidate.category} | ${entry.candidate.color ?? ""} ${entry.candidate.brand ?? ""} | ${entry.candidate.location}`, 220)}`,
    ),
  ];

  const aiResult = await callGeminiJson({
    systemInstruction:
      "You write ultra-concise lost-and-found match hints for REVOK. Never reveal private data or guarantee ownership. Return JSON ONLY: {\"reasons\":[{\"id\":\"...\",\"explanation\":\"...\"}]}",
    promptText: promptLines.join("\n"),
    schema: matchReasonSchema,
    timeoutMs: 8000,
    maxOutputTokens: 280,
  });

  if (aiResult.ok) {
    for (const reasonEntry of aiResult.data.reasons) {
      if (explanationMap.has(reasonEntry.id) && reasonEntry.explanation.trim()) {
        explanationMap.set(reasonEntry.id, reasonEntry.explanation.trim().slice(0, 160));
      }
    }
  }

  for (const entry of scored) {
    await prisma.match.upsert({
      where: {
        lostItemId_foundItemId: {
          lostItemId: entry.lost.id,
          foundItemId: entry.found.id,
        },
      },
      create: {
        lostItemId: entry.lost.id,
        foundItemId: entry.found.id,
        score: entry.score,
        reason: explanationMap.get(entry.candidate.id) ?? null,
        status: "PENDING",
      },
      update: {
        score: entry.score,
        reason: explanationMap.get(entry.candidate.id) ?? null,
      },
    });
  }
}

export async function getRecommendedMatchesForUser(userId: string): Promise<RecommendedMatchItem[]> {
  const [userLost, userFound, userInventory, storedMatches] = await Promise.all([
    prisma.lostItem.findMany({
      where: { userId, deletedAt: null, status: "ACTIVE", moderation: { not: "BLOCKED" } },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: {
        id: true,
        userId: true,
        title: true,
        description: true,
        brand: true,
        color: true,
        location: true,
        lostAt: true,
        category: { select: { name: true } },
      },
    }),
    prisma.foundItem.findMany({
      where: { userId, deletedAt: null, status: "ACTIVE", moderation: { not: "BLOCKED" } },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: {
        id: true,
        userId: true,
        title: true,
        description: true,
        brand: true,
        color: true,
        location: true,
        foundAt: true,
        category: { select: { name: true } },
      },
    }),
    prisma.inventoryItem.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { id: true, name: true, brand: true, color: true },
    }),
    prisma.match.findMany({
      where: {
        status: { in: ["PENDING", "ACCEPTED"] },
        score: { gte: 48 },
        OR: [
          {
            lostItem: { userId, deletedAt: null, status: "ACTIVE" },
            foundItem: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
          },
          {
            foundItem: { userId, deletedAt: null, status: "ACTIVE" },
            lostItem: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
          },
        ],
      },
      orderBy: { score: "desc" },
      take: 12,
      select: {
        score: true,
        reason: true,
        lostItem: {
          select: {
            id: true,
            userId: true,
            title: true,
            location: true,
            lostAt: true,
            category: { select: { name: true } },
            images: { select: { url: true }, take: 1 },
          },
        },
        foundItem: {
          select: {
            id: true,
            userId: true,
            title: true,
            location: true,
            foundAt: true,
            category: { select: { name: true } },
            images: { select: { url: true }, take: 1 },
          },
        },
      },
    }),
  ]);

  if (userLost.length === 0 && userFound.length === 0 && userInventory.length === 0) {
    return [];
  }

  const recommendations = new Map<string, RecommendedMatchItem>();

  for (const row of storedMatches) {
    const userIsLostOwner = row.lostItem.userId === userId;
    const target = userIsLostOwner
      ? {
        id: row.foundItem.id,
        type: "FOUND" as const,
        title: row.foundItem.title,
        category: row.foundItem.category.name,
        location: row.foundItem.location,
        occurredAt: row.foundItem.foundAt.toISOString(),
        imageUrl: row.foundItem.images[0]?.url ?? null,
        matchedAgainst: `Your lost “${row.lostItem.title}”`,
      }
      : {
        id: row.lostItem.id,
        type: "LOST" as const,
        title: row.lostItem.title,
        category: row.lostItem.category.name,
        location: row.lostItem.location,
        occurredAt: row.lostItem.lostAt.toISOString(),
        imageUrl: row.lostItem.images[0]?.url ?? null,
        matchedAgainst: `Your found “${row.foundItem.title}”`,
      };

    const key = `${target.type}:${target.id}`;
    const existing = recommendations.get(key);
    if (!existing || row.score > existing.score) {
      recommendations.set(key, {
        ...target,
        score: Math.round(row.score),
        reason: row.reason ?? `Potential match (${Math.round(row.score)}% similarity).`,
        href: `/items/${target.type.toLowerCase()}/${target.id}`,
      });
    }
  }

  // Live deterministic candidate lookup (zero Gemini calls on page load)
  const [publicFound, publicLost] = await Promise.all([
    userLost.length > 0 || userInventory.length > 0
      ? prisma.foundItem.findMany({
        where: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
        orderBy: { createdAt: "desc" },
        take: 40,
        select: {
          id: true,
          userId: true,
          title: true,
          description: true,
          brand: true,
          color: true,
          subcategory: true,
          location: true,
          foundAt: true,
          category: { select: { name: true } },
          images: { select: { url: true }, take: 1 },
        },
      })
      : Promise.resolve([]),
    userFound.length > 0
      ? prisma.lostItem.findMany({
        where: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
        orderBy: { createdAt: "desc" },
        take: 40,
        select: {
          id: true,
          userId: true,
          title: true,
          description: true,
          brand: true,
          color: true,
          location: true,
          lostAt: true,
          category: { select: { name: true } },
          images: { select: { url: true }, take: 1 },
        },
      })
      : Promise.resolve([]),
  ]);

  const toComparable = (
    item: { id: string; userId: string; title: string; description: string; brand: string | null; color: string | null; location: string; category: { name: string }; images?: Array<{ url: string }> },
    occurredAt: Date,
  ): MatchComparable => ({
    id: item.id,
    userId: item.userId,
    title: item.title,
    category: item.category.name,
    description: item.description,
    brand: item.brand,
    color: item.color,
    location: item.location,
    occurredAt,
    imageUrl: item.images?.[0]?.url ?? null,
  });

  for (const lostRow of userLost) {
    const lost = toComparable(lostRow, lostRow.lostAt);
    for (const foundRow of publicFound) {
      if (foundRow.id === lostRow.id) continue;
      const found = toComparable(foundRow, foundRow.foundAt);
      const score = scorePossibleMatch(lost, found);
      if (score < 48) continue;
      const key = `FOUND:${found.id}`;
      const existing = recommendations.get(key);
      if (!existing || score > existing.score) {
        recommendations.set(key, {
          id: found.id,
          type: "FOUND",
          title: found.title,
          category: found.category,
          location: found.location,
          occurredAt: found.occurredAt.toISOString(),
          imageUrl: found.imageUrl,
          score,
          reason: buildDeterministicMatchReason(lost, found, score),
          matchedAgainst: `Your lost “${lost.title}”`,
          href: `/items/found/${found.id}`,
        });
      }
    }
  }

  for (const foundRow of userFound) {
    const found = toComparable(foundRow, foundRow.foundAt);
    for (const lostRow of publicLost) {
      if (lostRow.id === foundRow.id) continue;
      const lost = toComparable(lostRow, lostRow.lostAt);
      const score = scorePossibleMatch(lost, found);
      if (score < 48) continue;
      const key = `LOST:${lost.id}`;
      const existing = recommendations.get(key);
      if (!existing || score > existing.score) {
        recommendations.set(key, {
          id: lost.id,
          type: "LOST",
          title: lost.title,
          category: lost.category,
          location: lost.location,
          occurredAt: lost.occurredAt.toISOString(),
          imageUrl: lost.imageUrl,
          score,
          reason: buildDeterministicMatchReason(lost, found, score),
          matchedAgainst: `Your found “${found.title}”`,
          href: `/items/lost/${lost.id}`,
        });
      }
    }
  }

  for (const inv of userInventory) {
    for (const foundRow of publicFound) {
      if (foundRow.userId === userId) continue;
      const score = scoreInventoryMatch(inv, {
        title: foundRow.title,
        brand: foundRow.brand,
        color: foundRow.color,
        subcategory: foundRow.subcategory,
        category: foundRow.category.name,
        description: foundRow.description,
      });
      if (score < 55) continue;
      const key = `FOUND:${foundRow.id}`;
      const existing = recommendations.get(key);
      if (!existing || score > existing.score) {
        recommendations.set(key, {
          id: foundRow.id,
          type: "FOUND",
          title: foundRow.title,
          category: foundRow.category.name,
          location: foundRow.location,
          occurredAt: foundRow.foundAt.toISOString(),
          imageUrl: foundRow.images[0]?.url ?? null,
          score,
          reason: `Matches your saved inventory item “${inv.name}” (${score}% score).`,
          matchedAgainst: `Saved item “${inv.name}”`,
          href: `/items/found/${foundRow.id}`,
        });
      }
    }
  }

  return Array.from(recommendations.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
}
