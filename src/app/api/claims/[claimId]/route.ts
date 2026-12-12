import { randomBytes } from "node:crypto";
import { handleApiError } from "@/lib/api/handle-error";
import { requirePhoneVerified } from "@/lib/auth/guards";
import { encryptRecoveryCode, hashRecoveryCode } from "@/lib/claims/recovery-code";
import { returnActionSchema } from "@/lib/claims/return-workflow";
import { prisma } from "@/lib/prisma";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const runtime = "nodejs";

export async function PATCH(request: Request, { params }: { params: Promise<{ claimId: string }> }) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This request is not allowed." }, { status: 403 });
    }
    const user = await requirePhoneVerified();
    const parsed = returnActionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ message: "Choose a valid return request action." }, { status: 400 });
    }

    const { claimId } = await params;
    const claim = await prisma.claim.findUnique({
      where: { id: claimId },
      include: {
        foundItem: { select: { id: true, title: true, userId: true, custodianId: true, status: true } },
        lostItem: { select: { id: true, title: true, userId: true, status: true } },
      },
    });

    const item = claim?.foundItem ?? claim?.lostItem;
    const itemType = claim?.foundItem ? ("FOUND" as const) : claim?.lostItem ? ("LOST" as const) : null;
    if (!claim || !item || !itemType) {
      return Response.json({ message: "Return request not found." }, { status: 404 });
    }

    const holder = item.userId === user.id;
    const custodian = Boolean(claim.foundItem && claim.foundItem.custodianId === user.id);
    const requester = claim.userId === user.id;

    const visibleParticipant = claim.conversationId
      ? await prisma.conversationParticipant.findFirst({
          where: { conversationId: claim.conversationId, userId: user.id, deletedAt: null },
          select: { id: true },
        })
      : null;

    if (!visibleParticipant && !custodian) {
      return Response.json({ message: "Conversation not found." }, { status: 404 });
    }

    const payload = parsed.data;

    if (payload.action === "withdraw") {
      if (!requester) {
        return Response.json({ message: "Only the requester can withdraw this request." }, { status: 403 });
      }
      if (claim.handedOverAt || claim.receivedAt) {
        return Response.json(
          { message: "This return already has physical confirmation recorded and cannot be withdrawn." },
          { status: 409 },
        );
      }
      const changed = await prisma.$transaction(async (tx) => {
        const res = await tx.claim.updateMany({
          where: {
            id: claimId,
            userId: user.id,
            status: { in: ["PENDING", "APPROVED"] },
            handedOverAt: null,
            receivedAt: null,
          },
          data: {
            status: "CANCELLED",
            recoveryCodeHash: null,
            recoveryCodeCiphertext: null,
            recoveryCodeIv: null,
            recoveryCodeTag: null,
            recoveryCodeExpiresAt: null,
          },
        });
        if (!res.count) return false;
        if (claim.conversationId) {
          await tx.message.create({
            data: {
              conversationId: claim.conversationId,
              senderId: user.id,
              type: "SYSTEM",
              content: "Return request was withdrawn by the requester.",
            },
          });
        }
        await tx.notification.createMany({
          data: [
            {
              userId: item.userId,
              type: "CLAIM",
              title: "Return request withdrawn",
              message: `A return request for “${item.title}” was withdrawn.`,
              claimId: claim.id,
              dedupeKey: `claim-withdrawn:${claim.id}`,
            },
          ],
          skipDuplicates: true,
        });
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: "CLAIM_WITHDRAWN",
            entityType: "CLAIM",
            entityId: claim.id,
            details: { itemType, itemId: item.id },
          },
        });
        return true;
      });
      if (!changed) {
        return Response.json({ message: "This return request has already been resolved." }, { status: 409 });
      }
      return Response.json({ ok: true, status: "CANCELLED" });
    }

    if (payload.action === "confirm_receipt") {
      if (!requester) {
        return Response.json(
          { message: "Only the requester can confirm physical receipt." },
          { status: 403 },
        );
      }
      if (claim.status !== "APPROVED") {
        return Response.json(
          { message: "Return request must be approved before confirming physical receipt." },
          { status: 409 },
        );
      }
      const outcome = await prisma.$transaction(
        async (tx) => {
          const now = new Date();
          const current = await tx.claim.findUnique({
            where: { id: claimId },
            select: { status: true, handedOverAt: true, receivedAt: true },
          });
          if (!current || current.status !== "APPROVED") return { kind: "not_active" as const };
          if (current.receivedAt) return { kind: "duplicate" as const };

          const updated = await tx.claim.updateMany({
            where: { id: claimId, status: "APPROVED", receivedAt: null },
            data: { receivedAt: now, receivedById: user.id },
          });
          if (!updated.count) return { kind: "duplicate" as const };

          if (claim.conversationId) {
            await tx.message.create({
              data: {
                conversationId: claim.conversationId,
                senderId: user.id,
                type: "SYSTEM",
                content: "Requester confirmed physical receipt of the item.",
              },
            });
          }
          await tx.auditLog.create({
            data: {
              actorId: user.id,
              action: "CLAIM_RECEIVED",
              entityType: "CLAIM",
              entityId: claim.id,
              details: { itemType, itemId: item.id },
            },
          });

          if (!current.handedOverAt) {
            await tx.notification.createMany({
              data: [
                {
                  userId: item.userId,
                  type: "CLAIM",
                  title: "Receipt confirmed by requester",
                  message: `The requester confirmed receiving “${item.title}”. Confirm physical handover to complete the return.`,
                  claimId: claim.id,
                  dedupeKey: `claim-received:${claim.id}`,
                },
              ],
              skipDuplicates: true,
            });
            return { kind: "recorded" as const, completed: false };
          }

          await finalizeReturnInTx(tx, {
            claimId,
            claimUserId: claim.userId,
            itemId: item.id,
            itemTitle: item.title,
            itemOwnerId: item.userId,
            itemType,
            custodianId: claim.foundItem?.custodianId ?? null,
            conversationId: claim.conversationId,
            actorId: user.id,
            now,
          });
          return { kind: "recorded" as const, completed: true };
        },
        { isolationLevel: "Serializable" },
      );
      if (outcome.kind === "duplicate") {
        return Response.json({ message: "Receipt has already been confirmed." }, { status: 409 });
      }
      if (outcome.kind === "not_active") {
        return Response.json({ message: "This return request is no longer active." }, { status: 409 });
      }
      return Response.json({
        ok: true,
        status: outcome.completed ? "RECOVERED" : "APPROVED",
        completed: outcome.completed,
      });
    }

    // Actions below require report owner/finder or assigned Safe-Keeper custodian.
    if (!holder && !custodian) {
      return Response.json(
        { message: "Only the owner/finder or assigned Safe-Keeper can manage this return request." },
        { status: 403 },
      );
    }

    if (payload.action === "decline") {
      if (claim.status !== "PENDING") {
        return Response.json({ message: "This return request is no longer awaiting approval." }, { status: 409 });
      }
      await prisma.$transaction(async (tx) => {
        const updated = await tx.claim.updateMany({
          where: { id: claimId, status: "PENDING" },
          data: { status: "REJECTED" },
        });
        if (!updated.count) return;
        if (claim.conversationId) {
          await tx.message.create({
            data: {
              conversationId: claim.conversationId,
              senderId: user.id,
              type: "SYSTEM",
              content: "Return request was declined. Conversation history remains available.",
            },
          });
        }
        await tx.notification.createMany({
          data: [
            {
              userId: claim.userId,
              type: "CLAIM",
              title: "Return request declined",
              message: `Your return request for “${item.title}” was declined.`,
              claimId: claim.id,
              dedupeKey: `claim-declined:${claim.id}`,
            },
          ],
          skipDuplicates: true,
        });
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: "CLAIM_DECLINED",
            entityType: "CLAIM",
            entityId: claim.id,
            details: { itemType, itemId: item.id },
          },
        });
      });
      return Response.json({ ok: true, status: "REJECTED" });
    }

    if (payload.action === "approve") {
      if (claim.status !== "PENDING") {
        return Response.json({ message: "This return request is no longer awaiting approval." }, { status: 409 });
      }
      if (item.status !== "ACTIVE") {
        return Response.json({ message: "This item is no longer active." }, { status: 409 });
      }
      const code = randomBytes(8).toString("hex").toUpperCase();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const encryptedCode = encryptRecoveryCode(code);
      const now = new Date();
      const itemFilter = itemType === "FOUND" ? { foundItemId: item.id } : { lostItemId: item.id };
      const hasCollection = Boolean(payload.collectionLocation?.trim());

      const approved = await prisma.$transaction(
        async (tx) => {
          const otherApproved = await tx.claim.count({
            where: { ...itemFilter, status: "APPROVED", id: { not: claimId } },
          });
          if (otherApproved) return false;
          const changed = await tx.claim.updateMany({
            where: {
              id: claimId,
              status: "PENDING",
              ...(itemType === "FOUND"
                ? { foundItem: { status: "ACTIVE" } }
                : { lostItem: { status: "ACTIVE" } }),
            },
            data: {
              status: "APPROVED",
              approvedAt: now,
              ...(hasCollection
                ? {
                    collectionLocation: payload.collectionLocation!.trim(),
                    collectionInstructions: payload.collectionInstructions?.trim() || null,
                    collectionSharedAt: now,
                  }
                : {}),
              recoveryCodeHash: hashRecoveryCode(code),
              ...encryptedCode,
              recoveryCodeExpiresAt: expiresAt,
              recoveryCodeIssuedAt: now,
              recoveryCodeAttempts: 0,
            },
          });
          if (!changed.count) return false;

          if (claim.conversationId) {
            await tx.message.create({
              data: {
                conversationId: claim.conversationId,
                senderId: user.id,
                type: "SYSTEM",
                content: hasCollection
                  ? `Return request approved. Public collection location: ${payload.collectionLocation!.trim()}.`
                  : "Return request approved. Share public collection details when ready to arrange handoff.",
              },
            });
          }
          await tx.notification.createMany({
            data: [
              {
                userId: claim.userId,
                type: "CLAIM",
                title: "Return request approved",
                message: hasCollection
                  ? `Your return request for “${item.title}” was approved. Collection location: ${payload.collectionLocation!.trim()}.`
                  : `Your return request for “${item.title}” was approved. Open the conversation to coordinate collection.`,
                claimId: claim.id,
                dedupeKey: `claim-approved:${claim.id}`,
              },
            ],
            skipDuplicates: true,
          });
          await tx.auditLog.create({
            data: {
              actorId: user.id,
              action: "CLAIM_APPROVED",
              entityType: "CLAIM",
              entityId: claim.id,
              details: { itemType, itemId: item.id, hasCollection },
            },
          });
          return true;
        },
        { isolationLevel: "Serializable" },
      );

      if (!approved) {
        return Response.json(
          {
            message:
              "Another return request is already approved, or this request changed while you were reviewing it.",
          },
          { status: 409 },
        );
      }
      return Response.json({ ok: true, status: "APPROVED", expiresAt });
    }

    if (payload.action === "share_collection") {
      if (claim.status !== "APPROVED") {
        return Response.json(
          { message: "Approve the return request before sharing collection details." },
          { status: 409 },
        );
      }
      const now = new Date();
      const locationText = payload.collectionLocation.trim();
      const instructionsText = payload.collectionInstructions?.trim() || null;

      await prisma.$transaction(async (tx) => {
        const updated = await tx.claim.updateMany({
          where: { id: claimId, status: "APPROVED" },
          data: {
            collectionLocation: locationText,
            collectionInstructions: instructionsText,
            collectionSharedAt: now,
          },
        });
        if (!updated.count) return;
        if (claim.conversationId) {
          await tx.message.create({
            data: {
              conversationId: claim.conversationId,
              senderId: user.id,
              type: "SYSTEM",
              content: `Collection location shared: ${locationText}${instructionsText ? ` (${instructionsText})` : ""}`,
            },
          });
        }
        await tx.notification.createMany({
          data: [
            {
              userId: claim.userId,
              type: "CLAIM",
              title: "Collection details shared",
              message: `Public collection location shared for “${item.title}”: ${locationText}.`,
              claimId: claim.id,
              dedupeKey: `claim-collection:${claim.id}:${Math.floor(now.getTime() / 5000)}`,
            },
          ],
          skipDuplicates: true,
        });
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: "CLAIM_COLLECTION_SHARED",
            entityType: "CLAIM",
            entityId: claim.id,
            details: { itemType, itemId: item.id, collectionLocation: locationText },
          },
        });
      });
      return Response.json({ ok: true, status: "APPROVED" });
    }

    if (payload.action === "confirm_handover") {
      if (claim.status !== "APPROVED") {
        return Response.json(
          { message: "Return request must be approved before confirming physical handover." },
          { status: 409 },
        );
      }
      const outcome = await prisma.$transaction(
        async (tx) => {
          const now = new Date();
          const current = await tx.claim.findUnique({
            where: { id: claimId },
            select: { status: true, handedOverAt: true, receivedAt: true },
          });
          if (!current || current.status !== "APPROVED") return { kind: "not_active" as const };
          if (current.handedOverAt) return { kind: "duplicate" as const };

          const updated = await tx.claim.updateMany({
            where: { id: claimId, status: "APPROVED", handedOverAt: null },
            data: { handedOverAt: now, handedOverById: user.id },
          });
          if (!updated.count) return { kind: "duplicate" as const };

          if (claim.conversationId) {
            await tx.message.create({
              data: {
                conversationId: claim.conversationId,
                senderId: user.id,
                type: "SYSTEM",
                content: "Owner/finder confirmed physical handover of the item.",
              },
            });
          }
          await tx.auditLog.create({
            data: {
              actorId: user.id,
              action: "CLAIM_HANDED_OVER",
              entityType: "CLAIM",
              entityId: claim.id,
              details: { itemType, itemId: item.id },
            },
          });

          if (!current.receivedAt) {
            await tx.notification.createMany({
              data: [
                {
                  userId: claim.userId,
                  type: "CLAIM",
                  title: "Item handed over — confirm receipt",
                  message: `The owner/finder marked “${item.title}” as handed over. Please confirm receipt once you have it.`,
                  claimId: claim.id,
                  dedupeKey: `claim-handed-over:${claim.id}`,
                },
              ],
              skipDuplicates: true,
            });
            return { kind: "recorded" as const, completed: false };
          }

          await finalizeReturnInTx(tx, {
            claimId,
            claimUserId: claim.userId,
            itemId: item.id,
            itemTitle: item.title,
            itemOwnerId: item.userId,
            itemType,
            custodianId: claim.foundItem?.custodianId ?? null,
            conversationId: claim.conversationId,
            actorId: user.id,
            now,
          });
          return { kind: "recorded" as const, completed: true };
        },
        { isolationLevel: "Serializable" },
      );

      if (outcome.kind === "duplicate") {
        return Response.json({ message: "Physical handover has already been confirmed." }, { status: 409 });
      }
      if (outcome.kind === "not_active") {
        return Response.json({ message: "This return request is no longer active." }, { status: 409 });
      }
      return Response.json({
        ok: true,
        status: outcome.completed ? "RECOVERED" : "APPROVED",
        completed: outcome.completed,
      });
    }

    return Response.json({ message: "Unsupported action." }, { status: 400 });
  } catch (error) {
    return handleApiError(error);
  }
}

