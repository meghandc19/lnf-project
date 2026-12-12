import { after } from "next/server";
import { syncMatchesForApprovedItem } from "@/lib/ai/recommendations";
import { requireAdmin } from "@/lib/auth/guards";
import { handleApiError } from "@/lib/api/handle-error";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { moderationReviewSchema } from "@/lib/items/report-validation";
import { isSameOriginRequest } from "@/lib/security/same-origin";
import { notifyInventoryMatchesForApprovedFoundItem } from "@/lib/items/inventory-notifications";
import { removeStoredImage } from "@/lib/uploads/images";

export const runtime = "nodejs";

function parseReportType(request: Request): "LOST" | "FOUND" | null {
  const type = new URL(request.url).searchParams.get("type");
  return type === "LOST" || type === "FOUND" ? type : null;
}

async function deleteReportCompletely(
  type: "LOST" | "FOUND",
  id: string,
  adminId: string,
) {
  const itemFilter = type === "LOST" ? { lostItemId: id } : { foundItemId: id };
  return prisma.$transaction(async (tx) => {
    const target = type === "LOST"
      ? await tx.lostItem.findUnique({
        where: { id },
        select: { id: true, userId: true, title: true, images: { select: { storageKey: true } } },
      })
      : await tx.foundItem.findUnique({
        where: { id },
        select: { id: true, userId: true, title: true, images: { select: { storageKey: true } } },
      });
    if (!target) return null;

    const claims = await tx.claim.findMany({
      where: itemFilter,
      select: { id: true, conversationId: true },
    });
    const claimIds = claims.map((c) => c.id);
    const conversationIds = claims
      .map((c) => c.conversationId)
      .filter((cid): cid is string => Boolean(cid));

    if (type === "FOUND" || claimIds.length > 0) {
      await tx.userReport.deleteMany({
        where: {
          OR: [
            ...(type === "FOUND" ? [{ foundItemId: id }] : []),
            ...(claimIds.length ? [{ claimId: { in: claimIds } }] : []),
          ],
        },
      });
    }
    if (type === "FOUND") {
      await tx.handoverRequest.deleteMany({ where: { foundItemId: id } });
    }

    await tx.notification.deleteMany({
      where: {
        OR: [
          itemFilter,
          ...(claimIds.length ? [{ claimId: { in: claimIds } }] : []),
        ],
      },
    });
    await tx.claim.deleteMany({ where: itemFilter });

    if (conversationIds.length > 0) {
      await tx.message.deleteMany({ where: { conversationId: { in: conversationIds } } });
      await tx.conversationParticipant.deleteMany({ where: { conversationId: { in: conversationIds } } });
      await tx.chatConversation.deleteMany({ where: { id: { in: conversationIds } } });
    }

    await tx.reportMessage.deleteMany({ where: itemFilter });
    await tx.match.deleteMany({ where: itemFilter });
    await tx.itemImage.deleteMany({ where: itemFilter });
    await tx.aiObservation.deleteMany({
      where: { targetType: type === "LOST" ? "LOST_ITEM" : "FOUND_ITEM", targetId: id },
    });

    if (type === "LOST") {
      await tx.lostItem.delete({ where: { id } });
    } else {
      await tx.foundItem.delete({ where: { id } });
    }

    await tx.auditLog.create({
      data: {
        actorId: adminId,
        action: "ITEM_DELETED",
        entityType: `${type}_ITEM`,
        entityId: id,
        details: { title: target.title, ownerUserId: target.userId, permanent: true },
      },
    });

    return target;
  });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!isSameOriginRequest(request)) return Response.json({ message: "We couldn’t verify this page request. Refresh REVOK and try again." }, { status: 403 });
    const admin = await requireAdmin();
    const limit = checkRateLimit(hashRateLimitKey("item-review", admin.id), 60, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);
    const { id } = await params;
    const type = parseReportType(request);
    if (!type) return Response.json({ message: "Invalid report type." }, { status: 400 });
    const parsed = moderationReviewSchema.safeParse(await request.json());
    if (!parsed.success) return Response.json({ message: "Choose a valid review status." }, { status: 400 });
    const where = { id, deletedAt: null };
    const target = type === "LOST"
      ? await prisma.lostItem.findFirst({ where, select: { userId: true, moderation: true } })
      : await prisma.foundItem.findFirst({ where, select: { id: true, userId: true, title: true, description: true, brand: true, color: true, subcategory: true, status: true, moderation: true, category: { select: { name: true } } } });
    if (!target) return Response.json({ message: "Report not found." }, { status: 404 });
    await prisma.$transaction(async (tx) => {
      const updated = type === "LOST" ? await tx.lostItem.updateMany({ where, data: { moderation: parsed.data.status } }) : await tx.foundItem.updateMany({ where, data: { moderation: parsed.data.status } });
      if (!updated.count) throw new Error("Report not found.");
      await tx.moderationEvent.create({ data: { userId: target.userId, entityType: `${type}_ITEM`, entityId: id, status: parsed.data.status, reason: parsed.data.reason, reviewedBy: admin.id, reviewedAt: new Date() } });
      await tx.auditLog.create({ data: { actorId: admin.id, action: `ITEM_${parsed.data.status}`, entityType: `${type}_ITEM`, entityId: id, details: { ...(parsed.data.reason ? { reason: parsed.data.reason } : {}), previousStatus: target.moderation, nextStatus: parsed.data.status } } });
    });
    if (type === "FOUND" && parsed.data.status === "APPROVED") {
      await notifyInventoryMatchesForApprovedFoundItem(id).catch(() => undefined);
    }
    await prisma.aiObservation.updateMany({
      where: {
        targetType: type === "LOST" ? "LOST_ITEM" : "FOUND_ITEM",
        targetId: id,
      },
      data: { reviewedByAdmin: true },
    }).catch(() => undefined);

    if (parsed.data.status === "APPROVED") {
      after(async () => {
        try {
          await syncMatchesForApprovedItem({ type, itemId: id });
        } catch {
          // Non-blocking match sync.
        }
      });
    }

    return Response.json({ ok: true, status: parsed.data.status });
  } catch (error) { return handleApiError(error); }
}

/** Permanently remove a lost or found report and its dependent records. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "We couldn’t verify this page request. Refresh REVOK and try again." }, { status: 403 });
    }
    const admin = await requireAdmin();
    const limit = checkRateLimit(hashRateLimitKey("item-admin-delete", admin.id), 60, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);
    const { id } = await params;
    const type = parseReportType(request);
    if (!type) return Response.json({ message: "Invalid report type." }, { status: 400 });

    const deleted = await deleteReportCompletely(type, id, admin.id);
    if (!deleted) return Response.json({ message: "Report not found." }, { status: 404 });

    await Promise.allSettled(deleted.images.map((image) => removeStoredImage(image.storageKey)));
    return Response.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
