import { prisma } from "@/lib/prisma";
import { evaluateInventoryMatch } from "./inventory-matching";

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
      user: { select: { id: true, name: true } },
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
      const itemLabel = descriptorParts && !found.title.toLowerCase().includes(descriptorParts.toLowerCase())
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

  // Notify accepted friends who opted into receiveFriendInventoryAlerts (minimal summary ONLY — never expose serial numbers or full inventory)
  const friendships = await prisma.friendship.findMany({
    where: {
      status: "ACCEPTED",
      OR: [{ requesterId: { in: ownerIds } }, { recipientId: { in: ownerIds } }],
    },
    select: {
      requesterId: true,
      recipientId: true,
      requester: { select: { id: true, status: true, deletedAt: true, receiveFriendInventoryAlerts: true } },
      recipient: { select: { id: true, status: true, deletedAt: true, receiveFriendInventoryAlerts: true } },
    },
  });

  const ownerMap = new Map(hits.map((h) => [h.entry.userId, h.entry.user]));
  const friendNotifications: Array<{
    userId: string;
    type: "INVENTORY_POSSIBLE_MATCH";
    title: string;
    message: string;
    foundItemId: string;
    dedupeKey: string;
  }> = [];

  for (const rel of friendships) {
    for (const ownerId of ownerIds) {
      if (rel.requesterId !== ownerId && rel.recipientId !== ownerId) continue;
      const friend = rel.requesterId === ownerId ? rel.recipient : rel.requester;
      if (
        friend.id === found.userId ||
        friend.status !== "ACTIVE" ||
        friend.deletedAt !== null ||
        !friend.receiveFriendInventoryAlerts
      ) {
        continue;
      }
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
  if (!item) return 0;

  const approvedFound = await prisma.foundItem.findMany({
    where: {
      userId: { not: item.userId },
      deletedAt: null,
      status: "ACTIVE",
      moderation: "APPROVED",
    },
    orderBy: { createdAt: "desc" },
    take: 150,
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
  });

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

  if (!matchedFound.length) return 0;

  await prisma.notification.createMany({
    data: matchedFound.map(({ found, evalResult }) => ({
      userId: item.userId,
      type: "INVENTORY_POSSIBLE_MATCH" as const,
      title: "Possible inventory match!",
      message: `Possible match! An approved found report (“${found.title}”) may match “${item.name}” in your inventory. (${evalResult.summaryReason}.)`,
      foundItemId: found.id,
      inventoryItemId: item.id,
      dedupeKey: `inv-match:${found.id}:${item.id}`,
    })),
    skipDuplicates: true,
  });

  return matchedFound.length;
}
