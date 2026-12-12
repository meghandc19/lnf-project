import { z } from "zod";

export const RETURN_PROGRESS_STEPS = [
  "Request submitted",
  "Return approved",
  "Collection details shared",
  "Item handed over",
  "Receipt confirmed",
] as const;

export type ReturnProgressStage = 1 | 2 | 3 | 4 | 5;

export function getReturnProgressStage(input: {
  status: string;
  approvedAt?: Date | string | null;
  collectionSharedAt?: Date | string | null;
  collectionLocation?: string | null;
  handedOverAt?: Date | string | null;
  receivedAt?: Date | string | null;
  recoveredAt?: Date | string | null;
}): ReturnProgressStage {
  const status = input.status.toUpperCase();
  if (status === "RECOVERED" || input.recoveredAt || (input.handedOverAt && input.receivedAt)) {
    return 5;
  }
  if (input.handedOverAt) {
    return 4;
  }
  if (input.collectionSharedAt || input.collectionLocation?.trim()) {
    return 3;
  }
  if (status === "APPROVED" || input.approvedAt) {
    return 2;
  }
  return 1;
}

export function getReturnStatusSummary(input: {
  status: string;
  collectionSharedAt?: Date | string | null;
  collectionLocation?: string | null;
  handedOverAt?: Date | string | null;
  receivedAt?: Date | string | null;
}): string {
  const status = input.status.toUpperCase();
  if (status === "RECOVERED") return "Return completed";
  if (status === "REJECTED") return "Declined";
  if (status === "CANCELLED") return "Cancelled";
  if (status === "APPROVED") {
    if (input.handedOverAt && !input.receivedAt) return "Handed over · awaiting receipt";
    if (!input.handedOverAt && input.receivedAt) return "Receipt noted · awaiting handover";
    if (input.collectionSharedAt || input.collectionLocation?.trim()) return "Collection details shared";
    return "Return approved";
  }
  return "Request submitted";
}

export const createReturnRequestSchema = z
  .object({
    foundItemId: z.string().trim().min(1).max(128).optional(),
    lostItemId: z.string().trim().min(1).max(128).optional(),
    itemType: z.enum(["LOST", "FOUND"]).optional(),
    itemId: z.string().trim().min(1).max(128).optional(),
    message: z.string().trim().min(10).max(1500),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasFound = Boolean(data.foundItemId);
    const hasLost = Boolean(data.lostItemId);
    const hasPair = Boolean(data.itemType && data.itemId);
    if (!hasFound && !hasLost && !hasPair) {
      ctx.addIssue({
        code: "custom",
        path: ["itemId"],
        message: "Specify which Lost or Found report this return request is for.",
      });
    }
  });

export const returnActionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("approve"),
      collectionLocation: z.string().trim().min(3).max(180).optional(),
      collectionInstructions: z.string().trim().max(500).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("share_collection"),
      collectionLocation: z.string().trim().min(3).max(180),
      collectionInstructions: z.string().trim().max(500).optional(),
    })
    .strict(),
  z.object({ action: z.literal("confirm_handover") }).strict(),
  z.object({ action: z.literal("confirm_receipt") }).strict(),
  z.object({ action: z.literal("decline") }).strict(),
  z.object({ action: z.literal("withdraw") }).strict(),
]);

export function resolveReturnTarget(input: z.infer<typeof createReturnRequestSchema>): {
  type: "LOST" | "FOUND";
  id: string;
} {
  if (input.itemType && input.itemId) {
    return { type: input.itemType, id: input.itemId };
  }
  if (input.lostItemId) {
    return { type: "LOST", id: input.lostItemId };
  }
  return { type: "FOUND", id: input.foundItemId! };
}
