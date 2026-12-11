import { after } from "next/server";
import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { requireActiveUser, requirePhoneVerified } from "@/lib/auth/guards";
import { notifyOwnerMatchesForInventoryItem } from "@/lib/items/inventory-notifications";
import { normalizeSearchText } from "@/lib/items/matching";
import { prisma } from "@/lib/prisma";
import { inventoryItemSchema } from "@/lib/profile/inventory-validation";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";
import { IMAGE_LIMITS, removeStoredImage, storeImage } from "@/lib/uploads/images";

export const runtime = "nodejs";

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

export async function GET() {
  try {
    const user = await requireActiveUser();
    const items = await prisma.inventoryItem.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
      select: inventorySelect,
    });
    return Response.json({ items }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  let savedStorageKey: string | null = null;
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

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const maybeFile = form.get("image");
      if (maybeFile instanceof File && maybeFile.size > 0) {
        photoFile = maybeFile;
      }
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
      payloadRaw = await request.json();
    }

    const parsed = inventoryItemSchema.safeParse(payloadRaw);
    if (!parsed.success) {
      return Response.json(
        { message: "Check the item name (2–100 chars) and optional fields, then try again." },
        { status: 400 },
      );
    }

    const normalizedName = normalizeSearchText(parsed.data.name).slice(0, 100);
    if (!normalizedName) {
      return Response.json({ message: "Enter an item name with letters or numbers." }, { status: 400 });
    }

    let storedImage: { url: string; storageKey: string; mimeType: string } | null = null;
    if (photoFile) {
      const saved = await storeImage("inventory", photoFile, IMAGE_LIMITS.inventory);
      savedStorageKey = saved.storageKey;
      storedImage = { url: saved.url, storageKey: saved.storageKey, mimeType: saved.mimeType };
    }

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.inventoryItem.findUnique({
        where: { userId_normalizedName: { userId: user.id, normalizedName } },
        select: { id: true },
      });
      if (existing) return { kind: "duplicate" as const };
      const count = await tx.inventoryItem.count({ where: { userId: user.id } });
      if (count >= 10) return { kind: "limit" as const };

      const item = await tx.inventoryItem.create({
        data: {
          userId: user.id,
          name: parsed.data.name,
          normalizedName,
          category: parsed.data.category || null,
          brand: parsed.data.brand || null,
          model: parsed.data.model || null,
          color: parsed.data.color || null,
          details: parsed.data.details || null,
          privateIdentifier: parsed.data.privateIdentifier || null,
          imageUrl: storedImage?.url ?? null,
          imageStorageKey: storedImage?.storageKey ?? null,
          imageMimeType: storedImage?.mimeType ?? null,
        },
        select: inventorySelect,
      });
      return { kind: "created" as const, item };
    }, { isolationLevel: "Serializable" });

    if (result.kind === "duplicate") {
      if (savedStorageKey) await removeStoredImage(savedStorageKey).catch(() => undefined);
      return Response.json({ message: "You already have this item in your inventory." }, { status: 409 });
    }
    if (result.kind === "limit") {
      if (savedStorageKey) await removeStoredImage(savedStorageKey).catch(() => undefined);
      return Response.json({ message: "Your inventory is full. Delete an item before adding another." }, { status: 409 });
    }

    after(async () => {
      try {
        await notifyOwnerMatchesForInventoryItem(result.item.id);
      } catch {
        // Non-blocking inventory match alert check.
      }
    });

    return Response.json({ item: result.item }, { status: 201 });
  } catch (error) {
    if (savedStorageKey) await removeStoredImage(savedStorageKey).catch(() => undefined);
    if (error instanceof Error && ["Use a JPEG", "Use a supported", "Image size exceeded", "The selected photo", "This file"].some((p) => error.message.startsWith(p))) {
      return Response.json({ message: error.message }, { status: 400 });
    }
    if (error instanceof z.ZodError) {
      return Response.json({ message: "Check the inventory details and try again." }, { status: 400 });
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return Response.json({ message: "You already have this item in your inventory." }, { status: 409 });
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2034") {
      return Response.json({ message: "Your inventory changed at the same time. Refresh and try again." }, { status: 409 });
    }
    return handleApiError(error);
  }
}
