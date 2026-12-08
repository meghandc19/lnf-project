import { getAuthenticatedUser, requirePhoneVerified } from "@/lib/auth/guards";
import { handleApiError } from "@/lib/api/handle-error";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";
import { editReportSchema, reportOwnerWhere } from "@/lib/items/report-validation";
import { ITEM_CATEGORIES } from "@/lib/items/categories";

export const runtime = "nodejs";

function getKind(request: Request) {
  const type = new URL(request.url).searchParams.get("type");
  return type === "LOST" || type === "FOUND" ? type : null;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthenticatedUser();
    if (user?.status === "BANNED" || user?.status === "DELETED") return Response.json({ message: "Report not found." }, { status: 404 });
    const { id } = await params;
    const type = getKind(request);
    if (!type) return Response.json({ message: "Invalid report type." }, { status: 400 });
    const where = { id, deletedAt: null, OR: [{ moderation: "APPROVED" as const, status: "ACTIVE" as const }, ...(user && (user.status === "ACTIVE" || user.status === "RESTRICTED") ? [{ userId: user.id }] : [])] };
    const report = type === "LOST" ? await prisma.lostItem.findFirst({ where, include: { category: true, images: true } }) : await prisma.foundItem.findFirst({ where, include: { category: true, images: true } });
    if (!report) return Response.json({ message: "Report not found." }, { status: 404 });
    const isOwner = user?.id === report.userId;
    const publicData = Object.fromEntries(Object.entries(report).filter(([key]) => !["privateDetails", "contactedAbout", "userId"].includes(key)));
    const privateOwnerData = isOwner ? { privateDetails: report.privateDetails, ...("contactedAbout" in report ? { contactedAbout: report.contactedAbout } : {}) } : {};
    return Response.json({ report: { ...publicData, ...privateOwnerData, type } });
  } catch (error) { return handleApiError(error); }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!isSameOriginRequest(request)) return Response.json({ message: "This request is not allowed." }, { status: 403 });
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("item-mutation", user.id), 30, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);
    const { id } = await params;
    const type = getKind(request);
    if (!type) return Response.json({ message: "Invalid report type." }, { status: 400 });
    const parsed = editReportSchema.safeParse(await request.json());
    if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) return Response.json({ message: "Check the report details and try again." }, { status: 400 });
    if (parsed.data.occurredAt && parsed.data.occurredAt.getTime() > Date.now()) return Response.json({ message: "The date cannot be in the future." }, { status: 400 });
    const { status, ...content } = parsed.data;
    const { category: categoryName, occurredAt, ...editableFields } = content;
    if (categoryName && !ITEM_CATEGORIES.includes(categoryName as (typeof ITEM_CATEGORIES)[number])) return Response.json({ message: "Select a valid category." }, { status: 400 });
    const category = categoryName ? await prisma.category.upsert({ where: { name: categoryName }, create: { name: categoryName }, update: {}, select: { id: true } }) : null;
    const where = reportOwnerWhere(id, user.id);
    if (type === "FOUND") {
      if (user.role === "REVOK_STEWARD") {
        const heldByKeeper = await prisma.foundItem.findFirst({
          where: { id, custodianId: user.id, custodyStatus: "WITH_STEWARD", deletedAt: null },
          select: { id: true },
        });
        if (heldByKeeper) {
          const keeperUpdate = await prisma.foundItem.updateMany({
            where: { id, custodianId: user.id, custodyStatus: "WITH_STEWARD", deletedAt: null },
            data: {
              ...editableFields,
              ...(category ? { categoryId: category.id } : {}),
              ...(occurredAt ? { foundAt: occurredAt } : {}),
            },
          });
          if (!keeperUpdate.count) {
            return Response.json({ message: "Report not found or not editable." }, { status: 404 });
          }
          await prisma.auditLog.create({
            data: {
              actorId: user.id,
              action: "SAFE_KEEPER_ITEM_UPDATED",
              entityType: "FOUND_ITEM",
              entityId: id,
              details: { updatedFields: Object.keys(editableFields) },
            },
          });
          return Response.json({ ok: true });
        }
      }
      const activeClaims = await prisma.claim.count({ where: { foundItemId: id, status: { in: ["PENDING", "APPROVED"] } } });
      if (activeClaims) return Response.json({ message: "This item has active claim requests. Editing it is temporarily unavailable until the claims are resolved." }, { status: 409 });
      const custody = await prisma.foundItem.findFirst({ where, select: { custodianId: true, custodyStatus: true } });
      if (custody?.custodianId || custody?.custodyStatus === "HANDOVER_PENDING" || custody?.custodyStatus === "WITH_STEWARD" || custody?.custodyStatus === "HANDED_OVER") return Response.json({ message: "This item is in a Safe-Keeper handover or custody. Editing is temporarily unavailable." }, { status: 409 });
    }
    const data = { ...editableFields, ...(category ? { categoryId: category.id } : {}), ...(occurredAt ? type === "LOST" ? { lostAt: occurredAt } : { foundAt: occurredAt } : {}), ...(Object.keys(editableFields).length || category || occurredAt ? { moderation: "PENDING" as const } : {}), ...(status ? { status } : {}) };
    const result = type === "LOST" ? await prisma.lostItem.updateMany({ where, data }) : await prisma.foundItem.updateMany({ where: { ...where, custodianId: null, claims: { none: { status: { in: ["PENDING", "APPROVED"] } } }, OR: [{ custodyStatus: null }, { custodyStatus: { not: "HANDOVER_PENDING" } }] }, data });
    if (!result.count) {
      const locked = type === "FOUND" && await prisma.claim.count({ where: { foundItemId: id, status: { in: ["PENDING", "APPROVED"] } } });
      if (locked) return Response.json({ message: "This item has active claim requests. Editing it is temporarily unavailable until the claims are resolved." }, { status: 409 });
      return Response.json({ message: "Report not found or not editable." }, { status: 404 });
    }
    return Response.json({ ok: true });
  } catch (error) { return handleApiError(error); }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!isSameOriginRequest(request)) return Response.json({ message: "This request is not allowed." }, { status: 403 });
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("item-mutation", user.id), 30, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);
    const { id } = await params;
    const type = getKind(request);
    if (!type) return Response.json({ message: "Invalid report type." }, { status: 400 });
    const where = reportOwnerWhere(id, user.id);
    if (type === "FOUND") {
      const activeClaims = await prisma.claim.count({ where: { foundItemId: id, status: { in: ["PENDING", "APPROVED"] } } });
      if (activeClaims) return Response.json({ message: "This item has active claim requests. Deleting it is temporarily unavailable until the claims are resolved." }, { status: 409 });
      const custody = await prisma.foundItem.findFirst({ where, select: { custodianId: true, custodyStatus: true } });
      if (custody?.custodianId || custody?.custodyStatus === "HANDOVER_PENDING" || custody?.custodyStatus === "WITH_STEWARD" || custody?.custodyStatus === "HANDED_OVER") return Response.json({ message: "This item is in a Steward handover or custody. Deleting it is temporarily unavailable." }, { status: 409 });
    }
    const data = { deletedAt: new Date(), status: "REMOVED" as const };
    const result = type === "LOST" ? await prisma.lostItem.updateMany({ where, data }) : await prisma.foundItem.updateMany({ where: { ...where, custodianId: null, claims: { none: { status: { in: ["PENDING", "APPROVED"] } } }, OR: [{ custodyStatus: null }, { custodyStatus: { not: "HANDOVER_PENDING" } }] }, data });
    if (!result.count) {
      const locked = type === "FOUND" && await prisma.claim.count({ where: { foundItemId: id, status: { in: ["PENDING", "APPROVED"] } } });
      if (locked) return Response.json({ message: "This item has active claim requests. Deleting it is temporarily unavailable until the claims are resolved." }, { status: 409 });
      return Response.json({ message: "Report not found or not yours." }, { status: 404 });
    }
    return Response.json({ ok: true });
  } catch (error) { return handleApiError(error); }
}
