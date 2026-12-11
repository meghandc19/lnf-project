import { after } from "next/server";
import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { requirePhoneVerified } from "@/lib/auth/guards";
import { notifyOwnerMatchesForInventoryItem } from "@/lib/items/inventory-notifications";
import { normalizeSearchText } from "@/lib/items/matching";
import { prisma } from "@/lib/prisma";
import { inventoryItemSchema } from "@/lib/profile/inventory-validation";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";
import { IMAGE_LIMITS, removeStoredImage, storeImage } from "@/lib/uploads/images";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ id: string }> };

const inventorySelect = {
  id: true,
  name: true,
  category: true,
  brand: true,
  model: true,
  color: true,
  details: true,
  privateIdentifier: true,
  imageUrl: true,
} as const;

export async function PATCH(request: Request, { params }: RouteContext) {
  let newlyStoredKey: string | null = null;
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This inventory request is not allowed." }, { status: 403 });
    }
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("account-inventory", user.id), 40, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const contentType = request.headers.get("content-type") ?? "";
    let payloadRaw: Record<string, unknown>;
    let photoFile: File | null = null;
    let removePhoto = false;

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const maybeFile = form.get("image");
      if (maybeFile instanceof File && maybeFile.size > 0) photoFile = maybeFile;
      removePhoto = form.get("removeImage") === "true";
      payloadRaw = {
        name: form.get("name"),
        category: form.get("category") || undefined,
        brand: form.get("brand") || undefined,
        model: form.get("model") || undefined,
        color: form.get("color") || undefined,
        details: form.get("details") || undefined,
        privateIdentifier: form.get("privateIdentifier") || undefined,
      };
    } else {
      const json = await request.json();
      removePhoto = Boolean(json?.removeImage);
      const rest = { ...(json ?? {}) };
      delete rest.removeImage;
      payloadRaw = rest;
    }

    const parsed = inventoryItemSchema.safeParse(payloadRaw);
    if (!parsed.success) {
      return Response.json(
        { message: "Check the item name (2–100 chars) and optional fields, then try again." },
        { status: 400 },
      );
    }

    const { id } = await params;
    const normalizedName = normalizeSearchText(parsed.data.name).slice(0, 100);
    if (!normalizedName) {
      return Response.json({ message: "Enter an item name with letters or numbers." }, { status: 400 });
    }

    const owned = await prisma.inventoryItem.findFirst({
      where: { id, userId: user.id },
      select: { id: true, imageStorageKey: true },
    });
    if (!owned) {
      return Response.json({ message: "Inventory item not found." }, { status: 404 });
    }

    const duplicate = await prisma.inventoryItem.findFirst({
      where: { userId: user.id, normalizedName, id: { not: id } },
      select: { id: true },
    });
    if (duplicate) {
      return Response.json({ message: "You already have this item in your inventory." }, { status: 409 });
    }

    let nextImageData: { imageUrl?: string | null; imageStorageKey?: string | null; imageMimeType?: string | null } = {};
    if (photoFile) {
      const saved = await storeImage("inventory", photoFile, IMAGE_LIMITS.inventory);
      newlyStoredKey = saved.storageKey;
      nextImageData = {
        imageUrl: saved.url,
        imageStorageKey: saved.storageKey,
        imageMimeType: saved.mimeType,
      };
    } else if (removePhoto) {
      nextImageData = { imageUrl: null, imageStorageKey: null, imageMimeType: null };
    }

    const updated = await prisma.inventoryItem.updateMany({
      where: { id, userId: user.id },
      data: {
        name: parsed.data.name,
        normalizedName,
        category: parsed.data.category || null,
        brand: parsed.data.brand || null,
        model: parsed.data.model || null,
        color: parsed.data.color || null,
        details: parsed.data.details || null,
        privateIdentifier: parsed.data.privateIdentifier || null,
        ...nextImageData,
      },
    });
    if (!updated.count) {
      if (newlyStoredKey) await removeStoredImage(newlyStoredKey).catch(() => undefined);
      return Response.json({ message: "Inventory item not found." }, { status: 404 });
    }

    if ((newlyStoredKey || removePhoto) && owned.imageStorageKey) {
      await removeStoredImage(owned.imageStorageKey).catch(() => undefined);
    }

    const item = await prisma.inventoryItem.findUnique({ where: { id }, select: inventorySelect });

    after(async () => {
      try {
        await notifyOwnerMatchesForInventoryItem(id);
      } catch {
        // Non-blocking inventory match check.
      }
    });

    return Response.json({ item });
  } catch (error) {
    if (newlyStoredKey) await removeStoredImage(newlyStoredKey).catch(() => undefined);
    if (error instanceof Error && ["Use a JPEG", "Use a supported", "Image size exceeded", "The selected photo", "This file"].some((p) => error.message.startsWith(p))) {
      return Response.json({ message: error.message }, { status: 400 });
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return Response.json({ message: "You already have this item in your inventory." }, { status: 409 });
    }
    if (error instanceof z.ZodError) {
      return Response.json({ message: "Check the inventory details and try again." }, { status: 400 });
    }
    return handleApiError(error);
  }
}

export async function DELETE(request: Request, { params }: RouteContext) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This inventory request is not allowed." }, { status: 403 });
    }
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("account-inventory", user.id), 40, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const { id } = await params;
    const owned = await prisma.inventoryItem.findFirst({
      where: { id, userId: user.id },
      select: { id: true, imageStorageKey: true },
    });
    if (!owned) {
      return Response.json({ message: "Inventory item not found." }, { status: 404 });
    }

    const deleted = await prisma.inventoryItem.deleteMany({ where: { id, userId: user.id } });
    if (!deleted.count) {
      return Response.json({ message: "Inventory item not found." }, { status: 404 });
    }
    if (owned.imageStorageKey) {
      await removeStoredImage(owned.imageStorageKey).catch(() => undefined);
    }

    return Response.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
