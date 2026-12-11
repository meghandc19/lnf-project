import { after } from "next/server";
import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { requireActiveUser, requirePhoneVerified } from "@/lib/auth/guards";
import { notifyOwnerMatchesForInventoryItem } from "@/lib/items/inventory-notifications";
import { normalizeSearchText } from "@/lib/items/matching";
import { prisma } from "@/lib/prisma";
import { inventoryItemSchema, MAX_INVENTORY_ITEMS } from "@/lib/profile/inventory-validation";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";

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
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This inventory request is not allowed." }, { status: 403 });
    }
    const user = await requirePhoneVerified();
    const limit = checkRateLimit(hashRateLimitKey("account-inventory", user.id), 40, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      return Response.json(
        { message: "Personal inventory entries are text-only and do not accept image uploads." },
        { status: 400 },
      );
    }

    const payloadRaw = await request.json().catch(() => null);
    const parsed = inventoryItemSchema.safeParse(payloadRaw);
    if (!parsed.success) {
      return Response.json(
        { message: "Check the item name (2–100 chars) and optional text fields, then try again." },
        { status: 400 },
      );
    }

    const normalizedName = normalizeSearchText(parsed.data.name).slice(0, 100);
    if (!normalizedName) {
      return Response.json({ message: "Enter an item name with letters or numbers." }, { status: 400 });
    }

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.inventoryItem.findUnique({
        where: { userId_normalizedName: { userId: user.id, normalizedName } },
        select: { id: true },
      });
      if (existing) return { kind: "duplicate" as const };
      const count = await tx.inventoryItem.count({ where: { userId: user.id } });
      if (count >= MAX_INVENTORY_ITEMS) return { kind: "limit" as const };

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
        },
        select: inventorySelect,
      });
      return { kind: "created" as const, item };
    }, { isolationLevel: "Serializable" });

    if (result.kind === "duplicate") {
      return Response.json({ message: "You already have this item in your inventory." }, { status: 409 });
    }
    if (result.kind === "limit") {
      return Response.json(
        { message: `Your inventory is full (${MAX_INVENTORY_ITEMS}/${MAX_INVENTORY_ITEMS}). Delete an item before adding another.` },
        { status: 409 },
      );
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
