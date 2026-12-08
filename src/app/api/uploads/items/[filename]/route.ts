import { getAuthenticatedUser } from "@/lib/auth/guards";
import { prisma } from "@/lib/prisma";
import { isSupportedImageMimeType, readStoredImage } from "@/lib/uploads/images";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ filename: string }> }) {
  const { filename } = await params;
  if (!/^[a-f0-9-]{36}\.(jpg|png|webp|gif|bmp|avif|heic|heif)$/i.test(filename)) {
    return new Response("Not found", { status: 404 });
  }

  try {
    const user = await getAuthenticatedUser();
    if (user?.status === "BANNED" || user?.status === "DELETED") return new Response("Not found", { status: 404 });
    const storageKey = `items/${filename}`;
    const reportFilter = {
      images: { some: { storageKey } },
      deletedAt: null,
      OR: [
        { status: "ACTIVE" as const, moderation: "APPROVED" as const },
        ...(user && (user.status === "ACTIVE" || user.status === "RESTRICTED") ? [{ userId: user.id }] : []),
        ...(user?.status === "ACTIVE" && (user.role === "ADMIN" || user.role === "SUPER_ADMIN") ? [{ moderation: { in: ["PENDING", "FLAGGED", "BLOCKED"] as ("PENDING" | "FLAGGED" | "BLOCKED")[] } }] : []),
      ],
    };
    const [lost, found] = await Promise.all([
      prisma.lostItem.findFirst({ where: reportFilter, select: { status: true, moderation: true, images: { where: { storageKey }, select: { mimeType: true } } } }),
      prisma.foundItem.findFirst({ where: reportFilter, select: { status: true, moderation: true, images: { where: { storageKey }, select: { mimeType: true } } } }),
    ]);
    const matchedReport = lost?.images[0] ? lost : found?.images[0] ? found : null;
    const mimeType = matchedReport?.images[0]?.mimeType;
    if (!mimeType || !isSupportedImageMimeType(mimeType)) {
      return new Response("Not found", { status: 404 });
    }

    const isPublicApproved = matchedReport?.status === "ACTIVE" && matchedReport?.moderation === "APPROVED";
    const image = await readStoredImage(storageKey);
    return new Response(new Uint8Array(image), {
      headers: {
        "Content-Type": mimeType,
        "Content-Length": String(image.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": isPublicApproved
          ? "public, max-age=86400, stale-while-revalidate=604800"
          : "private, max-age=3600",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
