export type BrowserVoiceLike = {
  name: string;
  lang: string;
  localService?: boolean;
  default?: boolean;
};

export type VoiceSelectionResult<T extends BrowserVoiceLike = BrowserVoiceLike> = {
  voice: T | null;
  index: number;
  quality: "natural-indian" | "natural-english" | "standard-indian" | "standard-english" | "none";
  isNaturalIndianMale: boolean;
  label: string;
};

const FEMALE_VOICE_HINTS =
  /\b(zira|heera|kalpana|neerja|priya|kavya|swara|aditi|raveena|veena|lekha|samantha|victoria|karen|moira|tessa|fiona|serena|aria|jenny|michelle|sonia|libby|natasha|female|woman|girl)\b/i;

const ROBOTIC_NOVELTY_HINTS =
  /\b(espeak|mbrola|festival|zarvox|trinoids|bubbles|bells|boing|albert|bad news|good news|whisper|hysterical|pipe organ)\b/i;

const NEURAL_QUALITY_HINTS = /\b(natural|online|neural|enhanced|premium|wavenet|studio)\b/i;

const MALE_VOICE_HINTS =
  /\b(prabhat|rishi|arjun|ravi|kabir|neil|hemant|ryan|guy|brian|andrew|davis|daniel|liam|william|james|george|arthur|oliver|thomas|mark|david|male|man)\b/i;

const LEGACY_SAPI_HINTS = /\b(desktop|david|mark)\b/i;

export function selectBestBrowserVoice<T extends BrowserVoiceLike>(
  voices: readonly T[],
): VoiceSelectionResult<T> {
  if (!voices.length) {
    return {
      voice: null,
      index: -1,
      quality: "none",
      isNaturalIndianMale: false,
      label: "No browser speech voices",
    };
  }

  let bestIndex = -1;
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestMeta: {
    isIndian: boolean;
    isNatural: boolean;
    isExplicitMale: boolean;
  } = { isIndian: false, isNatural: false, isExplicitMale: false };

  for (let i = 0; i < voices.length; i += 1) {
    const v = voices[i];
    const lang = (v.lang || "").toLowerCase().replace("_", "-");
    const name = v.name || "";

    if (!lang.startsWith("en")) continue;
    if (ROBOTIC_NOVELTY_HINTS.test(name)) continue;

    const isFemale = FEMALE_VOICE_HINTS.test(name);
    if (isFemale) continue;

    const isIndian = lang === "en-in" || /\bindia\b/i.test(name);
    const isNatural = NEURAL_QUALITY_HINTS.test(name) || (v.localService === false && /\bgoogle\b/i.test(name));
    const isExplicitMale = MALE_VOICE_HINTS.test(name);
    const isLegacySapi = LEGACY_SAPI_HINTS.test(name) && !isNatural;

    let score = 0;
    if (isIndian) score += 70;
    else if (lang === "en-gb" || lang === "en-au" || lang === "en-ie") score += 28;
    else score += 20;

    if (isNatural) score += 55;
    if (isExplicitMale) score += 32;
    if (v.localService === false) score += 10;
    if (isLegacySapi) score -= 24;
    if (/\bprabhat\b|\brishi\b|\barjun\b/i.test(name)) score += 20;

    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
      bestMeta = { isIndian, isNatural, isExplicitMale };
    }
  }

  if (bestIndex < 0) {
    return {
      voice: null,
      index: -1,
      quality: "none",
      isNaturalIndianMale: false,
      label: "No English male browser voice",
    };
  }

  const chosen = voices[bestIndex];
  const isNaturalIndianMale =
    bestMeta.isIndian &&
    bestMeta.isNatural &&
    (bestMeta.isExplicitMale || !FEMALE_VOICE_HINTS.test(chosen.name));

  const quality: VoiceSelectionResult["quality"] = bestMeta.isIndian
    ? bestMeta.isNatural
      ? "natural-indian"
      : "standard-indian"
    : bestMeta.isNatural
      ? "natural-english"
      : "standard-english";

  return {
    voice: chosen,
    index: bestIndex,
    quality,
    isNaturalIndianMale,
    label: chosen.name,
  };
}

export function formatTextForSpeech(rawText: string, maxChars = 240): string {
  let clean = rawText
    // Strip markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    // Strip inline code/markdown/decorative symbols first so wrapped paths expose cleanly
    .replace(/[`*_~#>]+/g, "")
    .replace(/[→←↑↓✦📦🔎🎙🔊🔇✕↺•·]/g, " ")
    // Strip raw URLs and internal paths like /items/found/abc
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/(?:^|\s)\/(?:items|dashboard|admin|handover|profile|report|login|register|claims|how-it-works|about)(?:\/[^\s,.!?;:]*)?/gi, " ")
    // Normalize @username or punctuation spacing
    .replace(/(?:^|\s)@([a-zA-Z0-9_]+)/g, " $1")
    .replace(/\s*—\s*/g, ", ")
    .replace(/\s*&\s*/g, " and ")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean) return "";

  if (clean.length <= maxChars) return clean;

  // Prefer natural sentence boundaries within maxChars so speech never cuts off mid-word
  const clipped = clean.slice(0, maxChars);
  const lastStop = Math.max(clipped.lastIndexOf(". "), clipped.lastIndexOf("! "), clipped.lastIndexOf("? "));
  if (lastStop >= 48) {
    return clipped.slice(0, lastStop + 1).trim();
  }
  const lastComma = clipped.lastIndexOf(", ");
  if (lastComma >= 60) {
    return `${clipped.slice(0, lastComma).trim()}.`;
  }
  const lastSpace = clipped.lastIndexOf(" ");
  clean = (lastSpace >= 40 ? clipped.slice(0, lastSpace) : clipped).trim();
  return /[.!?]$/.test(clean) ? clean : `${clean}.`;
}

export function splitIntoSpeechChunks(spokenText: string): string[] {
  const sentences = spokenText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences.length > 0 ? sentences : spokenText ? [spokenText] : [];
}
