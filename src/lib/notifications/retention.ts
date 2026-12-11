import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { MAX_READ_NOTIFICATIONS, selectNotificationIdsToPrune } from "./retention-policy";

export { MAX_READ_NOTIFICATIONS, selectNotificationIdsToPrune } from "./retention-policy";
export type { ReadRetentionCandidate } from "./retention-policy";

type NotificationRetentionDb = Pick<PrismaClient, "notification"> | Prisma.TransactionClient;

/**
 * Server-side retention cleanup for a user's notifications:
 * keeps every unread notification (`readAt === null`) and at most the 3 most
 * recently read notifications (`readAt !== null`), deleting older read rows.
 */
export async function pruneOldReadNotifications(
  userId: string,
  db: NotificationRetentionDb = prisma,
  keepCount: number = MAX_READ_NOTIFICATIONS,
): Promise<number> {
  const readRows = await db.notification.findMany({
    where: { userId, readAt: { not: null } },
    orderBy: [{ readAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { id: true, readAt: true, createdAt: true },
  });

  const idsToDelete = selectNotificationIdsToPrune(readRows, keepCount);
  if (!idsToDelete.length) return 0;

  const result = await db.notification.deleteMany({
    where: {
      id: { in: idsToDelete },
      userId,
      readAt: { not: null },
    },
  });
  return result.count;
}
