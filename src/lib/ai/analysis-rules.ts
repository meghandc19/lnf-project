import { z } from "zod";

export const DEFAULT_AUTO_APPROVE_THRESHOLD = 80;
export const MIN_AUTO_APPROVE_THRESHOLD = 50;
export const MAX_AUTO_APPROVE_THRESHOLD = 100;

export function clampAutoApproveThreshold(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_AUTO_APPROVE_THRESHOLD;
  return Math.round(Math.max(MIN_AUTO_APPROVE_THRESHOLD, Math.min(MAX_AUTO_APPROVE_THRESHOLD, num)));
}

export const aiReportAnalysisSchema = z.object({
  riskLevel: z.enum(["LOOKS_OK", "NEEDS_REVIEW", "SUSPICIOUS"]),
  recommendation: z.enum(["RECOMMEND_APPROVE", "NEEDS_HUMAN_REVIEW", "HIGH_RISK"]),
  safetyConfidence: z.number().min(0).max(100),
  decisionReason: z.string().max(320),
  textAnalysis: z.string().max(500),
  imageAnalysis: z.string().max(500),
  consistencyStatus: z.enum(["CONSISTENT", "MISMATCH", "NO_IMAGES", "UNCLEAR"]),
  aiGeneratedImageConcern: z.enum(["NONE", "POSSIBLE_AI_GENERATED"]),
  containsPeopleConcern: z.enum(["NONE", "INCIDENTAL_BACKGROUND", "PRIMARILY_PEOPLE"]),
  sensitiveDocumentConcern: z.enum(["NONE", "POSSIBLE_ID_OR_SENSITIVE_DOC"]),
  inappropriateContentConcern: z.enum(["NONE", "INAPPROPRIATE_OR_EXPLICIT"]),
  warnings: z.array(z.string().max(220)).max(6),
});

export type AiReportAnalysisPayload = z.infer<typeof aiReportAnalysisSchema>;

export const aiMessageAnalysisSchema = z.object({
  riskLevel: z.enum(["LOOKS_OK", "NEEDS_REVIEW", "SUSPICIOUS"]),
  summary: z.string().max(320),
  warnings: z.array(z.string().max(220)).max(5),
  categories: z.array(z.enum(["SPAM", "HARASSMENT", "SUSPICIOUS_LINK", "SCAM", "ABUSIVE", "MISLEADING"])).max(5),
});

export type AiMessageAnalysisPayload = z.infer<typeof aiMessageAnalysisSchema>;

export const aiProfilePhotoAnalysisSchema = z.object({
  riskLevel: z.enum(["LOOKS_OK", "NEEDS_REVIEW", "SUSPICIOUS"]),
  imageAnalysis: z.string().max(400),
  aiGeneratedImageConcern: z.enum(["NONE", "POSSIBLE_AI_GENERATED"]),
  sensitiveDocumentConcern: z.enum(["NONE", "POSSIBLE_ID_OR_SENSITIVE_DOC"]),
  inappropriateContentConcern: z.enum(["NONE", "INAPPROPRIATE_OR_EXPLICIT"]),
  warnings: z.array(z.string().max(220)).max(5),
});

export type AiProfilePhotoAnalysisPayload = z.infer<typeof aiProfilePhotoAnalysisSchema>;

export type CandidateMatchSummary = {
  id: string;
  type: "LOST" | "FOUND";
  title: string;
  location: string;
  score: number;
  relation: "DUPLICATE" | "POTENTIAL_MATCH";
};

export function detectDeterministicReportSafetySignals(input: {
  title: string;
  description: string;
  location: string;
}): { warnings: string[]; prohibited: boolean } {
  const combined = `${input.title} ${input.description} ${input.location}`.trim();
  const base = detectDeterministicMessageSignals(combined);
  const warnings = new Set(base.warnings);
  let prohibited = base.categories.includes("SCAM") || base.categories.includes("SUSPICIOUS_LINK");

  if (/\b(gun|firearm|pistol|rifle|explosive|bomb|grenade|narcotic|cocaine|heroin|meth|porn|nude|nsfw|escort)\b/i.test(combined)) {
    warnings.add("Report text contains potentially prohibited or unsafe terms requiring human review.");
    prohibited = true;
  }

  return {
    warnings: Array.from(warnings),
    prohibited,
  };
}

