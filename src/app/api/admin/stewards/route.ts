import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { requireAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/prisma";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const runtime = "nodejs";
const schema = z.object({
  userId: z.string().min(1),
  assign: z.boolean(),
  safeKeeperName: z.string().trim().min(2).max(120).optional(),
  custodyLocation: z.string().trim().min(2).max(180).optional(),
}).strict();

export async function GET() {
  try {
    await requireAdmin();
    const stewards = await prisma.user.findMany({
      where: { role: "REVOK_STEWARD", status: "ACTIVE" },
      select: {
        id: true,
        name: true,
        username: true,
        email: true,
        phoneNumber: true,
        image: true,
        safeKeeperName: true,
        custodyLocation: true,
        createdAt: true,
        custodyItems: {
          where: { deletedAt: null },
          orderBy: { custodyReceivedAt: "desc" },
          take: 50,
          select: {
            id: true,
            title: true,
            status: true,
            custodyStatus: true,
            custodyLocation: true,
            custodyReceivedAt: true,
            location: true,
            images: { take: 1, select: { url: true } },
            user: { select: { id: true, name: true, username: true, phoneNumber: true } },
          },
        },
      },
      orderBy: { name: "asc" },
    });
    return Response.json({ stewards });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    if (!isSameOriginRequest(request)) return Response.json({ message: "This request is not allowed." }, { status: 403 });
    const actor = await requireAdmin();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json(
        { message: "Choose an eligible user and enter a valid Safe-Keeper name (2–120 chars) and collection location (2–180 chars)." },
        { status: 400 },
      );
    }

    if (parsed.data.assign && (!parsed.data.safeKeeperName?.trim() || !parsed.data.custodyLocation?.trim())) {
      return Response.json(
        { message: "Both Safe-Keeper display name and collection location are required (e.g. Adarsh · Central Library)." },
        { status: 400 },
      );
    }

    const target = await prisma.user.findUnique({
      where: { id: parsed.data.userId },
      select: { id: true, role: true, status: true, safeKeeperName: true, custodyLocation: true },
    });
    if (!target || target.status !== "ACTIVE" || !["USER", "REVOK_STEWARD"].includes(target.role)) {
      return Response.json({ message: "Only active standard users can be assigned or updated as Safe-Keepers." }, { status: 409 });
    }
    if (target.id === actor.id) {
      return Response.json({ message: "You cannot change your own role here." }, { status: 409 });
    }

    await prisma.$transaction(async (tx) => {
      if (parsed.data.assign) {
        const displayName = parsed.data.safeKeeperName!.trim();
        const location = parsed.data.custodyLocation!.trim();
        const wasSteward = target.role === "REVOK_STEWARD";
        await tx.user.update({
          where: { id: target.id },
          data: { role: "REVOK_STEWARD", safeKeeperName: displayName, custodyLocation: location },
        });
        await tx.auditLog.create({
          data: {
            actorId: actor.id,
            action: wasSteward ? "STEWARD_LOCATION_UPDATED" : "STEWARD_ASSIGNED",
            entityType: "USER",
            entityId: target.id,
            details: {
              previousName: target.safeKeeperName,
              safeKeeperName: displayName,
              previousLocation: target.custodyLocation,
              custodyLocation: location,
            },
          },
        });
      } else {
        const itemsHeld = await tx.foundItem.count({
          where: { custodianId: target.id, deletedAt: null, custodyStatus: "WITH_STEWARD" },
        });
        if (itemsHeld > 0) {
          throw new Error("CUSTODY_HELD");
        }
        await tx.user.update({
          where: { id: target.id },
          data: { role: "USER", safeKeeperName: null, custodyLocation: null },
        });
        await tx.auditLog.create({
          data: {
            actorId: actor.id,
            action: "STEWARD_REVOKED",
            entityType: "USER",
            entityId: target.id,
            details: { previousName: target.safeKeeperName, previousLocation: target.custodyLocation },
          },
        });
        const pendingHandovers = await tx.handoverRequest.findMany({
          where: { stewardId: target.id, status: "PENDING" },
          select: { id: true, foundItemId: true, previousCustodyStatus: true },
        });
        if (pendingHandovers.length) {
          await tx.handoverRequest.updateMany({
            where: { id: { in: pendingHandovers.map((h) => h.id) }, status: "PENDING" },
            data: { status: "CANCELLED", credentialsUsedAt: new Date() },
          });
          for (const handover of pendingHandovers) {
            await tx.foundItem.updateMany({
              where: { id: handover.foundItemId, custodianId: null, custodyStatus: "HANDOVER_PENDING" },
              data: { custodyStatus: handover.previousCustodyStatus ?? "WITH_FINDER" },
            });
          }
        }
      }
    });

    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof Error && error.message === "CUSTODY_HELD") {
      return Response.json(
        { message: "This Safe-Keeper still has items in physical custody. Resolve or return those items before removing Safe-Keeper access." },
        { status: 409 },
      );
    }
    return handleApiError(error);
  }
}
