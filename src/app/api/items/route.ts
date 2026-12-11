import { after } from "next/server";
import { analyzeItemReport } from "@/lib/ai/analysis";
import { buildFriendReportNotificationCopy } from "@/lib/friends/validation";
import { compareSubmittedFoundReportWithLostAndInventory, notifyMatchesForSubmittedLostItem } from "@/lib/items/inventory-notifications";
import { requirePhoneVerified } from "@/lib/auth/guards";
import { handleApiError } from "@/lib/api/handle-error";
import { reportSchema } from "@/lib/items/report-validation";
import { generateHandoverCredentials, hashHandoverBackupCode, hashHandoverQrToken } from "@/lib/handovers/credentials";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";
import { IMAGE_LIMITS, isAllowedFoundItemPhotoSize, removeStoredImage, storeImage } from "@/lib/uploads/images";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const savedImages: string[] = [];
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "We couldn’t verify this page request. Refresh REVOK and try submitting again." }, { status: 403 });
    }
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("item-report", user.id), 5, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);
    const declaredLength = Number(request.headers.get("content-length") ?? 0);
    if (declaredLength > 3 * IMAGE_LIMITS.item + 256 * 1024) {
      return Response.json({ message: "Report photos exceed the upload limit. Choose up to 3 photos within the size limit." }, { status: 413 });
    }

    const form = await request.formData();
    const parsed = reportSchema.safeParse({
      type: form.get("type"),
      title: form.get("title"),
      description: form.get("description"),
      location: form.get("location"),
      category: form.get("category"),
      otherItemType: form.get("otherItemType") || undefined,
      subcategory: form.get("subcategory") || undefined,
      brand: form.get("brand") || undefined,
      model: form.get("model") || undefined,
      color: form.get("color") || undefined,
      material: form.get("material") || undefined,
      identifyingMarks: form.get("identifyingMarks") || undefined,
      privateDetails: form.get("privateDetails") || undefined,
      approximateTime: form.get("approximateTime") || undefined,
      occurredAtApproximate: form.get("occurredAtApproximate") === "true",
      locationDetails: form.get("locationDetails") || undefined,
      contactedAbout: form.get("contactedAbout") || undefined,
      custodyStatus: form.get("custodyStatus") || undefined,
      stewardId: form.get("stewardId") || undefined,
      occurredAt: form.get("occurredAt"),
    });
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      const messages: Record<string, string> = {
        title: "Enter an item name between 3 and 100 characters.",
        category: "Select an item category.",
        color: "Enter the item’s color.",
        description: "Add a description of at least 10 characters.",
        location: "Enter the public place where the item was last seen or found.",
        occurredAt: "Choose a valid date and time.",
        privateDetails: "Private ownership detail must be 1,000 characters or fewer.",
        stewardId: "Select a Custodian for handover.",
      };
      return Response.json({ message: (field && messages[String(field)]) || "Some report details are invalid. Check the fields and try again." }, { status: 400 });
    }
    if (parsed.data.occurredAt.getTime() > Date.now()) return Response.json({ message: "The date cannot be in the future." }, { status: 400 });

    const wantsCustodianHandover = parsed.data.type === "FOUND" && parsed.data.custodyStatus === "HANDOVER_PENDING";
    let selectedCustodian: { id: string; name: string; username: string | null; safeKeeperName: string | null; custodyLocation: string | null } | null = null;
    if (wantsCustodianHandover) {
      if (parsed.data.stewardId === user.id) {
        return Response.json({ message: "Choose Keep it with me or select another Safe-Keeper." }, { status: 400 });
      }
      selectedCustodian = await prisma.user.findFirst({
        where: { id: parsed.data.stewardId, role: "REVOK_STEWARD", status: "ACTIVE", custodyLocation: { not: null } },
        select: { id: true, name: true, username: true, safeKeeperName: true, custodyLocation: true },
      });
      if (!selectedCustodian || !selectedCustodian.custodyLocation?.trim()) {
        return Response.json({ message: "The selected Safe-Keeper is currently unavailable. Choose another Safe-Keeper or keep it with you." }, { status: 404 });
      }
    }

    const files = form.getAll("images").filter((value): value is File => value instanceof File);
    if (parsed.data.type === "LOST" && files.length > 2) {
      return Response.json({ message: "Choose up to 2 photos for a lost item report." }, { status: 400 });
    }
    if (parsed.data.type === "FOUND" && files.length === 0) {
      return Response.json({ message: "Add at least 1 photo of the found item." }, { status: 400 });
    }
    if (parsed.data.type === "FOUND" && files.length > 2) {
      return Response.json({ message: "Choose up to 2 photos for a found item report." }, { status: 400 });
    }
    if (files.length > 3) return Response.json({ message: "Choose up to 3 images." }, { status: 400 });
    if (parsed.data.type === "FOUND" && files.some((file) => !isAllowedFoundItemPhotoSize(file.size))) {
      return Response.json({ message: "Each found-item photo must be smaller than 4 MB." }, { status: 413 });
    }
    if (parsed.data.type === "LOST" && files.some((file) => file.size > IMAGE_LIMITS.lostItem)) {
      return Response.json({ message: "Each lost-item photo must be 3 MB or smaller." }, { status: 413 });
    }
    for (const file of files) {
      const maxBytes = parsed.data.type === "LOST" ? IMAGE_LIMITS.lostItem : IMAGE_LIMITS.foundItem;
      const stored = await storeImage("items", file, maxBytes);
      savedImages.push(stored.storageKey);
    }

    const category = await prisma.category.upsert({
      where: { name: parsed.data.category },
      create: { name: parsed.data.category },
      update: {},
      select: { id: true },
    });

    const credentials = wantsCustodianHandover ? generateHandoverCredentials() : null;

    const { created, handover } = await prisma.$transaction(async (tx) => {
      const reportRecord = parsed.data.type === "LOST"
        ? await tx.lostItem.create({
          data: {
            userId: user.id, categoryId: category.id, title: parsed.data.title,
            description: parsed.data.description, location: parsed.data.location,
            subcategory: parsed.data.category === "Other" ? parsed.data.otherItemType : undefined, brand: parsed.data.brand, model: undefined,
            color: parsed.data.color, material: undefined, identifyingMarks: undefined,
            privateDetails: parsed.data.privateDetails, approximateTime: parsed.data.occurredAtApproximate ? "Approximate" : undefined,
            locationDetails: undefined, contactedAbout: undefined,
            lostAt: parsed.data.occurredAt,
            images: { create: files.map((file, index) => ({ url: `/api/uploads/items/${savedImages[index].split("/").at(-1)}`, storageKey: savedImages[index], mimeType: file.type, sizeBytes: file.size })) },
          },
          select: { id: true, title: true, moderation: true },
        })
        : await tx.foundItem.create({
          data: {
            userId: user.id, categoryId: category.id, title: parsed.data.title,
            description: parsed.data.description, location: parsed.data.location,
            subcategory: parsed.data.subcategory, brand: parsed.data.brand, model: parsed.data.model,
            color: parsed.data.color, material: parsed.data.material, identifyingMarks: parsed.data.identifyingMarks,
            privateDetails: parsed.data.privateDetails, approximateTime: parsed.data.approximateTime,
            locationDetails: parsed.data.locationDetails,
            custodyStatus: wantsCustodianHandover ? "HANDOVER_PENDING" : (parsed.data.custodyStatus ?? "WITH_FINDER"),
            custodianId: null,
            foundAt: parsed.data.occurredAt,
            images: { create: files.map((file, index) => ({ url: `/api/uploads/items/${savedImages[index].split("/").at(-1)}`, storageKey: savedImages[index], mimeType: file.type, sizeBytes: file.size })) },
          },
          select: { id: true, title: true, moderation: true },
        });

      let createdHandover: {
        id: string;
        qrToken: string;
        qrPayload: string;
        backupCode: string;
        expiresAt: string;
        custodianName: string;
        custodyLocation: string;
      } | null = null;

      if (wantsCustodianHandover && selectedCustodian && credentials) {
        const handoverRow = await tx.handoverRequest.create({
          data: {
            foundItemId: reportRecord.id,
            finderId: user.id,
            stewardId: selectedCustodian.id,
            previousCustodyStatus: "WITH_FINDER",
            custodyLocationSnapshot: selectedCustodian.custodyLocation,
            qrTokenHash: hashHandoverQrToken(credentials.qrToken),
            credentialsExpiresAt: credentials.expiresAt,
          },
          select: { id: true },
        });
        await tx.handoverRequest.update({
          where: { id: handoverRow.id },
          data: { backupCodeHash: hashHandoverBackupCode(handoverRow.id, credentials.backupCode) },
        });
        await tx.notification.create({
          data: {
            userId: selectedCustodian.id,
            type: "SYSTEM",
            title: "Handover request",
            message: `“${reportRecord.title}” was offered for Safe-Keeper custody at ${selectedCustodian.custodyLocation}.`,
            foundItemId: reportRecord.id,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: "HANDOVER_REQUESTED",
            entityType: "HANDOVER_REQUEST",
            entityId: handoverRow.id,
            details: {
              foundItemId: reportRecord.id,
              custodianId: selectedCustodian.id,
              custodyLocation: selectedCustodian.custodyLocation,
            },
          },
        });
        createdHandover = {
          id: handoverRow.id,
          qrToken: credentials.qrToken,
          qrPayload: credentials.qrPayload,
          backupCode: credentials.backupCode,
          expiresAt: credentials.expiresAt.toISOString(),
          custodianName: selectedCustodian.safeKeeperName?.trim() || selectedCustodian.name,
          custodyLocation: selectedCustodian.custodyLocation ?? "",
        };
      }

      const friendships = await tx.friendship.findMany({ where: { status: "ACCEPTED", OR: [{ requesterId: user.id }, { recipientId: user.id }] }, select: { requesterId: true, recipientId: true } });
      const friendIds = [...new Set(friendships.map((friendship) => friendship.requesterId === user.id ? friendship.recipientId : friendship.requesterId))];
      if (friendIds.length) {
        const activeFriends = await tx.user.findMany({ where: { id: { in: friendIds }, status: "ACTIVE", deletedAt: null }, select: { id: true } });
        const friendNotice = buildFriendReportNotificationCopy({
          reportId: reportRecord.id,
          reportType: parsed.data.type,
          itemTitle: reportRecord.title,
          actorName: user.name,
        });
        await tx.notification.createMany({
          data: activeFriends.map((friend) => ({
            userId: friend.id,
            type: friendNotice.type,
            title: friendNotice.title,
            message: friendNotice.message,
            ...(parsed.data.type === "LOST" ? { lostItemId: reportRecord.id } : { foundItemId: reportRecord.id }),
            dedupeKey: `friend-report:${reportRecord.id}:${friend.id}`,
          })),
          skipDuplicates: true,
        });
      }
      return { created: reportRecord, handover: createdHandover };
    });

    after(async () => {
      try {
        await analyzeItemReport({ type: parsed.data.type, itemId: created.id });
      } catch {
        // Non-blocking AI analysis; failures must never affect item submission.
      }
      try {
        if (parsed.data.type === "LOST") {
          await notifyMatchesForSubmittedLostItem(created.id);
        } else {
          await compareSubmittedFoundReportWithLostAndInventory(created.id);
        }
      } catch {
        // Non-blocking matching; failures must never affect item submission.
      }
    });

    return Response.json(
      { ok: true, report: { ...created, type: parsed.data.type }, ...(handover ? { handover } : {}) },
      { status: 201 },
    );
  } catch (error) {
    await Promise.allSettled(savedImages.map(removeStoredImage));
    if (error instanceof Error && (["Choose a JPEG", "Use a JPEG", "Use a supported", "Image size exceeded", "The selected photo", "This file"].some((prefix) => error.message.startsWith(prefix)))) {
      return Response.json({ message: error.message }, { status: 400 });
    }
    return handleApiError(error);
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const type = url.searchParams.get("type");
  if (type && type !== "LOST" && type !== "FOUND") {
    return Response.json({ message: "Invalid report type." }, { status: 400 });
  }
  const [lost, found] = await Promise.all([
    !type || type === "LOST" ? prisma.lostItem.findMany({ where: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, title: true, description: true, location: true, lostAt: true, createdAt: true, brand: true, model: true, color: true, subcategory: true, material: true, identifyingMarks: true, approximateTime: true, locationDetails: true, status: true, moderation: true, category: { select: { name: true } }, images: { select: { id: true, url: true, mimeType: true, sizeBytes: true } } } }) : [],
    !type || type === "FOUND" ? prisma.foundItem.findMany({ where: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, title: true, description: true, location: true, foundAt: true, createdAt: true, brand: true, model: true, color: true, subcategory: true, material: true, identifyingMarks: true, approximateTime: true, locationDetails: true, custodyStatus: true, status: true, moderation: true, category: { select: { name: true } }, images: { select: { id: true, url: true, mimeType: true, sizeBytes: true } } } }) : [],
  ]);
  return Response.json({ reports: [...lost.map((report) => ({ ...report, type: "LOST" })), ...found.map((report) => ({ ...report, type: "FOUND" }))].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 50) });
}