export function normalizeReportAnalysis(
  raw: AiReportAnalysisPayload,
  candidates: CandidateMatchSummary[],
  textSignals?: { warnings: string[]; prohibited: boolean },
): {
  riskLevel: "LOOKS_OK" | "NEEDS_REVIEW" | "SUSPICIOUS";
  recommendation: "RECOMMEND_APPROVE" | "NEEDS_HUMAN_REVIEW" | "HIGH_RISK";
  confidenceScore: number;
  decisionReason: string;
  summary: string;
  textAnalysis: string;
  imageAnalysis: string;
  descriptionMatch: boolean | null;
  aiGeneratedSuspected: boolean;
  inappropriateSuspected: boolean;
  identityDocSuspected: boolean;
  indicators: {
    warnings: string[];
    consistencyStatus: string;
    containsPeopleConcern: string;
    duplicateCount: number;
    potentialMatchCount: number;
  };
} {
  const warnings = new Set(raw.warnings.map((w) => w.trim()).filter(Boolean));
  let riskLevel = raw.riskLevel;
  let recommendation = raw.recommendation;
  let confidenceScore = Math.round(Math.max(0, Math.min(100, raw.safetyConfidence)));

  if (raw.consistencyStatus === "MISMATCH") {
    warnings.add("Uploaded photo does not clearly match the item description. Human review recommended.");
    if (riskLevel === "LOOKS_OK") riskLevel = "NEEDS_REVIEW";
    confidenceScore = Math.min(confidenceScore, 45);
  }
  if (raw.containsPeopleConcern === "PRIMARILY_PEOPLE") {
    warnings.add("Image appears to focus primarily on people/faces rather than the lost or found item.");
    if (riskLevel === "LOOKS_OK") riskLevel = "NEEDS_REVIEW";
    confidenceScore = Math.min(confidenceScore, 49);
  }
  const identityDocSuspected = raw.sensitiveDocumentConcern === "POSSIBLE_ID_OR_SENSITIVE_DOC";
  if (identityDocSuspected) {
    warnings.add("Image or text may depict an ID card, Aadhaar, PAN, passport, bank card, or sensitive personal document.");
    if (riskLevel === "LOOKS_OK") riskLevel = "NEEDS_REVIEW";
    confidenceScore = Math.min(confidenceScore, 45);
  }
  const inappropriateSuspected = raw.inappropriateContentConcern === "INAPPROPRIATE_OR_EXPLICIT" || Boolean(textSignals?.prohibited);
  if (inappropriateSuspected) {
    warnings.add("Potential inappropriate, offensive, or unsafe content detected. Human review required.");
    riskLevel = "SUSPICIOUS";
    recommendation = "HIGH_RISK";
    confidenceScore = Math.min(confidenceScore, 20);
  }
  const aiGeneratedSuspected = raw.aiGeneratedImageConcern === "POSSIBLE_AI_GENERATED";
  if (aiGeneratedSuspected) {
    warnings.add("Uncertain: uploaded image shows traits that may be AI-generated or synthetic. Please verify carefully before approving.");
    if (riskLevel === "LOOKS_OK") riskLevel = "NEEDS_REVIEW";
    confidenceScore = Math.min(confidenceScore, 45);
  }
  if (textSignals?.warnings.length) {
    for (const warning of textSignals.warnings) warnings.add(warning);
    if (riskLevel === "LOOKS_OK") riskLevel = "NEEDS_REVIEW";
    confidenceScore = Math.min(confidenceScore, 40);
  }

  const duplicateCount = candidates.filter((c) => c.relation === "DUPLICATE").length;
  const potentialMatchCount = candidates.filter((c) => c.relation === "POTENTIAL_MATCH").length;

  if (duplicateCount > 0) {
    warnings.add(
      `Found ${duplicateCount} similar active ${duplicateCount === 1 ? "report" : "reports"} that may be a duplicate.`,
    );
    if (riskLevel === "LOOKS_OK") riskLevel = "NEEDS_REVIEW";
    confidenceScore = Math.min(confidenceScore, 49);
  }

  if (riskLevel === "SUSPICIOUS" && recommendation === "RECOMMEND_APPROVE") {
    recommendation = "HIGH_RISK";
  } else if (riskLevel === "NEEDS_REVIEW" && recommendation === "RECOMMEND_APPROVE") {
    recommendation = "NEEDS_HUMAN_REVIEW";
  }

  const warningList = Array.from(warnings).slice(0, 8);
  const summary =
    recommendation === "RECOMMEND_APPROVE" && riskLevel === "LOOKS_OK"
      ? "Text and attached evidence look consistent with a genuine REVOK item report."
      : warningList[0] ?? raw.textAnalysis.trim();

  const descriptionMatch =
    raw.consistencyStatus === "CONSISTENT"
      ? true
      : raw.consistencyStatus === "MISMATCH"
        ? false
        : null;

  const decisionReason = (raw.decisionReason.trim() || summary).slice(0, 320);

  return {
    riskLevel,
    recommendation,
    confidenceScore,
    decisionReason,
    summary: summary.slice(0, 480),
    textAnalysis: raw.textAnalysis.trim().slice(0, 500),
    imageAnalysis: raw.imageAnalysis.trim().slice(0, 500),
    descriptionMatch,
    aiGeneratedSuspected,
    inappropriateSuspected,
    identityDocSuspected,
    indicators: {
      warnings: warningList,
      consistencyStatus: raw.consistencyStatus,
      containsPeopleConcern: raw.containsPeopleConcern,
      duplicateCount,
      potentialMatchCount,
    },
  };
}

