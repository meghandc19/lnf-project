import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { getAuthenticatedUser } from "@/lib/auth/guards";
import { handleZoroChat } from "@/lib/ai/zoro";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const runtime = "nodejs";

const chatSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "zoro"]),
        text: z.string().max(1200),
      }),
    )
    .max(8)
    .optional(),
  existingDraft: z
    .object({
      type: z.enum(["LOST", "FOUND"]),
      title: z.string().max(100).nullable().optional(),
      category: z.string().max(60).nullable().optional(),
      color: z.string().max(80).nullable().optional(),
      brand: z.string().max(100).nullable().optional(),
      description: z.string().max(2000).nullable().optional(),
      location: z.string().max(180).nullable().optional(),
      occurredAtLocal: z.string().max(32).nullable().optional(),
      occurredAtApproximate: z.boolean().optional(),
      custodyStatus: z.enum(["WITH_FINDER", "HANDOVER_PENDING"]).nullable().optional(),
      privateDetails: z.string().max(1000).nullable().optional(),
    })
    .nullable()
    .optional(),
}).strict();

export async function POST(request: Request) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "This request is not allowed." }, { status: 403 });
    }

    const user = await getAuthenticatedUser();
    if (user && (user.status === "BANNED" || user.status === "DELETED")) {
      return Response.json({ message: "Account access is unavailable." }, { status: 403 });
    }

    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "visitor";
    const rateKey = user ? hashRateLimitKey("zoro-chat", user.id) : hashRateLimitKey("zoro-chat-anon", ip);
    const limit = checkRateLimit(rateKey, user ? 45 : 20, 15 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const parsed = chatSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ message: "Enter a message between 1 and 1,000 characters." }, { status: 400 });
    }

    const result = await handleZoroChat({
      message: parsed.data.message,
      history: parsed.data.history,
      existingDraft: parsed.data.existingDraft ?? null,
      user: user
        ? {
            id: user.id,
            role: user.role,
            status: user.status,
            phoneNumberVerified: user.phoneNumberVerified,
          }
        : null,
    });

    return Response.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
