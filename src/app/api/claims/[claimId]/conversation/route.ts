import { handleApiError } from "@/lib/api/handle-error";
import { requirePhoneVerified } from "@/lib/auth/guards";
import { pruneOldReadNotifications } from "@/lib/notifications/retention";
import { prisma } from "@/lib/prisma";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export async function DELETE(request: Request, { params }: { params: Promise<{ claimId: string }> }) {
  try {
    if (!isSameOriginRequest(request)) return Response.json({ message: "This request is not allowed." }, { status: 403 });
    const user = await requirePhoneVerified();
    const { claimId } = await params;
    const claim = await prisma.claim.findFirst({ where: { id: claimId, conversationId: { not: null }, conversation: { is: { participants: { some: { userId: user.id, deletedAt: null } } } } }, select: { id: true, conversationId: true } });
    if (!claim?.conversationId) return Response.json({ message: "Conversation not found." }, { status: 404 });
    await prisma.$transaction(async (tx) => {
      await tx.conversationParticipant.updateMany({
        where: { conversationId: claim.conversationId!, userId: user.id, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      await tx.notification.updateMany({
        where: { userId: user.id, claimId: claim.id, readAt: null },
        data: { readAt: new Date() },
      });
      await pruneOldReadNotifications(user.id, tx);
    });
    return Response.json({ ok: true });
  } catch (error) { return handleApiError(error); }
}
