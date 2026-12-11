export const MAX_LOST_PHOTOS = 2;
export const MAX_FOUND_PHOTOS = 2;
export const MAX_LOST_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_FOUND_IMAGE_BYTES = 4 * 1024 * 1024;

export const ACCEPTED_REPORT_IMAGE_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/bmp",
  "image/heic",
  "image/heif",
] as const;

export const ACCEPTED_REPORT_IMAGE_EXTENSIONS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".avif",
  ".bmp",
  ".heic",
  ".heif",
] as const;

export function isSupportedReportImageFile(
  file: { name: string; type: string; size: number },
  kind: "LOST" | "FOUND",
): boolean {
  const dotIndex = file.name.lastIndexOf(".");
  const extension = dotIndex >= 0 ? file.name.slice(dotIndex).toLowerCase() : "";
  const typeMatch = (ACCEPTED_REPORT_IMAGE_TYPES as readonly string[]).includes(file.type.toLowerCase());
  const extMatch = (ACCEPTED_REPORT_IMAGE_EXTENSIONS as readonly string[]).includes(extension);
  if (!typeMatch && !extMatch) return false;
  if (file.size <= 0) return false;
  return kind === "LOST" ? file.size <= MAX_LOST_IMAGE_BYTES : file.size < MAX_FOUND_IMAGE_BYTES;
}

export function planReportPhotoAdditions<T extends { name: string; type: string; size: number }>(
  existingCount: number,
  incoming: readonly T[],
  kind: "LOST" | "FOUND",
): { accepted: T[]; warning: string } {
  const maxImages = kind === "LOST" ? MAX_LOST_PHOTOS : MAX_FOUND_PHOTOS;
  const valid = incoming.filter((file) => isSupportedReportImageFile(file, kind));
  const slots = Math.max(0, maxImages - existingCount);
  const accepted = valid.slice(0, slots);
  const invalidCount = incoming.length - valid.length;
  const overflowCount = valid.length - accepted.length;

  const warnings = [
    invalidCount > 0
      ? kind === "LOST"
        ? "Choose a supported, non-empty image that is 3 MB or smaller."
        : "Use supported image photos that are smaller than 4 MB each."
      : "",
    overflowCount > 0
      ? kind === "LOST"
        ? "You can upload up to 2 photos for a lost report."
        : "You can upload up to 2 photos for a found report."
      : "",
  ].filter(Boolean);

  return { accepted, warning: warnings.join(" ") };
}

export function removeReportPhotoById<T extends { id: string }>(
  items: readonly T[],
  idToRemove: string,
): T[] {
  return items.filter((item) => item.id !== idToRemove);
}
