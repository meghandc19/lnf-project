import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { synthesizeZoroSpeech } from "@/lib/ai/tts";
import { getAuthenticatedUser } from "@/lib/auth/guards";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const runtime = "nodejs";

const speakSchema = z.object({
  text: z.string().trim().min(1).max(400),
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
    const rateKey = user ? hashRateLimitKey("zoro-speak", user.id) : hashRateLimitKey("zoro-speak-anon", ip);
    const limit = checkRateLimit(rateKey, user ? 25 : 12, 15 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const parsed = speakSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ message: "Provide concise text for speech." }, { status: 400 });
    }

    const result = await synthesizeZoroSpeech(parsed.data.text);
    if (!result.ok) {
      return Response.json(
        { ok: false, fallbackToBrowser: true, reason: result.reason },
        { status: 200 },
      );
    }

    return Response.json({
      ok: true,
      mimeType: result.mimeType,
      audioBase64: result.audioBase64,
      voiceLabel: `Gemini Natural Male (${result.voiceName} · en-IN)`,
      modelUsed: result.modelUsed,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
