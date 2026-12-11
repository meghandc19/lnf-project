import { scorePossibleMatch } from "./matching";
import { evaluateInventoryMatch } from "./inventory-matching";
import { prisma } from "../prisma";

export async function notifyInventoryMatchesForApprovedFoundItem(foundItemId: string) {
  const found = await prisma.foundItem.findFirst({
    where: { id: foundItemId, deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
    select: {
      id: true,
      userId: true,
      title: true,
      description: true,
      brand: true,
      model: true,
      color: true,
      subcategory: true,
      identifyingMarks: true,
      material: true,
      category: { select: { name: true } },
    },
  });
  if (!found) return { matchedOwners: 0, notifiedFriends: 0 };

  // Fetch candidate active inventory entries across REVOK (excluding the finder's own inventory)
  const candidates = await prisma.inventoryItem.findMany({
    where: {
      userId: { not: found.userId },
      user: { status: "ACTIVE", deletedAt: null },
    },
    take: 5000,
    select: {
      id: true,
      userId: true,
      name: true,
      category: true,
      brand: true,
      model: true,
      color: true,
      details: true,
      user: { select: { id: true, name: true, receiveFriendInventoryAlerts: true } },
    },
  });

  const hits = candidates
    .map((entry) => ({
      entry,
      evalResult: evaluateInventoryMatch(
        {
          name: entry.name,
          category: entry.category,
          brand: entry.brand,
          model: entry.model,
          color: entry.color,
          details: entry.details,
        },
        {
          title: found.title,
          category: found.category.name,
          subcategory: found.subcategory,
          brand: found.brand,
          model: found.model,
          color: found.color,
          description: found.description,
          identifyingMarks: found.identifyingMarks,
          material: found.material,
        },
      ),
    }))
    .filter((candidate) => candidate.evalResult.matched);

  if (!hits.length) return { matchedOwners: 0, notifiedFriends: 0 };

  const ownerIds = [...new Set(hits.map((h) => h.entry.userId))];

  // Notify owners directly with safe summary + direct link to the Found report
  await prisma.notification.createMany({
    data: hits.map(({ entry, evalResult }) => {
      const descriptorParts = [found.color, found.brand].filter(Boolean).join(" ");
      const itemLabel =
        descriptorParts && !found.title.toLowerCase().includes(descriptorParts.toLowerCase())
          ? `${descriptorParts} ${found.title}`
          : found.title;
      return {
        userId: entry.userId,
        type: "INVENTORY_POSSIBLE_MATCH" as const,
        title: "Possible inventory match!",
        message: `Possible match! A found item (“${itemLabel}”) may match “${entry.name}” in your inventory. (${evalResult.summaryReason}.)`,
        foundItemId: found.id,
        inventoryItemId: entry.id,
        dedupeKey: `inv-match:${found.id}:${entry.id}`,
      };
    }),
    skipDuplicates: true,
  });

  // Notify accepted friends ONLY when the inventory owner has enabled friend inventory alerts
  // (minimal summary ONLY — never expose serial numbers or full inventory)
  const optedInOwnerIds = [
    ...new Set(
      hits
        .filter((h) => h.entry.user.receiveFriendInventoryAlerts)
        .map((h) => h.entry.userId),
    ),
  ];

  const friendNotifications: Array<{
    userId: string;
    type: "INVENTORY_POSSIBLE_MATCH";
    title: string;
    message: string;
    foundItemId: string;
    dedupeKey: string;
  }> = [];

  if (optedInOwnerIds.length > 0) {
    const friendships = await prisma.friendship.findMany({
      where: {
        status: "ACCEPTED",
        OR: [{ requesterId: { in: optedInOwnerIds } }, { recipientId: { in: optedInOwnerIds } }],
      },
      select: {
        requesterId: true,
        recipientId: true,
        requester: { select: { id: true, status: true, deletedAt: true } },
        recipient: { select: { id: true, status: true, deletedAt: true } },
      },
    });

    const ownerMap = new Map(hits.map((h) => [h.entry.userId, h.entry.user]));
    const seenPairs = new Set<string>();

    for (const rel of friendships) {
      for (const ownerId of optedInOwnerIds) {
        if (rel.requesterId !== ownerId && rel.recipientId !== ownerId) continue;
        const friend = rel.requesterId === ownerId ? rel.recipient : rel.requester;
        if (friend.id === found.userId || friend.status !== "ACTIVE" || friend.deletedAt !== null) {
          continue;
        }
        const pairKey = `${ownerId}:${friend.id}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);

        const owner = ownerMap.get(ownerId);
        friendNotifications.push({
          userId: friend.id,
          type: "INVENTORY_POSSIBLE_MATCH",
          title: "Possible match for friend’s item",
          message: `Possible match for your friend ${owner?.name ?? "on REVOK"}! A found report (“${found.title}”) may match an item they own. Let them know so they can verify it.`,
          foundItemId: found.id,
          dedupeKey: `inv-friend-match:${found.id}:${ownerId}:${friend.id}`,
        });
      }
    }

    if (friendNotifications.length) {
      await prisma.notification.createMany({
        data: friendNotifications,
        skipDuplicates: true,
      });
    }
  }

  // Notify finder safely without exposing owner identity or private inventory details
  await prisma.notification.createMany({
    data: [
      {
        userId: found.userId,
        type: "MATCH",
        title: "Potential match found",
        message: `Someone in REVOK may be looking for an item similar to “${found.title}”. Keep it safe for verification if they submit a claim.`,
        foundItemId: found.id,
        dedupeKey: `finder-match-hint:${found.id}`,
      },
    ],
    skipDuplicates: true,
  });

  return { matchedOwners: ownerIds.length, notifiedFriends: friendNotifications.length };
}

/**
 * Compares a newly added or edited inventory item against both:
 * 1. Existing approved Found reports (excluding user's own), notifying owner on credible match.
 * 2. The owner's existing active Lost reports, linking the saved inventory details and alerting on direct match.
 */
export async function notifyOwnerMatchesForInventoryItem(inventoryItemId: string) {
  const item = await prisma.inventoryItem.findUnique({
    where: { id: inventoryItemId },
    select: {
      id: true,
      userId: true,
      name: true,
      category: true,
      brand: true,
      model: true,
      color: true,
      details: true,
    },
  });
  if (!item) return { foundMatches: 0, lostMatches: 0 };

  const [approvedFound, userLostReports] = await Promise.all([
    prisma.foundItem.findMany({
      where: {
        userId: { not: item.userId },
        deletedAt: null,
        status: "ACTIVE",
        moderation: "APPROVED",
      },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true,
        title: true,
        description: true,
        brand: true,
        model: true,
        color: true,
        subcategory: true,
        identifyingMarks: true,
        material: true,
        category: { select: { name: true } },
      },
    }),
    prisma.lostItem.findMany({
      where: {
        userId: item.userId,
        deletedAt: null,
        status: "ACTIVE",
        moderation: { not: "BLOCKED" },
      },
      orderBy: { createdAt: "desc" },
      take: 40,
      select: {
        id: true,
        title: true,
        description: true,
        brand: true,
        model: true,
        color: true,
        subcategory: true,
        identifyingMarks: true,
        material: true,
        category: { select: { name: true } },
      },
    }),
  ]);

  const matchedFound = approvedFound
    .map((found) => ({
      found,
      evalResult: evaluateInventoryMatch(item, {
        title: found.title,
        category: found.category.name,
        subcategory: found.subcategory,
        brand: found.brand,
        model: found.model,
        color: found.color,
        description: found.description,
        identifyingMarks: found.identifyingMarks,
        material: found.material,
      }),
    }))
    .filter((candidate) => candidate.evalResult.matched)
    .slice(0, 5);

  const matchedLost = userLostReports
    .map((lost) => ({
      lost,
      evalResult: evaluateInventoryMatch(item, {
        title: lost.title,
        category: lost.category.name,
        subcategory: lost.subcategory,
        brand: lost.brand,
        model: lost.model,
        color: lost.color,
        description: lost.description,
        identifyingMarks: lost.identifyingMarks,
        material: lost.material,
      }),
    }))
    .filter((candidate) => candidate.evalResult.matched)
    .slice(0, 5);

  const notificationsToCreate = [
    ...matchedFound.map(({ found, evalResult }) => ({
      userId: item.userId,
      type: "INVENTORY_POSSIBLE_MATCH" as const,
      title: "Possible inventory match!",
      message: `Possible match! An approved found report (“${found.title}”) may match “${item.name}” in your inventory. (${evalResult.summaryReason}.)`,
      foundItemId: found.id,
      inventoryItemId: item.id,
      dedupeKey: `inv-match:${found.id}:${item.id}`,
    })),
    ...matchedLost.map(({ lost, evalResult }) => ({
      userId: item.userId,
      type: "INVENTORY_POSSIBLE_MATCH" as const,
      title: "Inventory linked to lost report",
      message: `Saved item “${item.name}” matches your active lost report (“${lost.title}”). REVOK will alert you if a matching found report is approved. (${evalResult.summaryReason}.)`,
      lostItemId: lost.id,
      inventoryItemId: item.id,
      dedupeKey: `inv-lost-link:${lost.id}:${item.id}`,
    })),
  ];

  if (notificationsToCreate.length > 0) {
    await prisma.notification.createMany({
      data: notificationsToCreate,
      skipDuplicates: true,
    });
  }

  return { foundMatches: matchedFound.length, lostMatches: matchedLost.length };
}

/**
 * When a user submits a Lost report, compare it against their private inventory items
 * AND against currently approved Found reports (enriched with matching inventory attributes).
 */
export async function notifyMatchesForSubmittedLostItem(lostItemId: string) {
  const lost = await prisma.lostItem.findFirst({
    where: { id: lostItemId, deletedAt: null, status: "ACTIVE" },
    select: {
      id: true,
      userId: true,
      title: true,
      description: true,
      brand: true,
      model: true,
      color: true,
      subcategory: true,
      identifyingMarks: true,
      material: true,
      location: true,
      lostAt: true,
      category: { select: { name: true } },
    },
  });
  if (!lost) return { matchedInventoryCount: 0, matchedFoundCount: 0 };

  const [ownerInventory, approvedFound] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: { userId: lost.userId },
      select: {
        id: true,
        userId: true,
        name: true,
        category: true,
        brand: true,
        model: true,
        color: true,
        details: true,
      },
    }),
    prisma.foundItem.findMany({
      where: {
        userId: { not: lost.userId },
        deletedAt: null,
        status: "ACTIVE",
        moderation: "APPROVED",
      },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true,
        title: true,
        description: true,
        brand: true,
        model: true,
        color: true,
        subcategory: true,
        identifyingMarks: true,
        material: true,
        location: true,
        foundAt: true,
        category: { select: { name: true } },
      },
    }),
  ]);

  const matchedInventory = ownerInventory
    .map((inv) => ({
      inv,
      evalResult: evaluateInventoryMatch(inv, {
        title: lost.title,
        category: lost.category.name,
        subcategory: lost.subcategory,
        brand: lost.brand,
        model: lost.model,
        color: lost.color,
        description: lost.description,
        identifyingMarks: lost.identifyingMarks,
        material: lost.material,
      }),
    }))
    .filter((entry) => entry.evalResult.matched);

  const notificationsToCreate: Array<{
    userId: string;
    type: "INVENTORY_POSSIBLE_MATCH";
    title: string;
    message: string;
    lostItemId?: string;
    foundItemId?: string;
    inventoryItemId?: string;
    dedupeKey: string;
  }> = [];

  for (const { inv, evalResult } of matchedInventory) {
    notificationsToCreate.push({
      userId: lost.userId,
      type: "INVENTORY_POSSIBLE_MATCH",
      title: "Matched with your inventory",
      message: `Your lost report (“${lost.title}”) matches “${inv.name}” in your Personal Inventory. (${evalResult.summaryReason}.)`,
      lostItemId: lost.id,
      inventoryItemId: inv.id,
      dedupeKey: `inv-lost-link:${lost.id}:${inv.id}`,
    });

    for (const found of approvedFound) {
      const foundEval = evaluateInventoryMatch(inv, {
        title: found.title,
        category: found.category.name,
        subcategory: found.subcategory,
        brand: found.brand,
        model: found.model,
        color: found.color,
        description: found.description,
        identifyingMarks: found.identifyingMarks,
        material: found.material,
      });
      if (foundEval.matched) {
        notificationsToCreate.push({
          userId: lost.userId,
          type: "INVENTORY_POSSIBLE_MATCH",
          title: "Possible inventory match!",
          message: `Possible match! An already approved found report (“${found.title}”) may match “${inv.name}” from your inventory. (${foundEval.summaryReason}.)`,
          foundItemId: found.id,
          inventoryItemId: inv.id,
          dedupeKey: `inv-match:${found.id}:${inv.id}`,
        });
      }
    }
  }

  let matchedFoundCount = 0;
  for (const found of approvedFound) {
    const lostFoundScore = scorePossibleMatch(
      {
        title: lost.title,
        category: lost.category.name,
        description: lost.description,
        brand: lost.brand,
        color: lost.color,
        location: lost.location,
        occurredAt: lost.lostAt,
      },
      {
        title: found.title,
        category: found.category.name,
        description: found.description,
        brand: found.brand,
        color: found.color,
        location: found.location,
        occurredAt: found.foundAt,
      },
    );
    if (lostFoundScore >= 48) {
      matchedFoundCount += 1;
      await prisma.match.upsert({
        where: {
          lostItemId_foundItemId: {
            lostItemId: lost.id,
            foundItemId: found.id,
          },
        },
        create: {
          lostItemId: lost.id,
          foundItemId: found.id,
          score: lostFoundScore,
          reason: `Potential match (${Math.round(lostFoundScore)}% similarity).`,
          status: "PENDING",
        },
        update: {
          score: lostFoundScore,
        },
      }).catch(() => undefined);
    }
  }

  if (notificationsToCreate.length > 0) {
    await prisma.notification.createMany({
      data: notificationsToCreate,
      skipDuplicates: true,
    });
  }

  return {
    matchedInventoryCount: matchedInventory.length,
    matchedFoundCount,
  };
}

/**
 * When a Found report is submitted, pre-compare it against active Lost reports (storing pending
 * Match candidates that remain hidden until Admin approves) and count matching private inventory
 * entries (notifications only dispatch after Admin approval).
 */
export async function compareSubmittedFoundReportWithLostAndInventory(foundItemId: string) {
  const found = await prisma.foundItem.findFirst({
    where: { id: foundItemId, deletedAt: null, status: "ACTIVE" },
    select: {
      id: true,
      userId: true,
      title: true,
      description: true,
      brand: true,
      model: true,
      color: true,
      subcategory: true,
      identifyingMarks: true,
      material: true,
      location: true,
      foundAt: true,
      moderation: true,
      category: { select: { name: true } },
    },
  });
  if (!found) return { candidateLostMatches: 0, candidateInventoryMatches: 0 };

  const [activeLost, candidateInventory] = await Promise.all([
    prisma.lostItem.findMany({
      where: {
        userId: { not: found.userId },
        deletedAt: null,
        status: "ACTIVE",
        moderation: { in: ["APPROVED", "PENDING"] },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        title: true,
        description: true,
        brand: true,
        color: true,
        location: true,
        lostAt: true,
        category: { select: { name: true } },
      },
    }),
    prisma.inventoryItem.findMany({
      where: {
        userId: { not: found.userId },
        user: { status: "ACTIVE", deletedAt: null },
      },
      take: 2000,
      select: {
        id: true,
        name: true,
        category: true,
        brand: true,
        model: true,
        color: true,
        details: true,
      },
    }),
  ]);

  let candidateLostMatches = 0;
  for (const lost of activeLost) {
    const score = scorePossibleMatch(
      {
        title: lost.title,
        category: lost.category.name,
        description: lost.description,
        brand: lost.brand,
        color: lost.color,
        location: lost.location,
        occurredAt: lost.lostAt,
      },
      {
        title: found.title,
        category: found.category.name,
        description: found.description,
        brand: found.brand,
        color: found.color,
        location: found.location,
        occurredAt: found.foundAt,
      },
    );
    if (score >= 48) {
      candidateLostMatches += 1;
      await prisma.match.upsert({
        where: {
          lostItemId_foundItemId: {
            lostItemId: lost.id,
            foundItemId: found.id,
          },
        },
        create: {
          lostItemId: lost.id,
          foundItemId: found.id,
          score,
          reason: `Potential match (${Math.round(score)}% similarity).`,
          status: "PENDING",
        },
        update: {
          score,
        },
      }).catch(() => undefined);
    }
  }

  let candidateInventoryMatches = 0;
  for (const inv of candidateInventory) {
    const res = evaluateInventoryMatch(inv, {
      title: found.title,
      category: found.category.name,
      subcategory: found.subcategory,
      brand: found.brand,
      model: found.model,
      color: found.color,
      description: found.description,
      identifyingMarks: found.identifyingMarks,
      material: found.material,
    });
    if (res.matched) candidateInventoryMatches += 1;
  }

  if (found.moderation === "APPROVED") {
    await notifyInventoryMatchesForApprovedFoundItem(found.id).catch(() => undefined);
  }

  return { candidateLostMatches, candidateInventoryMatches };
}
