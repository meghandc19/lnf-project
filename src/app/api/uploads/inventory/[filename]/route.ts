import { requireCanBrowse } from "@/lib/auth/guards";
import { prisma } from "@/lib/prisma";
import { isSupportedImageMimeType, readStoredImage } from "@/lib/uploads/images";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ filename: string }> }) {
  try {
    const user = await requireCanBrowse();
    const { filename } = await params;
    if (!/^[a-f0-9-]{36}\.(jpg|png|webp|gif|bmp|avif|heic|heif)$/i.test(filename)) {
      return new Response("Not found", { status: 404 });
    }

    const storageKey = `inventory/${filename}`;
    const item = await prisma.inventoryItem.findFirst({
      where: { userId: user.id, imageStorageKey: storageKey },
      select: { imageMimeType: true },
    });

    if (!item?.imageMimeType || !isSupportedImageMimeType(item.imageMimeType)) {
      return new Response("Not found", { status: 404 });
    }

    const image = await readStoredImage(storageKey);
    return new Response(new Uint8Array(image), {
      headers: {
        "Content-Type": item.imageMimeType,
        "Content-Length": String(image.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
