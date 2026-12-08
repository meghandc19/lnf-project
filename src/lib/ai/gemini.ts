import { z } from "zod";

export const GEMINI_PRIMARY_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_FALLBACK_MODEL = "gemini-3.5-flash";
export const MAX_GEMINI_IMAGE_BYTES = 1500 * 1024;

export type GeminiInlineImage = {
  mimeType: string;
  base64Data: string;
};

export type GeminiCallErrorReason =
  | "unconfigured"
  | "quota_exhausted"
  | "timeout"
  | "provider_error"
  | "invalid_response";

export type GeminiCallResult<T> =
  | { ok: true; data: T; modelUsed: string }
  | { ok: false; reason: GeminiCallErrorReason; message: string; statusCode?: number };

export function sanitizeUntrustedText(value: string | null | undefined, maxLength = 2000): string {
  return (value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/<\/?untrusted[^>]*>/gi, "")
    .trim()
    .slice(0, maxLength);
}

export function wrapUntrustedBlock(label: string, value: string | null | undefined, maxLength = 2000): string {
  const clean = sanitizeUntrustedText(value, maxLength);
  return `<untrusted field="${label}">${clean}</untrusted>`;
}

export function extractJsonObjectText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1]?.trim();
  if (fenced && fenced.startsWith("{") && fenced.endsWith("}")) return fenced;
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

async function postGenerateContent(
  apiKey: string,
  model: string,
  systemInstruction: string,
  parts: GeminiPart[],
  timeoutMs: number,
  maxOutputTokens: number,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemInstruction }],
          },
          contents: [{ role: "user", parts }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.2,
            maxOutputTokens,
          },
        }),
        signal: controller.signal,
      },
    );
    const body = await response.json().catch(() => null);
    return { response, body };
  } finally {
    clearTimeout(timer);
  }
}

export async function callGeminiJson<T>(options: {
  systemInstruction: string;
  promptText: string;
  images?: GeminiInlineImage[];
  schema: z.ZodType<T>;
  timeoutMs?: number;
  maxOutputTokens?: number;
  fetchImpl?: typeof postGenerateContent;
}): Promise<GeminiCallResult<T>> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      reason: "unconfigured",
      message: "ZORO AI is not configured on this server.",
    };
  }

  const parts: GeminiPart[] = [{ text: options.promptText }];
  for (const img of options.images ?? []) {
    if (!img.base64Data || Buffer.byteLength(img.base64Data, "base64") > MAX_GEMINI_IMAGE_BYTES) continue;
    parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64Data } });
  }

  const timeoutMs = options.timeoutMs ?? 14000;
  const maxOutputTokens = options.maxOutputTokens ?? 900;
  const caller = options.fetchImpl ?? postGenerateContent;
  const modelsToTry = [GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL];

  for (let i = 0; i < modelsToTry.length; i += 1) {
    const model = modelsToTry[i];
    try {
      const { response, body } = await caller(
        apiKey,
        model,
        options.systemInstruction,
        parts,
        timeoutMs,
        maxOutputTokens,
      );

      if (response.status === 429 || body?.error?.status === "RESOURCE_EXHAUSTED") {
        return {
          ok: false,
          reason: "quota_exhausted",
          statusCode: 429,
          message: "ZORO's free AI quota is temporarily exhausted. Ordinary REVOK search, reporting, and account tools still work normally.",
        };
      }

      if (!response.ok) {
        const retryable =
          response.status === 404 ||
          response.status === 500 ||
          response.status === 502 ||
          response.status === 503 ||
          response.status === 504;
        if (retryable && i < modelsToTry.length - 1) continue;
        return {
          ok: false,
          reason: "provider_error",
          statusCode: response.status,
          message: "ZORO AI could not process this request right now.",
        };
      }

      const rawText =
        body?.candidates?.[0]?.content?.parts
          ?.map((part: { text?: string }) => part?.text ?? "")
          .join("\n")
          .trim() ?? "";

      if (!rawText) {
        return {
          ok: false,
          reason: "invalid_response",
          message: "ZORO returned an empty response.",
        };
      }

      const jsonText = extractJsonObjectText(rawText);
      const parsedJson = JSON.parse(jsonText);
      const validated = options.schema.safeParse(parsedJson);
      if (!validated.success) {
        return {
          ok: false,
          reason: "invalid_response",
          message: "ZORO returned a malformed structure.",
        };
      }

      return { ok: true, data: validated.data, modelUsed: model };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        if (i < modelsToTry.length - 1) continue;
        return {
          ok: false,
          reason: "timeout",
          message: "ZORO took too long to respond. Please try again or use REVOK's standard form.",
        };
      }
      if (i < modelsToTry.length - 1) continue;
      return {
        ok: false,
        reason: "provider_error",
        message: "ZORO encountered a temporary connection issue.",
      };
    }
  }

  return {
    ok: false,
    reason: "provider_error",
    message: "ZORO is temporarily unavailable.",
  };
}
