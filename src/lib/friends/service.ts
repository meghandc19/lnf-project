import { prisma } from "@/lib/prisma";
import { parseExactUsernameCandidates } from "./validation";

export type FriendPublicProfile = {
  id: string;
  name: string;
  username: string | null;
  image: string | null;
};

export type FriendActivityReport = {
  id: string;
  type: "LOST" | "FOUND";
  title: string;
  category: string;
  location: string;
  occurredAt: string;
};

export type FriendCircleEntry = {
  friendshipId: string;
  acceptedAt: string | null;
  user: FriendPublicProfile;
  activity: {
    lostCount: number;
    foundCount: number;
    pendingCount: number;
    reports: FriendActivityReport[];
  };
};

export async function findExactActiveUserByUsername(rawQuery: string) {
  const candidates = parseExactUsernameCandidates(rawQuery);
  if (candidates.length === 0) return null;

  return prisma.user.findFirst({
    where: {
      status: "ACTIVE",
      deletedAt: null,
      role: { not: "SUPER_ADMIN" },
      OR: candidates.map((candidate) => ({
        username: { equals: candidate, mode: "insensitive" as const },
      })),
    },
    select: {
      id: true,
      name: true,
      username: true,
      image: true,
    },
  });
}

export async function getFriendCircleSnapshot(userId: string) {
  const [viewer, relationships] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { receiveFriendInventoryAlerts: true },
    }),
    prisma.friendship.findMany({
      where: {
        OR: [{ requesterId: userId }, { recipientId: userId }],
        status: { in: ["PENDING", "ACCEPTED"] },
      },
      orderBy: { updatedAt: "desc" },
      take: 300,
      include: {
        requester: { select: { id: true, name: true, username: true, image: true, status: true, deletedAt: true } },
        recipient: { select: { id: true, name: true, username: true, image: true, status: true, deletedAt: true } },
      },
    }),
  ]);

  const acceptedRels = relationships.filter((entry) => {
    if (entry.status !== "ACCEPTED") return false;
    const other = entry.requesterId === userId ? entry.recipient : entry.requester;
    return other.status === "ACTIVE" && other.deletedAt === null;
  });

  const friendIds = acceptedRels.map((entry) =>
    entry.requesterId === userId ? entry.recipientId : entry.requesterId,
  );

  const [approvedLost, approvedFound, pendingLostCounts, pendingFoundCounts] = friendIds.length
    ? await Promise.all([
      prisma.lostItem.findMany({
        where: { userId: { in: friendIds }, deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
        orderBy: { createdAt: "desc" },
        take: 150,
        select: { id: true, userId: true, title: true, location: true, lostAt: true, category: { select: { name: true } } },
      }),
      prisma.foundItem.findMany({
        where: { userId: { in: friendIds }, deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
        orderBy: { createdAt: "desc" },
        take: 150,
        select: { id: true, userId: true, title: true, location: true, foundAt: true, category: { select: { name: true } } },
      }),
      prisma.lostItem.groupBy({
        by: ["userId"],
        where: { userId: { in: friendIds }, deletedAt: null, status: "ACTIVE", moderation: { in: ["PENDING", "FLAGGED"] } },
        _count: { _all: true },
      }),
      prisma.foundItem.groupBy({
        by: ["userId"],
        where: { userId: { in: friendIds }, deletedAt: null, status: "ACTIVE", moderation: { in: ["PENDING", "FLAGGED"] } },
        _count: { _all: true },
      }),
    ])
    : [[], [], [], []];

  const lostByFriend = new Map<string, FriendActivityReport[]>();
  for (const row of approvedLost) {
    const arr = lostByFriend.get(row.userId) ?? [];
    arr.push({
      id: row.id,
      type: "LOST",
      title: row.title,
      category: row.category.name,
      location: row.location,
      occurredAt: row.lostAt.toISOString(),
    });
    lostByFriend.set(row.userId, arr);
  }

  const foundByFriend = new Map<string, FriendActivityReport[]>();
  for (const row of approvedFound) {
    const arr = foundByFriend.get(row.userId) ?? [];
    arr.push({
      id: row.id,
      type: "FOUND",
      title: row.title,
      category: row.category.name,
      location: row.location,
      occurredAt: row.foundAt.toISOString(),
    });
    foundByFriend.set(row.userId, arr);
  }

  const pendingByFriend = new Map<string, number>();
  for (const row of pendingLostCounts) {
    pendingByFriend.set(row.userId, (pendingByFriend.get(row.userId) ?? 0) + row._count._all);
  }
  for (const row of pendingFoundCounts) {
    pendingByFriend.set(row.userId, (pendingByFriend.get(row.userId) ?? 0) + row._count._all);
  }

  const friends: FriendCircleEntry[] = acceptedRels.map((entry) => {
    const friend = entry.requesterId === userId ? entry.recipient : entry.requester;
    const lost = lostByFriend.get(friend.id) ?? [];
    const found = foundByFriend.get(friend.id) ?? [];
    const reports = [...lost, ...found]
      .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
      .slice(0, 4);

    return {
      friendshipId: entry.id,
      acceptedAt: entry.acceptedAt ? entry.acceptedAt.toISOString() : null,
      user: {
        id: friend.id,
        name: friend.name,
        username: friend.username,
        image: friend.image,
      },
      activity: {
        lostCount: lost.length,
        foundCount: found.length,
        pendingCount: pendingByFriend.get(friend.id) ?? 0,
        reports,
      },
    };
  });

  const incoming = relationships
    .filter(
      (entry) =>
        entry.status === "PENDING" &&
        entry.recipientId === userId &&
        entry.requester.status === "ACTIVE" &&
        entry.requester.deletedAt === null,
    )
    .map((entry) => ({
      id: entry.id,
      user: {
        id: entry.requester.id,
        name: entry.requester.name,
        username: entry.requester.username,
        image: entry.requester.image,
      },
      createdAt: entry.createdAt.toISOString(),
    }));

  const outgoing = relationships
    .filter(
      (entry) =>
        entry.status === "PENDING" &&
        entry.requesterId === userId &&
        entry.recipient.status === "ACTIVE" &&
        entry.recipient.deletedAt === null,
    )
    .map((entry) => ({
      id: entry.id,
      user: {
        id: entry.recipient.id,
        name: entry.recipient.name,
        username: entry.recipient.username,
        image: entry.recipient.image,
      },
      createdAt: entry.createdAt.toISOString(),
    }));

  return {
    friends,
    incoming,
    outgoing,
    receiveFriendInventoryAlerts: viewer?.receiveFriendInventoryAlerts ?? false,
  };
}
