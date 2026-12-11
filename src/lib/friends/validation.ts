import { z } from "zod";
import { usernameSchema } from "../validation/common.ts";

/**
 * Normalizes an exact username search query into candidate exact usernames (4-8 chars).
 * Partial usernames (e.g. "m", "ad", "adar") always return an empty array so partial search
 * and username enumeration are never allowed.
 */
export function parseExactUsernameCandidates(rawQuery: string | null | undefined): string[] {
  const trimmed = (rawQuery ?? "").trim();
  if (!trimmed || trimmed.length > 9) return [];

  const candidates: string[] = [];
  if (usernameSchema.safeParse(trimmed).success) {
    candidates.push(trimmed.toLowerCase());
  }

  if (trimmed.startsWith("@")) {
    const stripped = trimmed.slice(1);
    if (usernameSchema.safeParse(stripped).success) {
      const lower = stripped.toLowerCase();
      if (!candidates.includes(lower)) candidates.push(lower);
    }
  }

  return candidates;
}

export const friendRequestBodySchema = z.object({
  username: z.string().trim().min(4).max(9),
}).strict();

export const friendPreferenceSchema = z.object({
  receiveFriendInventoryAlerts: z.boolean(),
}).strict();

export function buildFriendPairKey(userIdA: string, userIdB: string): string {
  return [userIdA, userIdB].sort().join(":");
}

export function buildFriendReportNotificationCopy(params: {
  reportId: string;
  reportType: "LOST" | "FOUND";
  itemTitle: string;
  actorName: string;
}): {
  type: "FRIEND_LOST_REPORT" | "FRIEND_FOUND_REPORT";
  title: string;
  message: string;
} {
  const cleanName = params.actorName.trim() || "Your friend";
  const cleanTitle = params.itemTitle.trim();
  if (params.reportType === "LOST") {
    return {
      type: "FRIEND_LOST_REPORT",
      title: "Friend lost an item",
      message: `${cleanName} reported a lost ${cleanTitle}.`,
    };
  }
  return {
    type: "FRIEND_FOUND_REPORT",
    title: "Friend found an item",
    message: `${cleanName} reported finding a ${cleanTitle}.`,
  };
}
