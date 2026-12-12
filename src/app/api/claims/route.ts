import { handleApiError } from "@/lib/api/handle-error";
import { requirePhoneVerified } from "@/lib/auth/guards";
import { createReturnRequestSchema, resolveReturnTarget } from "@/lib/claims/return-workflow";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This return request is not allowed." }, { status: 403 });
    }
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("claim-request", user.id), 5, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const body = createReturnRequestSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) {
      return Response.json(
        { message: "Write at least 10 characters explaining why you believe this item belongs to you." },
        { status: 400 },
      );
    }

    const { type, id } = resolveReturnTarget(body.data);
    const { message } = body.data;
    const itemFilter = type === "FOUND" ? { foundItemId: id } : { lostItemId: id };

    let result;
    try {
      result = await prisma.$transaction(
        async (tx) => {
          const item =
            type === "FOUND"
              ? await tx.foundItem.findFirst({
                  where: { id, deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
                  select: { id: true, title: true, userId: true, custodianId: true },
                })
              : await tx.lostItem.findFirst({
                  where: { id, deletedAt: null, status: "ACTIVE", moderation: "APPROVED" },
                  select: { id: true, title: true, userId: true },
                });

          if (!item) return { kind: "missing" as const };
          if (item.userId === user.id) return { kind: "owner" as const };
          if ("custodianId" in item && item.custodianId === user.id) {
            return { kind: "custodian" as const };
          }
          if (type === "FOUND") {
            const pendingCustodianHandover = await tx.handoverRequest.findFirst({
              where: { foundItemId: id, stewardId: user.id, status: { in: ["PENDING", "ACCEPTED"] } },
              select: { id: true },
            });
            if (pendingCustodianHandover) return { kind: "custodian" as const };
          }

          const existing = await tx.claim.findFirst({
            where: { userId: user.id, ...itemFilter, status: { in: ["PENDING", "APPROVED"] } },
            select: { id: true, status: true },
          });
          if (existing) {
            return { kind: "duplicate" as const, id: existing.id, status: existing.status };
          }

          const conversation = await tx.chatConversation.create({
            data: { participants: { create: [{ userId: user.id }, { userId: item.userId }] } },
          });
          const claim = await tx.claim.create({
            data: {
              userId: user.id,
              ...itemFilter,
              message,
              conversationId: conversation.id,
            },
            select: { id: true, status: true, createdAt: true },
          });
          await tx.message.create({
            data: { conversationId: conversation.id, senderId: user.id, content: message },
          });
          await tx.notification.createMany({
            data: [
              {
                userId: item.userId,
                type: "CLAIM",
                title: "New return request",
                message: `Someone sent a return request for “${item.title}”. Open the conversation to review it.`,
                claimId: claim.id,
                dedupeKey: `claim-created:${claim.id}`,
              },
            ],
            skipDuplicates: true,
          });
          await tx.auditLog.create({
            data: {
              actorId: user.id,
              action: "CLAIM_REQUESTED",
              entityType: "CLAIM",
              entityId: claim.id,
              details: { itemType: type, itemId: item.id },
            },
          });

          return { kind: "created" as const, claim };
        },
        { isolationLevel: "Serializable" },
      );
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2034") {
        const existing = await prisma.claim.findFirst({
          where: { userId: user.id, ...itemFilter, status: { in: ["PENDING", "APPROVED"] } },
          select: { id: true, status: true },
        });
        if (existing) {
          return Response.json(
            {
              message: `You already sent a return request for this item (${existing.status.toLowerCase()}).`,
              claimId: existing.id,
            },
            { status: 409 },
          );
        }
        return Response.json(
          { message: "Another request is being processed. Please try sending your request again." },
          { status: 409 },
        );
      }
      throw error;
    }

    if (result.kind === "missing") {
      return Response.json({ message: "This item is no longer available for return requests." }, { status: 404 });
    }
    if (result.kind === "owner") {
      return Response.json({ message: "You cannot submit a return request on your own report." }, { status: 403 });
    }
    if (result.kind === "custodian") {
      return Response.json(
        { message: "Safe-Keepers cannot submit a return request on an item assigned to their custody." },
        { status: 403 },
      );
    }
    if (result.kind === "duplicate") {
      return Response.json(
        {
          message: `You already sent a return request for this item (${result.status.toLowerCase()}).`,
          claimId: result.id,
        },
        { status: 409 },
      );
    }

    return Response.json({ ok: true, claim: result.claim }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
