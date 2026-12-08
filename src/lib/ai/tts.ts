import { sanitizeUntrustedText } from "./gemini";
import { formatTextForSpeech } from "./speech-utils";

export const GEMINI_TTS_PRIMARY_MODEL = "gemini-3.8-flash-lite-tts";
export const GEMINI_TTS_FALLBACK_MODEL = "gemini-3.8-flash-tts";
export const GEMINI_TTS_VOICE_NAME = "Orus";

export type ZoroTtsResult =
  | {
      ok: true;
      mimeType: string;
      audioBase64: string;
      modelUsed: string;
      voiceName: string;
      spokenText: string;
    }
  | {
      ok: false;
      reason: "unconfigured" | "quota_exhausted" | "timeout" | "provider_error" | "empty";
      statusCode?: number;
    };

export function wrapPcm16AsWavBase64(pcmBase64: string, sampleRate = 24000, channels = 1): string {
  const pcmBuffer = Buffer.from(pcmBase64, "base64");
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(pcmBuffer.length, 40);

  return Buffer.concat([header, pcmBuffer]).toString("base64");
}

function parseSampleRate(mimeType: string): number {
  const match = mimeType.match(/rate=(\d+)/i);
  const parsed = match ? Number(match[1]) : 24000;
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 48000 ? parsed : 24000;
}

export async function synthesizeZoroSpeech(rawText: string): Promise<ZoroTtsResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, reason: "unconfigured" };
  }

  const spokenText = formatTextForSpeech(sanitizeUntrustedText(rawText, 400), 240);
  if (!spokenText) {
    return { ok: false, reason: "empty" };
  }

  const prompt = `Read this line aloud in a warm, friendly, relaxed conversational Indian English male voice with natural pacing and brief natural pauses between sentences. Read only the words below, without adding anything else: "${spokenText}"`;

  const models = [GEMINI_TTS_PRIMARY_MODEL, GEMINI_TTS_FALLBACK_MODEL];

  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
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
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: GEMINI_TTS_VOICE_NAME },
                },
              },
            },
          }),
          signal: controller.signal,
        },
      );

      const body = await response.json().catch(() => null);
      if (response.status === 429 || body?.error?.status === "RESOURCE_EXHAUSTED") {
        return { ok: false, reason: "quota_exhausted", statusCode: 429 };
      }

      if (!response.ok) {
        const retryable = response.status === 404 || response.status >= 500;
        if (retryable && i < models.length - 1) continue;
        return { ok: false, reason: "provider_error", statusCode: response.status };
      }

      const inlineData = body?.candidates?.[0]?.content?.parts?.[0]?.inlineData as
        | { mimeType?: string; data?: string }
        | undefined;
      if (!inlineData?.data) {
        if (i < models.length - 1) continue;
        return { ok: false, reason: "empty" };
      }

      const rawMime = (inlineData.mimeType ?? "audio/wav").toLowerCase();
      if (rawMime.includes("audio/l16") || rawMime.includes("pcm")) {
        return {
          ok: true,
          mimeType: "audio/wav",
          audioBase64: wrapPcm16AsWavBase64(inlineData.data, parseSampleRate(rawMime)),
          modelUsed: model,
          voiceName: GEMINI_TTS_VOICE_NAME,
          spokenText,
        };
      }

      return {
        ok: true,
        mimeType: rawMime.startsWith("audio/") ? rawMime : "audio/wav",
        audioBase64: inlineData.data,
        modelUsed: model,
        voiceName: GEMINI_TTS_VOICE_NAME,
        spokenText,
      };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        if (i < models.length - 1) continue;
        return { ok: false, reason: "timeout" };
      }
      if (i < models.length - 1) continue;
      return { ok: false, reason: "provider_error" };
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, reason: "provider_error" };
}
