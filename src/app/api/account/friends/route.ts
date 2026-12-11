import { handleApiError } from "@/lib/api/handle-error";
import { requireActiveUser, requirePhoneVerified } from "@/lib/auth/guards";
import { findExactActiveUserByUsername, getFriendCircleSnapshot } from "@/lib/friends/service";
import {
  buildFriendPairKey,
  friendPreferenceSchema,
  friendRequestBodySchema,
  parseExactUsernameCandidates,
} from "@/lib/friends/validation";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export async function GET() {
  try {
    const user = await requireActiveUser();
    const snapshot = await getFriendCircleSnapshot(user.id);
    return Response.json(snapshot, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This friend request is not allowed." }, { status: 403 });
    }
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("friend-request", user.id), 20, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const parsed = friendRequestBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success || parseExactUsernameCandidates(parsed.data.username).length === 0) {
      return Response.json({ message: "Enter a valid exact username." }, { status: 400 });
    }

    const target = await findExactActiveUserByUsername(parsed.data.username);
    if (!target) {
      return Response.json({ message: "No user found with this username." }, { status: 404 });
    }
    if (target.id === user.id) {
      return Response.json({ message: "You cannot add yourself as a friend." }, { status: 400 });
    }

    const pairKey = buildFriendPairKey(user.id, target.id);
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.friendship.findUnique({ where: { pairKey } });
      if (existing?.status === "ACCEPTED") return { kind: "accepted" as const };
      if (existing?.status === "PENDING") {
        return { kind: existing.requesterId === user.id ? ("sent" as const) : ("incoming" as const) };
      }

      const relationship = existing
        ? await tx.friendship.update({
          where: { id: existing.id },
          data: { requesterId: user.id, recipientId: target.id, status: "PENDING", acceptedAt: null },
        })
        : await tx.friendship.create({
          data: { pairKey, requesterId: user.id, recipientId: target.id },
        });

      await tx.notification.create({
        data: {
          userId: target.id,
          type: "FRIEND_REQUEST",
          title: "New friend request",
          message: `${user.name}${user.username ? ` (@${user.username})` : ""} sent you a friend request.`,
          friendshipId: relationship.id,
          dedupeKey: `friend-request:${relationship.id}:${relationship.updatedAt.getTime()}`,
        },
      });
      return { kind: "created" as const, id: relationship.id };
    }, { isolationLevel: "Serializable" });

    if (result.kind === "accepted") {
      return Response.json({ message: "You are already friends with this user." }, { status: 409 });
    }
    if (result.kind === "sent") {
      return Response.json({ message: "Friend request already sent." }, { status: 409 });
    }
    if (result.kind === "incoming") {
      return Response.json(
        { message: "This user already sent you a friend request. Check Received Requests to accept." },
        { status: 409 },
      );
    }

    return Response.json({ ok: true, id: result.id, message: "Friend request sent." }, { status: 201 });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return Response.json({ message: "A friend request already exists. Refresh your Friends section." }, { status: 409 });
    }
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This preference update is not allowed." }, { status: 403 });
    }
    const user = await requireActiveUser();
    const limit = checkRateLimit(hashRateLimitKey("friend-pref", user.id), 30, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const parsed = friendPreferenceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ message: "Invalid notification preference." }, { status: 400 });
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { receiveFriendInventoryAlerts: parsed.data.receiveFriendInventoryAlerts },
      select: { receiveFriendInventoryAlerts: true },
    });

    return Response.json({ ok: true, receiveFriendInventoryAlerts: updated.receiveFriendInventoryAlerts });
  } catch (error) {
    return handleApiError(error);
  }
}