async function finalizeReturnInTx(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  params: {
    claimId: string;
    claimUserId: string;
    itemId: string;
    itemTitle: string;
    itemOwnerId: string;
    itemType: "LOST" | "FOUND";
    custodianId: string | null;
    conversationId: string | null;
    actorId: string;
    now: Date;
  },
) {
  const itemFilter = params.itemType === "FOUND" ? { foundItemId: params.itemId } : { lostItemId: params.itemId };
  await tx.claim.updateMany({
    where: { id: params.claimId, status: "APPROVED" },
    data: {
      status: "RECOVERED",
      recoveredAt: params.now,
      recoveryCodeHash: null,
      recoveryCodeCiphertext: null,
      recoveryCodeIv: null,
      recoveryCodeTag: null,
      recoveryCodeUsedAt: params.now,
    },
  });

  const itemUpdated =
    params.itemType === "FOUND"
      ? await tx.foundItem.updateMany({
          where: { id: params.itemId, status: "ACTIVE", deletedAt: null },
          data: { status: "RETURNED" },
        })
      : await tx.lostItem.updateMany({
          where: { id: params.itemId, status: "ACTIVE", deletedAt: null },
          data: { status: "RETURNED" },
        });
  if (!itemUpdated.count) {
    throw new Error("ITEM_ALREADY_RESOLVED");
  }

  const otherClaims = await tx.claim.findMany({
    where: { ...itemFilter, id: { not: params.claimId }, status: { in: ["PENDING", "APPROVED"] } },
    select: { id: true, userId: true },
  });
  if (otherClaims.length) {
    await tx.claim.updateMany({
      where: { id: { in: otherClaims.map((o) => o.id) } },
      data: {
        status: "REJECTED",
        recoveryCodeHash: null,
        recoveryCodeCiphertext: null,
        recoveryCodeIv: null,
        recoveryCodeTag: null,
        recoveryCodeExpiresAt: null,
      },
    });
    const closedRecipients = [...new Set(otherClaims.map((o) => o.userId))].filter((id) => id !== params.claimUserId);
    if (closedRecipients.length) {
      await tx.notification.createMany({
        data: closedRecipients.map((userId) => ({
          userId,
          type: "CLAIM" as const,
          title: "Item returned",
          message: `“${params.itemTitle}” has been returned to its owner, so other open requests were closed.`,
          claimId: params.claimId,
          dedupeKey: `claim-closed-other:${params.claimId}:${userId}`,
        })),
        skipDuplicates: true,
      });
    }
  }

  if (params.itemType === "FOUND" && params.custodianId && params.custodianId !== params.itemOwnerId) {
    await tx.handoverRequest.updateMany({
      where: { foundItemId: params.itemId, stewardId: params.custodianId, status: "ACCEPTED" },
      data: { status: "COMPLETED", completedAt: params.now },
    });
  }

  if (params.conversationId) {
    await tx.message.create({
      data: {
        conversationId: params.conversationId,
        senderId: params.actorId,
        type: "SYSTEM",
        content: "Return completed: both handover and physical receipt have been confirmed.",
      },
    });
  }

  await tx.notification.createMany({
    data: [
      {
        userId: params.claimUserId,
        type: "CLAIM" as const,
        title: "Return completed",
        message: `The return for “${params.itemTitle}” is complete.`,
        claimId: params.claimId,
        dedupeKey: `claim-completed:${params.claimId}:${params.claimUserId}`,
      },
      {
        userId: params.itemOwnerId,
        type: "CLAIM" as const,
        title: "Return completed",
        message: `The return for “${params.itemTitle}” is complete.`,
        claimId: params.claimId,
        dedupeKey: `claim-completed:${params.claimId}:${params.itemOwnerId}`,
      },
    ],
    skipDuplicates: true,
  });

  await tx.auditLog.create({
    data: {
      actorId: params.actorId,
      action: "CLAIM_RETURN_COMPLETED",
      entityType: "CLAIM",
      entityId: params.claimId,
      details: { itemType: params.itemType, itemId: params.itemId },
    },
  });
}
