import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { requireCanBrowse } from "@/lib/auth/guards";
import { pruneOldReadNotifications } from "@/lib/notifications/retention";
import { prisma } from "@/lib/prisma";
import { isSameOriginRequest } from "@/lib/security/same-origin";
import type { Prisma } from "@/generated/prisma/client";

const readSchema = z.object({ id: z.string().trim().min(1).max(128) }).strict();
const FRIEND_REPORT_TYPES = new Set(["FRIEND_REPORT", "FRIEND_LOST_REPORT", "FRIEND_FOUND_REPORT"]);

export async function GET() {
  try {
    const user = await requireCanBrowse();
    await pruneOldReadNotifications(user.id).catch(() => undefined);
    const where: Prisma.NotificationWhereInput = {
      userId: user.id,
      AND: [
        {
          OR: [
            { type: { notIn: ["MATCH", "INVENTORY_POSSIBLE_MATCH"] } },
            {
              type: { in: ["MATCH", "INVENTORY_POSSIBLE_MATCH"] },
              foundItem: { is: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" } },
            },
            {
              type: "INVENTORY_POSSIBLE_MATCH",
              lostItem: { is: { userId: user.id, deletedAt: null, status: "ACTIVE" } },
            },
          ],
        },
        {
          OR: [
            { type: { notIn: ["FRIEND_REPORT", "FRIEND_LOST_REPORT", "FRIEND_FOUND_REPORT"] } },
            { lostItem: { is: { deletedAt: null, status: "ACTIVE", moderation: { not: "BLOCKED" } } } },
            { foundItem: { is: { deletedAt: null, status: "ACTIVE", moderation: { not: "BLOCKED" } } } },
          ],
        },
        {
          OR: [
            { reportMessageId: null },
            { reportMessage: { is: { senderId: user.id } } },
            { reportMessage: { is: { reportOwnerId: user.id } } },
            { reportMessage: { is: { parent: { is: { senderId: user.id } } } } },
          ],
        },
        {
          OR: [
            { claimId: null },
            { claim: { is: { foundItem: { is: { custodianId: user.id } } } } },
            {
              claim: {
                is: {
                  conversation: {
                    is: {
                      participants: { some: { userId: user.id, deletedAt: null } },
                    },
                  },
                },
              },
            },
          ],
        },
      ],
    };

    const [recent, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          type: true,
          title: true,
          message: true,
          readAt: true,
          createdAt: true,
          foundItemId: true,
          lostItemId: true,
          claimId: true,
          friendshipId: true,
          reportMessageId: true,
          foundItem: { select: { title: true, moderation: true, status: true, deletedAt: true } },
          lostItem: { select: { title: true, moderation: true, status: true, deletedAt: true } },
          friendship: { select: { status: true, requester: { select: { name: true, username: true } } } },
          reportMessage: { select: { id: true, kind: true, lostItemId: true, foundItemId: true, parentMessageId: true } },
        },
      }),
      prisma.notification.count({ where: { ...where, readAt: null } }),
    ]);

    const priority = (type: string) =>
      FRIEND_REPORT_TYPES.has(type) || type === "INVENTORY_POSSIBLE_MATCH"
        ? 0
        : type === "FRIEND_REQUEST" || type === "FRIEND_REQUEST_ACCEPTED" || type === "FRIEND_ACCEPTED" || type === "REPORT_HINT" || type === "REPORT_COMMENT"
          ? 1
          : 2;

    const notifications = recent
      .sort((a, b) => priority(a.type) - priority(b.type) || b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 20)
      .map((notice) => {
        const targetItem = notice.lostItem ?? notice.foundItem;
        const canOpenReport = Boolean(
          targetItem &&
            targetItem.deletedAt === null &&
            targetItem.status === "ACTIVE" &&
            targetItem.moderation === "APPROVED",
        );

        const formattedMessage =
          notice.type === "FRIEND_REQUEST" && notice.friendship?.status === "PENDING"
            ? notice.friendship.requester.username
              ? `${notice.friendship.requester.name} (@${notice.friendship.requester.username}) sent you a friend request.`
              : `${notice.friendship.requester.name} sent you a friend request.`
            : notice.message;

        return {
          id: notice.id,
          type: notice.type,
          title: notice.title,
          message: formattedMessage,
          readAt: notice.readAt,
          createdAt: notice.createdAt,
          foundItemId: notice.foundItemId,
          lostItemId: notice.lostItemId,
          claimId: notice.claimId,
          friendshipId: notice.friendshipId,
          reportMessageId: notice.reportMessageId,
          canOpenReport,
          foundItem: notice.foundItem ? { title: notice.foundItem.title } : null,
          reportMessage: notice.reportMessage,
        };
      });

    return Response.json({ notifications, unreadCount }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    if (!isSameOriginRequest(request)) return Response.json({ message: "This notification request is not allowed." }, { status: 403 });
    const user = await requireCanBrowse();
    const parsed = readSchema.safeParse(await request.json());
    if (!parsed.success) return Response.json({ message: "Choose a notification to mark as read." }, { status: 400 });
    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.notification.updateMany({
        where: { id: parsed.data.id, userId: user.id, readAt: null },
        data: { readAt: new Date() },
      });
      await pruneOldReadNotifications(user.id, tx);
      return result;
    });
    if (!updated.count) {
      const owned = await prisma.notification.findFirst({ where: { id: parsed.data.id, userId: user.id }, select: { id: true } });
      if (!owned) return Response.json({ message: "Notification not found." }, { status: 404 });
    }
    return Response.json({ ok: true });
  } catch (error) { return handleApiError(error); }
}

export async function DELETE(request: Request) {
  try {
    if (!isSameOriginRequest(request)) return Response.json({ message: "This notification request is not allowed." }, { status: 403 });
    const user = await requireCanBrowse();
    const parsed = readSchema.safeParse(await request.json());
    if (!parsed.success) return Response.json({ message: "Choose a notification to delete." }, { status: 400 });
    const deleted = await prisma.notification.deleteMany({ where: { id: parsed.data.id, userId: user.id, readAt: { not: null } } });
    if (!deleted.count) {
      const owned = await prisma.notification.findFirst({ where: { id: parsed.data.id, userId: user.id }, select: { readAt: true } });
      if (!owned) return Response.json({ message: "Notification not found." }, { status: 404 });
      return Response.json({ message: "View this notification before deleting it." }, { status: 409 });
    }
    return Response.json({ ok: true });
  } catch (error) { return handleApiError(error); }
}
