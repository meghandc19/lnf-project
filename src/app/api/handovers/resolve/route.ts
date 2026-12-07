import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { requirePhoneVerified } from "@/lib/auth/guards";
import { resolveHandoverCredential } from "@/lib/handovers/acceptance";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const runtime = "nodejs";

const resolveSchema = z.union([
  z.object({ qrToken: z.string().trim().min(16).max(160) }).strict(),
  z.object({
    handoverId: z.string().trim().min(1).max(128),
    backupCode: z.string().trim().regex(/^\d{4}$/, "Enter the 4-digit handover code."),
  }).strict(),
]);

export async function POST(request: Request) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This request is not allowed." }, { status: 403 });
    }
    const user = await requirePhoneVerified();
    if (user.role !== "REVOK_STEWARD") {
      return Response.json({ message: "Custodian access is required." }, { status: 403 });
    }

    const limit = checkRateLimit(hashRateLimitKey("handover-resolve", user.id), 20, 15 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const parsed = resolveSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ message: "Provide a valid QR credential or 4-digit handover code." }, { status: 400 });
    }

    const now = new Date();
    const handoverSelect = {
      id: true,
      stewardId: true,
      status: true,
      custodyLocationSnapshot: true,
      backupCodeHash: true,
      credentialsExpiresAt: true,
      credentialsUsedAt: true,
      codeAttempts: true,
      foundItem: {
        select: {
          id: true,
          title: true,
          description: true,
          location: true,
          foundAt: true,
          createdAt: true,
          category: { select: { name: true } },
          images: { take: 1, select: { url: true } },
        },
      },
      finder: { select: { name: true, username: true, phoneNumber: true } },
    } as const;

    const store = {
      findByQrHashForSteward: (qrTokenHash: string, stewardId: string) =>
        prisma.handoverRequest.findFirst({ where: { qrTokenHash, stewardId }, select: handoverSelect }),
      findByIdForSteward: (handoverId: string, stewardId: string) =>
        prisma.handoverRequest.findFirst({ where: { id: handoverId, stewardId }, select: handoverSelect }),
      recordFailedCodeAttempt: async (handoverId: string, nextAttempts: number, lockedAt: Date | null) => {
        await prisma.handoverRequest.update({
          where: { id: handoverId },
          data: {
            codeAttempts: nextAttempts,
            ...(lockedAt ? { codeLockedAt: lockedAt } : {}),
          },
        });
      },
    };

    const result = await resolveHandoverCredential(
      store,
      "qrToken" in parsed.data
        ? { custodianId: user.id, qrToken: parsed.data.qrToken, now }
        : { custodianId: user.id, handoverId: parsed.data.handoverId, backupCode: parsed.data.backupCode, now },
    );

    if (!result.ok) {
      return Response.json({ message: result.message }, { status: result.status });
    }

    return Response.json({ ok: true, handover: result.handover });
  } catch (error) {
    return handleApiError(error);
  }
}
