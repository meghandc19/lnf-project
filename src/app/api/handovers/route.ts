import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { requireLogin, requirePhoneVerified } from "@/lib/auth/guards";
import { acceptHandoverReceipt } from "@/lib/handovers/acceptance";
import {
  generateHandoverCredentials,
  hashHandoverBackupCode,
  hashHandoverQrToken,
} from "@/lib/handovers/credentials";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const runtime = "nodejs";
const requestSchema = z.object({ foundItemId: z.string().min(1), stewardId: z.string().min(1) }).strict();
const actionSchema = z.object({
  id: z.string().min(1),
  action: z.enum(["accept", "decline", "cancel"]),
  qrToken: z.string().trim().min(16).max(160).optional(),
  backupCode: z.string().trim().regex(/^\d{4}$/).optional(),
}).strict();

export async function GET() {
  try {
    const user = await requireLogin();
    const rawStewards = await prisma.user.findMany({
      where: {
        id: { not: user.id },
        role: "REVOK_STEWARD",
        status: "ACTIVE",
        custodyLocation: { not: null },
        NOT: { custodyLocation: "" },
      },
      select: { id: true, name: true, safeKeeperName: true, custodyLocation: true },
      orderBy: [{ custodyLocation: "asc" }, { name: "asc" }],
    });
    const stewards = rawStewards.map((s) => ({
      id: s.id,
      name: s.safeKeeperName?.trim() || s.name,
      custodyLocation: s.custodyLocation,
    }));

    if (user.role === "REVOK_STEWARD") {
      const [requests, itemsInCustody, claims] = await Promise.all([
        prisma.handoverRequest.findMany({
          where: { stewardId: user.id },
          orderBy: { createdAt: "desc" },
          take: 100,
          select: {
            id: true,
            status: true,
            custodyLocationSnapshot: true,
            credentialsExpiresAt: true,
            credentialsUsedAt: true,
            codeAttempts: true,
            verifiedByCredential: true,
            requestedAt: true,
            respondedAt: true,
            foundItem: {
              select: {
                id: true,
                title: true,
                description: true,
                location: true,
                foundAt: true,
                category: { select: { name: true } },
                images: { take: 1, select: { url: true } },
              },
            },
            finder: { select: { name: true, username: true } },
          },
        }),
        prisma.foundItem.findMany({
          where: { custodianId: user.id, deletedAt: null },
          orderBy: { custodyReceivedAt: "desc" },
          take: 100,
          select: {
            id: true,
            title: true,
            description: true,
            location: true,
            status: true,
            custodyStatus: true,
            custodyLocation: true,
            custodyReceivedAt: true,
            foundAt: true,
            category: { select: { name: true } },
            images: { take: 1, select: { url: true } },
            user: { select: { name: true, username: true } },
          },
        }),
        prisma.claim.findMany({
          where: { foundItem: { custodianId: user.id }, status: { in: ["PENDING", "APPROVED"] } },
          orderBy: { createdAt: "desc" },
          take: 100,
          include: { user: { select: { name: true, username: true } }, foundItem: { select: { title: true } } },
        }),
      ]);
      return Response.json({ requests, itemsInCustody, claims, stewards }, { headers: { "Cache-Control": "private, no-store" } });
    }
    return Response.json({ stewards }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!isSameOriginRequest(request)) return Response.json({ message: "This request is not allowed." }, { status: 403 });
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("handover-create", user.id), 15, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ message: "Select a Safe-Keeper." }, { status: 400 });
    if (parsed.data.stewardId === user.id) {
      return Response.json({ message: "You cannot request a handover to yourself." }, { status: 400 });
    }

    const [item, steward] = await Promise.all([
      prisma.foundItem.findFirst({
        where: { id: parsed.data.foundItemId, userId: user.id, deletedAt: null, status: "ACTIVE", custodianId: null },
        select: { id: true, title: true, custodyStatus: true },
      }),
      prisma.user.findFirst({
        where: { id: parsed.data.stewardId, role: "REVOK_STEWARD", status: "ACTIVE", custodyLocation: { not: null } },
        select: { id: true, name: true, safeKeeperName: true, custodyLocation: true },
      }),
    ]);
    if (!item || !steward || !steward.custodyLocation?.trim()) {
      return Response.json({ message: "Item or Safe-Keeper is unavailable." }, { status: 404 });
    }

    const activeClaims = await prisma.claim.count({ where: { foundItemId: item.id, status: { in: ["PENDING", "APPROVED"] } } });
    if (activeClaims) {
      return Response.json({ message: "This item has active claim requests. Resolve them before changing custody." }, { status: 409 });
    }

    const credentials = generateHandoverCredentials();
    const handover = await prisma.$transaction(async (tx) => {
      const existing = await tx.handoverRequest.findFirst({ where: { foundItemId: item.id, status: "PENDING" } });
      if (existing) throw new Error("HANDOVER_PENDING");

      const created = await tx.handoverRequest.create({
        data: {
          foundItemId: item.id,
          finderId: user.id,
          stewardId: steward.id,
          previousCustodyStatus: item.custodyStatus,
          custodyLocationSnapshot: steward.custodyLocation,
          qrTokenHash: hashHandoverQrToken(credentials.qrToken),
          credentialsExpiresAt: credentials.expiresAt,
        },
        select: { id: true },
      });
      await tx.handoverRequest.update({
        where: { id: created.id },
        data: { backupCodeHash: hashHandoverBackupCode(created.id, credentials.backupCode) },
      });

      const updated = await tx.foundItem.updateMany({
        where: {
          id: item.id,
          userId: user.id,
          custodianId: null,
          status: "ACTIVE",
          claims: { none: { status: { in: ["PENDING", "APPROVED"] } } },
        },
        data: { custodyStatus: "HANDOVER_PENDING" },
      });
      if (!updated.count) throw new Error("HANDOVER_CONFLICT");

      await tx.notification.create({
        data: {
          userId: steward.id,
          type: "SYSTEM",
          title: "Handover request",
          message: `“${item.title}” was offered for Custodian custody at ${steward.custodyLocation}.`,
          foundItemId: item.id,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "HANDOVER_REQUESTED",
          entityType: "HANDOVER_REQUEST",
          entityId: created.id,
          details: { foundItemId: item.id, custodianId: steward.id, custodyLocation: steward.custodyLocation },
        },
      });
      return created;
    });

    return Response.json(
      {
        ok: true,
        handover: {
          id: handover.id,
          qrToken: credentials.qrToken,
          qrPayload: credentials.qrPayload,
          backupCode: credentials.backupCode,
          expiresAt: credentials.expiresAt.toISOString(),
          custodianName: steward.safeKeeperName?.trim() || steward.name,
          custodyLocation: steward.custodyLocation,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof Error && error.message === "HANDOVER_PENDING") {
      return Response.json({ message: "A handover request is already pending for this item." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "HANDOVER_CONFLICT") {
      return Response.json({ message: "This item changed or gained an active claim. Refresh the page and try again." }, { status: 409 });
    }
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    if (!isSameOriginRequest(request)) return Response.json({ message: "This request is not allowed." }, { status: 403 });
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("handover-action", user.id), 30, 15 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const parsed = actionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ message: "Choose a valid handover action." }, { status: 400 });

    const { id, action, qrToken, backupCode } = parsed.data;

    if (action === "cancel") {
      const cancelled = await prisma.$transaction(async (tx) => {
        const handover = await tx.handoverRequest.findFirst({
          where: { id, finderId: user.id, status: "PENDING" },
          include: { foundItem: { select: { id: true, title: true } } },
        });
        if (!handover) return "missing" as const;
        await tx.handoverRequest.update({
          where: { id: handover.id },
          data: { status: "CANCELLED", respondedAt: new Date(), credentialsUsedAt: new Date() },
        });
        await tx.foundItem.updateMany({
          where: { id: handover.foundItem.id, custodianId: null, custodyStatus: "HANDOVER_PENDING" },
          data: { custodyStatus: handover.previousCustodyStatus ?? "WITH_FINDER" },
        });
        await tx.notification.create({
          data: {
            userId: handover.stewardId,
            type: "SYSTEM",
            title: "Handover cancelled",
            message: `The finder cancelled the handover request for “${handover.foundItem.title}”.`,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: "HANDOVER_CANCELLED",
            entityType: "HANDOVER_REQUEST",
            entityId: handover.id,
            details: { foundItemId: handover.foundItem.id },
          },
        });
        return "cancelled" as const;
      });
      return cancelled === "missing"
        ? Response.json({ message: "Pending handover not found." }, { status: 404 })
        : Response.json({ ok: true, status: "cancelled" });
    }

    if (user.role !== "REVOK_STEWARD") {
      return Response.json({ message: "Safe-Keeper access is required." }, { status: 403 });
    }

    if (action === "decline") {
      const declined = await prisma.$transaction(async (tx) => {
        const handover = await tx.handoverRequest.findFirst({
          where: { id, stewardId: user.id, status: "PENDING" },
          include: { foundItem: { select: { id: true, title: true } } },
        });
        if (!handover) return "missing" as const;
        await tx.handoverRequest.update({
          where: { id: handover.id },
          data: { status: "DECLINED", respondedAt: new Date(), credentialsUsedAt: new Date() },
        });
        await tx.foundItem.updateMany({
          where: { id: handover.foundItem.id, custodianId: null, custodyStatus: "HANDOVER_PENDING" },
          data: { custodyStatus: handover.previousCustodyStatus ?? "WITH_FINDER" },
        });
        await tx.notification.create({
          data: {
            userId: handover.finderId,
            type: "SYSTEM",
            title: "Handover declined",
            message: `The Safe-Keeper declined custody of “${handover.foundItem.title}”. You can choose another Safe-Keeper.`,
            foundItemId: handover.foundItem.id,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: "HANDOVER_DECLINED",
            entityType: "HANDOVER_REQUEST",
            entityId: handover.id,
            details: { foundItemId: handover.foundItem.id },
          },
        });
        return "declined" as const;
      });
      return declined === "missing"
        ? Response.json({ message: "Pending handover not found." }, { status: 404 })
        : Response.json({ ok: true, status: "declined" });
    }

    // action === "accept" (Confirm physical receipt)
    const now = new Date();
    const outcome = await prisma.$transaction(
      (tx) =>
        acceptHandoverReceipt(
          {
            findPendingForSteward: (handoverId, stewardId) =>
              tx.handoverRequest.findFirst({
                where: { id: handoverId, stewardId, status: "PENDING" },
                include: { foundItem: { select: { id: true, title: true, userId: true, custodianId: true, status: true } } },
              }),
            recordFailedCodeAttempt: async (handoverId, nextAttempts, lockedAt) => {
              await tx.handoverRequest.update({
                where: { id: handoverId },
                data: {
                  codeAttempts: nextAttempts,
                  ...(lockedAt ? { codeLockedAt: lockedAt } : {}),
                },
              });
            },
            transferItemCustody: async ({ foundItemId, custodianId, custodyLocation, receivedAt }) => {
              const changed = await tx.foundItem.updateMany({
                where: {
                  id: foundItemId,
                  custodianId: null,
                  status: "ACTIVE",
                  deletedAt: null,
                  custodyStatus: "HANDOVER_PENDING",
                  claims: { none: { status: { in: ["PENDING", "APPROVED"] } } },
                },
                data: {
                  custodianId,
                  custodyStatus: "WITH_STEWARD",
                  custodyLocation,
                  custodyReceivedAt: receivedAt,
                },
              });
              return changed.count > 0;
            },
            consumeHandoverRequest: async ({ handoverId, respondedAt, usedCredential }) => {
              const consumed = await tx.handoverRequest.updateMany({
                where: { id: handoverId, status: "PENDING", credentialsUsedAt: null },
                data: {
                  status: "ACCEPTED",
                  respondedAt,
                  credentialsUsedAt: respondedAt,
                  verifiedByCredential: usedCredential,
                },
              });
              return consumed.count > 0;
            },
            notifyFinder: async ({ finderId, foundItemId, itemTitle }) => {
              await tx.notification.create({
                data: {
                  userId: finderId,
                  type: "SYSTEM",
                  title: "Handover accepted",
                  message: `The REVOK Safe-Keeper confirmed physical receipt of “${itemTitle}”.`,
                  foundItemId,
                },
              });
            },
            logConfirmation: async ({ custodianId, handoverId, foundItemId, custodyLocation, verifiedByCredential }) => {
              await tx.auditLog.create({
                data: {
                  actorId: custodianId,
                  action: "HANDOVER_CONFIRMED",
                  entityType: "HANDOVER_REQUEST",
                  entityId: handoverId,
                  details: { foundItemId, custodyLocation, verifiedByCredential },
                },
              });
            },
          },
          {
            handoverId: id,
            custodianId: user.id,
            custodianLocation: user.custodyLocation ?? null,
            qrToken,
            backupCode,
            now,
          },
        ),
      { isolationLevel: "Serializable" },
    );

    switch (outcome) {
      case "missing":
        return Response.json({ message: "Pending handover not found." }, { status: 404 });
      case "credential_required":
        return Response.json({ message: "Scan the QR code or enter the 4-digit handover code before confirming receipt." }, { status: 400 });
      case "already_used":
        return Response.json({ message: "This handover credential has already been used." }, { status: 409 });
      case "expired":
        return Response.json({ message: "This handover credential has expired. Ask the finder to send a new handover request." }, { status: 400 });
      case "locked":
        return Response.json({ message: "Too many incorrect handover code attempts. Ask the finder to cancel and issue a new handover request." }, { status: 429 });
      case "invalid_credential":
        return Response.json({ message: "The QR credential or 4-digit handover code is incorrect." }, { status: 400 });
      case "conflict":
        return Response.json({ message: "Custody has changed. Refresh the dashboard." }, { status: 409 });
      case "accepted":
        return Response.json({ ok: true, status: "accepted" });
    }
  } catch (error) {
    return handleApiError(error);
  }
}