export function evaluateAutoApproval(params: {
  aiStatus: "COMPLETED" | "FAILED" | "QUOTA_EXHAUSTED";
  normalized: ReturnType<typeof normalizeReportAnalysis>;
  threshold: number;
}): { approve: boolean; reason: string } {
  const effectiveThreshold = clampAutoApproveThreshold(params.threshold);
  if (params.aiStatus !== "COMPLETED") {
    return { approve: false, reason: "AI analysis did not complete; queued for admin review." };
  }
  const { normalized } = params;
  if (
    normalized.inappropriateSuspected ||
    normalized.identityDocSuspected ||
    normalized.aiGeneratedSuspected ||
    normalized.riskLevel !== "LOOKS_OK" ||
    normalized.recommendation !== "RECOMMEND_APPROVE" ||
    normalized.descriptionMatch === false ||
    normalized.indicators.duplicateCount > 0 ||
    normalized.indicators.warnings.length > 0
  ) {
    return {
      approve: false,
      reason: normalized.indicators.warnings[0] ?? "Safety or duplicate concerns require human admin review.",
    };
  }
  if (normalized.confidenceScore < effectiveThreshold) {
    return {
      approve: false,
      reason: `Confidence ${normalized.confidenceScore}% is below the ${effectiveThreshold}% auto-approval threshold.`,
    };
  }
  return {
    approve: true,
    reason: `Safe content verified (${normalized.confidenceScore}% >= ${effectiveThreshold}% threshold).`,
  };
}

export function detectDeterministicMessageSignals(body: string): {
  warnings: string[];
  categories: Array<"SPAM" | "HARASSMENT" | "SUSPICIOUS_LINK" | "SCAM" | "ABUSIVE" | "MISLEADING">;
} {
  const trimmed = body.trim();
  const warnings = new Set<string>();
  const categories = new Set<"SPAM" | "HARASSMENT" | "SUSPICIOUS_LINK" | "SCAM" | "ABUSIVE" | "MISLEADING">();

  if (/(https?:\/\/|www\.|bit\.ly|tinyurl\.com|t\.me\/|wa\.me\/)/i.test(trimmed)) {
    warnings.add("Message contains an external URL or messaging link.");
    categories.add("SUSPICIOUS_LINK");
  }
  if (/\b(upi|paytm|gpay|phonepe|send money|transfer rs|pay ₹|fee|reward money|crypto|otp|password|bank account|cvv)\b/i.test(trimmed)) {
    warnings.add("Message mentions payment, money transfer, OTP, or credential terms that could indicate a scam.");
    categories.add("SCAM");
  }
  if (/(.)\1{9,}/.test(trimmed) || (trimmed.length >= 24 && trimmed === trimmed.toUpperCase() && /[A-Z]{12,}/.test(trimmed))) {
    warnings.add("Message contains repetitive characters or aggressive all-caps formatting.");
    categories.add("SPAM");
  }

  return {
    warnings: Array.from(warnings),
    categories: Array.from(categories),
  };
}
