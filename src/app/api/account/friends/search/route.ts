import { handleApiError } from "@/lib/api/handle-error";
import { requireActiveUser } from "@/lib/auth/guards";
import { findExactActiveUserByUsername } from "@/lib/friends/service";
import { buildFriendPairKey, parseExactUsernameCandidates } from "@/lib/friends/validation";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";

export async function GET(request: Request) {
  try {
    const user = await requireActiveUser();
    const limit = checkRateLimit(hashRateLimitKey("friend-search", user.id), 40, 15 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const rawQuery = new URL(request.url).searchParams.get("q")?.trim().slice(0, 30) ?? "";
    const candidates = parseExactUsernameCandidates(rawQuery);
    if (candidates.length === 0) {
      return Response.json(
        { user: null, users: [], exactMatchRequired: true },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const match = await findExactActiveUserByUsername(rawQuery);
    if (!match) {
      return Response.json(
        { user: null, users: [] },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    if (match.id === user.id) {
      return Response.json(
        {
          user: null,
          users: [],
          selfMatch: true,
          message: "You cannot add yourself as a friend.",
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const pairKey = buildFriendPairKey(user.id, match.id);
    const existing = await prisma.friendship.findUnique({
      where: { pairKey },
      select: { id: true, requesterId: true, status: true },
    });

    const relationship =
      existing?.status === "ACCEPTED"
        ? "ACCEPTED"
        : existing?.status === "PENDING"
          ? existing.requesterId === user.id
            ? "PENDING_SENT"
            : "PENDING_RECEIVED"
          : "NONE";

    const card = {
      id: match.id,
      name: match.name,
      username: match.username,
      image: match.image,
      relationship,
      friendshipId: existing?.status === "PENDING" || existing?.status === "ACCEPTED" ? existing.id : null,
    };

    return Response.json(
      { user: card, users: [card] },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
