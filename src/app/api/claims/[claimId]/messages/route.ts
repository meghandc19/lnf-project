import { after } from "next/server";
import { z } from "zod";
import { analyzeCommunicationMessage } from "@/lib/ai/analysis";
import { handleApiError } from "@/lib/api/handle-error";
import { requireActiveUser, requirePhoneVerified } from "@/lib/auth/guards";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const runtime = "nodejs";
const messageSchema = z.object({ content: z.string().trim().min(1).max(2000) }).strict();

async function authorizedClaim(claimId: string, userId: string, admin = false) {
  return prisma.claim.findFirst({
    where: {
      id: claimId,
      conversationId: { not: null },
      ...(admin
        ? {}
        : {
            OR: [
              { userId },
              { foundItem: { OR: [{ userId }, { custodianId: userId }] } },
              { lostItem: { userId } },
            ],
          }),
    },
    select: {
      id: true,
      status: true,
      message: true,
      userId: true,
      approvedAt: true,
      collectionLocation: true,
      collectionInstructions: true,
      collectionSharedAt: true,
      handedOverAt: true,
      receivedAt: true,
      recoveredAt: true,
      foundItem: {
        select: {
          id: true,
          title: true,
          location: true,
          status: true,
          custodyStatus: true,
          userId: true,
          custodianId: true,
          custodian: { select: { name: true, username: true } },
          images: { take: 1, select: { url: true } },
        },
      },
      lostItem: {
        select: {
          id: true,
          title: true,
          location: true,
          status: true,
          userId: true,
          images: { take: 1, select: { url: true } },
        },
      },
      conversation: {
        select: {
          id: true,
          participants: { where: { userId, deletedAt: null }, select: { id: true } },
        },
      },
    },
  });
}

export async function GET(_request: Request, { params }: { params: Promise<{ claimId: string }> }) {
  try {
    const user = await requireActiveUser();
    const { claimId } = await params;
    const isAdmin = user.role === "ADMIN" || user.role === "SUPER_ADMIN";
    const claim = await authorizedClaim(claimId, user.id, isAdmin);
    const targetItem = claim?.foundItem ?? claim?.lostItem;
    if (!claim?.conversation || !targetItem) {
      return Response.json({ message: "Conversation not found." }, { status: 404 });
    }
    if (!isAdmin && claim.conversation.participants.length === 0 && claim.foundItem?.custodianId !== user.id) {
      return Response.json({ message: "Conversation not found." }, { status: 404 });
    }

    const otherId = claim.userId === user.id ? targetItem.userId : claim.userId;
    const [messages, other] = await Promise.all([
      prisma.message.findMany({
        where: { conversationId: claim.conversation.id, deletedAt: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 500,
        select: {
          id: true,
          content: true,
          type: true,
          senderId: true,
          createdAt: true,
          sender: { select: { name: true, username: true } },
        },
      }),
      prisma.user.findUnique({
        where: { id: otherId },
        select: { name: true, username: true, image: true },
      }),
    ]);

    if (!isAdmin && claim.conversation.participants.length) {
      await prisma.conversationParticipant.updateMany({
        where: { conversationId: claim.conversation.id, userId: user.id, deletedAt: null },
        data: { lastReadAt: new Date() },
      });
    }

    const itemType = claim.foundItem ? "FOUND" : "LOST";
    const viewerRole = isAdmin
      ? "ADMIN"
      : claim.userId === user.id
        ? "CLAIMANT"
        : claim.foundItem?.custodianId === user.id
          ? "CUSTODIAN"
          : "FINDER";

    return Response.json(
      {
        claim: {
          id: claim.id,
          status: claim.status,
          explanation: claim.message,
          approvedAt: claim.approvedAt,
          collectionLocation: claim.collectionLocation,
          collectionInstructions: claim.collectionInstructions,
          collectionSharedAt: claim.collectionSharedAt,
          handedOverAt: claim.handedOverAt,
          receivedAt: claim.receivedAt,
          recoveredAt: claim.recoveredAt,
          viewerRole,
          itemType,
          item: {
            id: targetItem.id,
            title: targetItem.title,
            location: targetItem.location,
            status: targetItem.status,
            custodyStatus: claim.foundItem?.custodyStatus ?? null,
            custodian: claim.foundItem?.custodian ?? null,
            images: targetItem.images,
          },
          other,
        },
        messages,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ claimId: string }> }) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This request is not allowed." }, { status: 403 });
    }
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("claim-message", user.id), 60, 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const body = messageSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) {
      return Response.json({ message: "Messages must be between 1 and 2000 characters." }, { status: 400 });
    }

    const { claimId } = await params;
    const claim = await authorizedClaim(claimId, user.id);
    const targetItem = claim?.foundItem ?? claim?.lostItem;
    if (!claim?.conversation || !targetItem) {
      return Response.json({ message: "Conversation not found." }, { status: 404 });
    }
    if (claim.conversation.participants.length === 0 && claim.foundItem?.custodianId !== user.id) {
      return Response.json({ message: "Conversation not found." }, { status: 404 });
    }
    if (["CANCELLED", "REJECTED", "RECOVERED"].includes(claim.status)) {
      return Response.json(
        { message: "This conversation is closed, but its history remains available." },
        { status: 409 },
      );
    }

    const message = await prisma.message.create({
      data: { conversationId: claim.conversation.id, senderId: user.id, content: body.data.content },
      select: { id: true, content: true, type: true, senderId: true, createdAt: true },
    });

    const recipientId = user.id === claim.userId ? targetItem.userId : claim.userId;
    const recipientIsVisible = await prisma.conversationParticipant.findFirst({
      where: { conversationId: claim.conversation.id, userId: recipientId, deletedAt: null },
      select: { id: true },
    });
    if (recipientIsVisible) {
      await prisma.notification.createMany({
        data: [
          {
            userId: recipientId,
            type: "MESSAGE",
            title: "New return message",
            message: `New message in return chat for “${targetItem.title}”.`,
            claimId: claim.id,
            dedupeKey: `claim-msg:${message.id}`,
          },
        ],
        skipDuplicates: true,
      });
    }

    const itemTitle = targetItem.title;
    after(async () => {
      try {
        await analyzeCommunicationMessage({
          targetType: "CLAIM_MESSAGE",
          messageId: message.id,
          userId: user.id,
          body: body.data.content,
          contextTitle: itemTitle,
        });
      } catch {
        // Non-blocking AI observation.
      }
    });

    return Response.json({ message }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
