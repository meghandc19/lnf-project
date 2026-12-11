export const MAX_READ_NOTIFICATIONS = 3;

export type ReadRetentionCandidate = {
  id: string;
  readAt: Date | null;
  createdAt: Date;
};

/**
 * Pure notification retention selector:
 * - Unread notifications (`readAt === null`) are NEVER pruned, regardless of age.
 * - Among read notifications (`readAt !== null`), only the `keepCount` (default 3)
 *   most recently read rows are preserved; older read rows are returned for deletion.
 */
export function selectNotificationIdsToPrune(
  notifications: readonly ReadRetentionCandidate[],
  keepCount: number = MAX_READ_NOTIFICATIONS,
): string[] {
  const safeKeep = Math.max(0, Math.floor(keepCount));
  const readRows = notifications
    .filter((entry): entry is ReadRetentionCandidate & { readAt: Date } => entry.readAt !== null)
    .slice()
    .sort((a, b) => {
      const readDiff = b.readAt.getTime() - a.readAt.getTime();
      if (readDiff !== 0) return readDiff;
      const createdDiff = b.createdAt.getTime() - a.createdAt.getTime();
      if (createdDiff !== 0) return createdDiff;
      return b.id.localeCompare(a.id);
    });

  if (readRows.length <= safeKeep) return [];
  return readRows.slice(safeKeep).map((entry) => entry.id);
}
