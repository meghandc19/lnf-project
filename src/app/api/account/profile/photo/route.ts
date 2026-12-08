import { after } from "next/server";
import { analyzeProfilePhotoBytes } from "@/lib/ai/analysis";
import { requireActiveUser } from "@/lib/auth/guards";
import { handleApiError } from "@/lib/api/handle-error";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";
import { IMAGE_LIMITS, removeStoredImage, storeImage } from "@/lib/uploads/images";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This photo upload is not allowed." }, { status: 403 });
    }
    const user = await requireActiveUser();
    const limit = checkRateLimit(hashRateLimitKey("profile-photo", user.id), 10, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);
    const declaredLength = Number(request.headers.get("content-length") ?? 0);
    if (declaredLength > IMAGE_LIMITS.profile + 64 * 1024) {
      return Response.json({ message: "Profile photos must be 3 MB or smaller." }, { status: 413 });
    }
    const form = await request.formData();
    const file = form.get("image");
    if (!(file instanceof File)) return Response.json({ message: "Choose a photo to upload." }, { status: 400 });

    const stored = await storeImage("profiles", file, IMAGE_LIMITS.profile);
    const photoBytes = new Uint8Array(await file.arrayBuffer());
    try {
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: { image: stored.url },
        select: { image: true },
      });
      const oldKey = user.image?.match(/^\/(?:api\/uploads|uploads)\/(profiles\/[a-f0-9-]+\.(?:jpg|png|webp|gif|bmp|avif|heic|heif))$/i)?.[1];
      if (oldKey) {
        try { await removeStoredImage(oldKey); } catch { /* Keep the saved photo valid if old-file cleanup fails. */ }
      }
      after(async () => {
        try {
          await analyzeProfilePhotoBytes({ userId: user.id, bytes: photoBytes, mimeType: stored.mimeType });
        } catch {
          // Non-blocking AI safety scan.
        }
      });
      return Response.json({ ok: true, image: updated.image });
    } catch (error) {
      await removeStoredImage(stored.storageKey);
      throw error;
    }
  } catch (error) {
    if (error instanceof Error && ["Use a JPEG", "Use a supported", "Image size exceeded", "The selected photo", "This file does not match"].some((prefix) => error.message.startsWith(prefix))) {
      return Response.json({ message: error.message }, { status: 400 });
    }
    return handleApiError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This photo removal is not allowed." }, { status: 403 });
    }
    const user = await requireActiveUser();
    const limit = checkRateLimit(hashRateLimitKey("profile-photo", user.id), 10, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const oldKey = user.image?.match(/^\/(?:api\/uploads|uploads)\/(profiles\/[a-f0-9-]+\.(?:jpg|png|webp|gif|bmp|avif|heic|heif))$/i)?.[1];
    await prisma.user.update({ where: { id: user.id }, data: { image: null }, select: { id: true } });
    await prisma.aiObservation.deleteMany({ where: { targetType: "PROFILE_IMAGE", targetId: user.id } }).catch(() => undefined);
    if (oldKey) {
      try { await removeStoredImage(oldKey); } catch { /* The profile is already cleared; stale-file cleanup can be retried separately. */ }
    }
    return Response.json({ ok: true, image: null });
  } catch (error) {
    return handleApiError(error);
  }
}
