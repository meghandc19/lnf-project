import { z } from "zod";
import { ITEM_CATEGORIES, LOST_ITEM_CATEGORIES } from "../items/categories";
import { normalizeSearchText, searchRelevance, searchTokenVariants } from "../items/matching";
import { prisma } from "../prisma";
import { callGeminiJson, wrapUntrustedBlock } from "./gemini";
import {
  buildReportHref,
  formatIstNow,
  isClearlyOffTopic,
  REVOK_SYSTEM_KNOWLEDGE,
  resolveRelativeDateIst,
  ZORO_OFF_TOPIC_REPLY,
} from "./zoro-knowledge";

export { buildReportHref };

export const ALLOWED_ZORO_ROUTES = new Set([
  "/",
  "/items",
  "/report/lost",
  "/report/found",
  "/dashboard",
  "/dashboard?view=lost",
  "/dashboard?view=found",
  "/dashboard/claims",
  "/handover",
  "/profile",
  "/how-it-works",
  "/about",
  "/login",
  "/register",
]);

export type ZoroReportDraft = {
  type: "LOST" | "FOUND";
  title?: string | null;
  category?: string | null;
  color?: string | null;
  brand?: string | null;
  description?: string | null;
  location?: string | null;
  occurredAtLocal?: string | null;
  occurredAtApproximate?: boolean;
  custodyStatus?: "WITH_FINDER" | "HANDOVER_PENDING" | null;
  privateDetails?: string | null;
};

export type ZoroSearchResultItem = {
  id: string;
  type: "FOUND" | "LOST";
  title: string;
  category: string;
  location: string;
  status: string;
  occurredAt: string;
  imageUrl: string | null;
};

export type ZoroResponsePayload = {
  ok: true;
  reply: string;
  intent: "search" | "report" | "revok_help" | "navigate" | "off_topic" | "clarify";
  matches: ZoroSearchResultItem[];
  navigation: Array<{ label: string; href: string }>;
  reportDraft: (ZoroReportDraft & { missingFields: string[]; readyToConfirm: boolean }) | null;
  modelUsed: string | null;
  aiUnavailable?: boolean;
};

const geminiTurnSchema = z.object({
  intent: z.enum(["search", "report", "revok_help", "navigate", "off_topic", "clarify"]),
  reply: z.string().min(1).max(1200),
  searchQuery: z.string().max(120).nullable().optional(),
  searchType: z.enum(["FOUND", "LOST"]).nullable().optional(),
  navigationPath: z.string().max(120).nullable().optional(),
  navigationLabel: z.string().max(60).nullable().optional(),
  reportDraft: z
    .object({
      type: z.enum(["LOST", "FOUND"]),
      title: z.string().max(100).nullable().optional(),
      category: z.string().max(60).nullable().optional(),
      color: z.string().max(80).nullable().optional(),
      brand: z.string().max(100).nullable().optional(),
      description: z.string().max(2000).nullable().optional(),
      location: z.string().max(180).nullable().optional(),
      occurredAtLocal: z.string().max(32).nullable().optional(),
      occurredAtApproximate: z.boolean().nullable().optional(),
      custodyStatus: z.enum(["WITH_FINDER", "HANDOVER_PENDING"]).nullable().optional(),
    })
    .nullable()
    .optional(),
});

export function getMissingReportFields(draft: ZoroReportDraft): string[] {
  const missing: string[] = [];
  if (!draft.title || draft.title.trim().length < 3) missing.push("item name");
  const validCategories: readonly string[] = draft.type === "LOST" ? LOST_ITEM_CATEGORIES : ITEM_CATEGORIES;
  if (!draft.category || !validCategories.includes(draft.category)) missing.push("category");
  if (draft.type === "LOST" && (!draft.color || draft.color.trim().length < 2)) missing.push("color");
  if (!draft.description || draft.description.trim().length < 10) missing.push("short description (10+ characters)");
  if (!draft.location || draft.location.trim().length < 3) missing.push(draft.type === "LOST" ? "last seen location" : "found location");
  if (!draft.occurredAtLocal || Number.isNaN(Date.parse(draft.occurredAtLocal))) {
    missing.push(draft.type === "LOST" ? "date/time lost" : "date/time found");
  }
  return missing;
}

export function sanitizeNavigationHref(rawPath: string | null | undefined, userRole: string | null): string | null {
  if (!rawPath) return null;
  const trimmed = rawPath.trim();
  if (trimmed === "/admin" && (userRole === "ADMIN" || userRole === "SUPER_ADMIN")) return "/admin";
  if (trimmed === "/items" || trimmed.startsWith("/items?")) return trimmed;
  if (ALLOWED_ZORO_ROUTES.has(trimmed)) return trimmed;
  return null;
}

export async function searchApprovedItems(
  query: string,
  type: "FOUND" | "LOST",
  limit = 3,
): Promise<ZoroSearchResultItem[]> {
  const normalized = normalizeSearchText(query);
  const stopWords = new Set(["lost", "found", "my", "the", "near", "at", "in", "on", "a", "an", "and", "yesterday", "today", "cannot", "find", "missing", "help", "report", "item"]);
  const tokens = normalized
    .split(" ")
    .filter((t) => t.length >= 2 && !stopWords.has(t))
    .slice(0, 6);
  const filters = tokens.map((token) => {
    const variants = searchTokenVariants(token);
    return {
      OR: variants.flatMap((v) => [
        { title: { contains: v, mode: "insensitive" as const } },
        { description: { contains: v, mode: "insensitive" as const } },
        { brand: { contains: v, mode: "insensitive" as const } },
        { color: { contains: v, mode: "insensitive" as const } },
        { location: { contains: v, mode: "insensitive" as const } },
        { category: { name: { contains: v, mode: "insensitive" as const } } },
      ]),
    };
  });

  const where = {
    deletedAt: null,
    status: "ACTIVE" as const,
    moderation: "APPROVED" as const,
    ...(filters.length ? { AND: filters } : {}),
  };

  const maxResults = Math.max(1, Math.min(3, limit));
  const rankingQuery = tokens.join(" ") || query;

  if (type === "FOUND") {
    const rows = await prisma.foundItem.findMany({
      where,
      orderBy: { foundAt: "desc" },
      take: 25,
      select: {
        id: true,
        title: true,
        brand: true,
        color: true,
        subcategory: true,
        description: true,
        location: true,
        status: true,
        foundAt: true,
        category: { select: { name: true } },
        images: { take: 1, select: { url: true } },
      },
    });
    const ranked = rankingQuery.trim()
      ? [...rows].sort(
          (a, b) =>
            searchRelevance(rankingQuery, [b.title, b.brand, b.color, b.category.name, b.description, b.subcategory, b.location]) -
            searchRelevance(rankingQuery, [a.title, a.brand, a.color, a.category.name, a.description, a.subcategory, a.location]),
        )
      : rows;
    return ranked.slice(0, maxResults).map((item) => ({
      id: item.id,
      type: "FOUND",
      title: item.title,
      category: item.category.name,
      location: item.location,
      status: item.status,
      occurredAt: item.foundAt.toISOString(),
      imageUrl: item.images[0]?.url ?? null,
    }));
  }

  const rows = await prisma.lostItem.findMany({
    where,
    orderBy: { lostAt: "desc" },
    take: 25,
    select: {
      id: true,
      title: true,
      brand: true,
      color: true,
      subcategory: true,
      description: true,
      location: true,
      status: true,
      lostAt: true,
      category: { select: { name: true } },
      images: { take: 1, select: { url: true } },
    },
  });
  const ranked = rankingQuery.trim()
    ? [...rows].sort(
        (a, b) =>
          searchRelevance(rankingQuery, [b.title, b.brand, b.color, b.category.name, b.description, b.subcategory, b.location]) -
          searchRelevance(rankingQuery, [a.title, a.brand, a.color, a.category.name, a.description, a.subcategory, a.location]),
      )
    : rows;
  return ranked.slice(0, maxResults).map((item) => ({
    id: item.id,
    type: "LOST",
    title: item.title,
    category: item.category.name,
    location: item.location,
    status: item.status,
    occurredAt: item.lostAt.toISOString(),
    imageUrl: item.images[0]?.url ?? null,
  }));
}

function deterministicHelpFallback(message: string, userRole: string | null): ZoroResponsePayload | null {
  const lower = message.toLowerCase();
  if (/\bsafe[\s-]?keeper\b|\bcustod|\bsteward\b|\bqr\b/.test(lower)) {
    return {
      ok: true,
      intent: "revok_help",
      reply:
        "A Safe-Keeper is a designated person (like library or office staff) assigned by an Admin to hold found belongings at a collection location. When a finder chooses 'Give it to a Safe-Keeper', REVOK generates a QR code and 4-digit backup code so the Safe-Keeper can confirm physical receipt in-app.",
      matches: [],
      navigation: [
        { label: "Report Found", href: "/report/found" },
        ...(userRole === "REVOK_STEWARD" ? [{ label: "Safe-Keeper Desk", href: "/handover" }] : []),
      ],
      reportDraft: null,
      modelUsed: null,
      aiUnavailable: true,
    };
  }
  if (/\bphone\b|\bmobile\b|\bnumber\b|\botp\b/.test(lower)) {
    return {
      ok: true,
      intent: "navigate",
      reply:
        "You can add or change your phone number under Profile -> Phone number. REVOK verifies your new number with a 4-digit OTP before replacing your current number.",
      matches: [],
      navigation: [{ label: "Open Profile Settings", href: "/profile" }],
      reportDraft: null,
      modelUsed: null,
      aiUnavailable: true,
    };
  }
  return null;
}

export async function handleZoroChat(input: {
  message: string;
  history?: Array<{ role: "user" | "zoro"; text: string }>;
  existingDraft?: ZoroReportDraft | null;
  user: { id: string; role: string; status: string; phoneNumberVerified: boolean } | null;
}): Promise<ZoroResponsePayload> {
  const message = input.message.trim();

  if (isClearlyOffTopic(message)) {
    return {
      ok: true,
      intent: "off_topic",
      reply: ZORO_OFF_TOPIC_REPLY,
      matches: [],
      navigation: [],
      reportDraft: null,
      modelUsed: null,
    };
  }

  const nowUtc = new Date();
  const istNow = formatIstNow(nowUtc);
  const relativeDate = resolveRelativeDateIst(nowUtc, message);
  const userRole = input.user?.role ?? null;

  const historyBlock = (input.history ?? [])
    .slice(-8)
    .map((turn) => `${turn.role === "user" ? "User" : "ZORO"}: ${wrapUntrustedBlock("history", turn.text, 500)}`)
    .join("\n");

  const draftContext = input.existingDraft
    ? `CURRENT ACTIVE DRAFT:\n${JSON.stringify(input.existingDraft)}`
    : "CURRENT ACTIVE DRAFT: none";

  const promptText = `
TIMEZONE CONTEXT: Asia/Kolkata (IST)
Current IST date: ${istNow.istDateString}
Current IST time: ${istNow.istTimeString}
Computed relative date hint from latest message (only if user mentioned today/yesterday/days ago): ${JSON.stringify(relativeDate)}

AUTHENTICATED USER: ${input.user ? `Signed in (role=${input.user.role}, status=${input.user.status}, phoneVerified=${input.user.phoneNumberVerified})` : "Visitor (not signed in)"}
VALID LOST CATEGORIES: ${LOST_ITEM_CATEGORIES.join(", ")}
VALID FOUND CATEGORIES: ${ITEM_CATEGORIES.join(", ")}

${draftContext}

RECENT CHAT:
${historyBlock || "(new conversation)"}

LATEST USER MESSAGE:
${wrapUntrustedBlock("user_message", message, 1000)}

INSTRUCTIONS:
Return ONLY valid JSON matching:
{
  "intent": "search" | "report" | "revok_help" | "navigate" | "off_topic" | "clarify",
  "reply": string (helpful, concise REVOK answer; never claim a match is exact without verification; if intent="report" and essential details like color or location are missing, ask at most 1-2 short clarifying questions; never say a report was auto-submitted),
  "searchQuery": string | null (concise search terms like "black wallet" whenever the user mentions an item),
  "searchType": "FOUND" | "LOST" | null (when user lost an item or asks "any ... found?", use "FOUND"; when user found an item and wants to check lost reports, use "LOST"),
  "navigationPath": string | null (e.g. "/items", "/dashboard", "/dashboard?view=found", "/dashboard/claims", "/profile", "/handover", "/how-it-works" — do NOT set navigationPath to /report/lost or /report/found because REVOK builds the reporting button separately),
  "navigationLabel": string | null,
  "reportDraft": {
    "type": "LOST" | "FOUND",
    "title": string | null,
    "category": string | null (must be one of the valid categories above or null),
    "color": string | null,
    "brand": string | null,
    "description": string | null,
    "location": string | null,
    "occurredAtLocal": string | null (YYYY-MM-DDTHH:mm in IST, only if determinable or computed, else null — NEVER future or fabricated),
    "occurredAtApproximate": boolean | null,
    "custodyStatus": "WITH_FINDER" | "HANDOVER_PENDING" | null
  } | null
}
For "report": preserve already collected fields from CURRENT ACTIVE DRAFT and merge new fields from LATEST USER MESSAGE. Ask at most 1-2 short clarifying questions if essential info (like item color or location) is missing; do not repeatedly question users if they already answered 2 follow-ups. If date reference is ambiguous, keep occurredAtLocal null.
If user asks an unrelated general/math/joke/coding/entertainment question, set intent="off_topic" and reply with "${ZORO_OFF_TOPIC_REPLY}".
`.trim();

  const geminiResult = await callGeminiJson({
    systemInstruction: REVOK_SYSTEM_KNOWLEDGE,
    promptText,
    schema: geminiTurnSchema,
    timeoutMs: 14000,
    maxOutputTokens: 700,
  });

  if (!geminiResult.ok) {
    // Graceful fallback so search & conversational reporting still work when free-tier quota is temporarily exhausted
    const searchLook = /\b(any|find|search|found|lost|wallet|bag|bottle|phone|key|keys|card|watch|earbud|laptop|umbrella|glasses|book|ring|id)\b/i.test(message);
    if (searchLook) {
      const userDescribingFound = /\b(i\s+found|found\s+a|found\s+an|found\s+this|picked\s+up)\b/i.test(message);
      const userDescribingLost = /\b(i\s+lost|lost\s+my|cannot\s+find|can't\s+find|missing)\b/i.test(message);
      const reportType: "LOST" | "FOUND" = userDescribingFound ? "FOUND" : "LOST";
      const searchType: "FOUND" | "LOST" = userDescribingFound ? "LOST" : "FOUND";
      const matches = await searchApprovedItems(message, searchType, 3);
      const draft: ZoroReportDraft = {
        type: reportType,
        title: input.existingDraft?.title ?? null,
        category: input.existingDraft?.category ?? null,
        color: input.existingDraft?.color ?? null,
        brand: input.existingDraft?.brand ?? null,
        location: input.existingDraft?.location ?? null,
        description: input.existingDraft?.description ?? message.slice(0, 300),
        occurredAtLocal: relativeDate.occurredAtLocal ?? input.existingDraft?.occurredAtLocal ?? null,
        occurredAtApproximate: relativeDate.approximate,
      };
      const reportHref = buildReportHref(draft);
      const reportLabel = reportType === "LOST" ? "Report Lost Item" : "Report Found Item";
      return {
        ok: true,
        intent: userDescribingFound || userDescribingLost ? "report" : "search",
        reply: matches.length
          ? `Here ${matches.length === 1 ? "is a possible matching report" : `are up to ${matches.length} possible matching reports`}. Please open a listing to verify details before submitting a request.`
          : `No matching items found. Report your ${reportType === "LOST" ? "lost" : "found"} item using the button below.`,
        matches,
        navigation: [
          ...(matches.length ? [{ label: "See all in Search Items", href: `/items?q=${encodeURIComponent(message.slice(0, 60))}&type=${searchType}` }] : []),
          { label: reportLabel, href: reportHref },
        ],
        reportDraft: {
          ...draft,
          missingFields: getMissingReportFields(draft),
          readyToConfirm: getMissingReportFields(draft).length === 0,
        },
        modelUsed: null,
        aiUnavailable: true,
      };
    }

    const helpFallback = deterministicHelpFallback(message, userRole);
    if (helpFallback) return helpFallback;

    return {
      ok: true,
      intent: "clarify",
      reply:
        geminiResult.reason === "quota_exhausted"
          ? "ZORO's free AI quota is temporarily exhausted right now. You can still use Search Items, Report Lost, Report Found, Dashboard, and Profile normally."
          : geminiResult.message,
      matches: [],
      navigation: [
        { label: "Search Items", href: "/items" },
        { label: "Report Lost Item", href: "/report/lost" },
        { label: "Report Found Item", href: "/report/found" },
      ],
      reportDraft: null,
      modelUsed: null,
      aiUnavailable: true,
    };
  }

  const parsed = geminiResult.data;
  if (parsed.intent === "off_topic") {
    return {
      ok: true,
      intent: "off_topic",
      reply: ZORO_OFF_TOPIC_REPLY,
      matches: [],
      navigation: [],
      reportDraft: null,
      modelUsed: geminiResult.modelUsed,
    };
  }

  let reportDraft: ZoroResponsePayload["reportDraft"] = null;
  let mergedDraft: ZoroReportDraft | null = null;
  if (parsed.intent === "report" && parsed.reportDraft) {
    const validCategories: readonly string[] =
      parsed.reportDraft.type === "LOST" ? LOST_ITEM_CATEGORIES : ITEM_CATEGORIES;
    const rawCat = parsed.reportDraft.category?.trim() ?? input.existingDraft?.category ?? null;
    const mergedCategory = rawCat && validCategories.includes(rawCat) ? rawCat : null;

    let occurredAtLocal = parsed.reportDraft.occurredAtLocal ?? input.existingDraft?.occurredAtLocal ?? null;
    let approximate = parsed.reportDraft.occurredAtApproximate ?? input.existingDraft?.occurredAtApproximate ?? false;
    if (!occurredAtLocal && relativeDate.occurredAtLocal && !relativeDate.ambiguous) {
      occurredAtLocal = relativeDate.occurredAtLocal;
      approximate = approximate || relativeDate.approximate;
    }

    mergedDraft = {
      type: parsed.reportDraft.type,
      title: parsed.reportDraft.title ?? input.existingDraft?.title ?? null,
      category: mergedCategory,
      color: parsed.reportDraft.color ?? input.existingDraft?.color ?? null,
      brand: parsed.reportDraft.brand ?? input.existingDraft?.brand ?? null,
      description: parsed.reportDraft.description ?? input.existingDraft?.description ?? null,
      location: parsed.reportDraft.location ?? input.existingDraft?.location ?? null,
      occurredAtLocal,
      occurredAtApproximate: approximate,
      custodyStatus:
        parsed.reportDraft.type === "FOUND"
          ? parsed.reportDraft.custodyStatus ?? input.existingDraft?.custodyStatus ?? "WITH_FINDER"
          : null,
      privateDetails: input.existingDraft?.privateDetails ?? null,
    };
    const missingFields = getMissingReportFields(mergedDraft);
    reportDraft = {
      ...mergedDraft,
      missingFields,
      readyToConfirm: missingFields.length === 0,
    };
  }

  let matches: ZoroSearchResultItem[] = [];
  let effectiveSearchType: "FOUND" | "LOST" = parsed.searchType ?? "FOUND";
  let effectiveSearchQuery = parsed.searchQuery?.trim() || "";

  if (parsed.intent === "report" && mergedDraft) {
    effectiveSearchType = mergedDraft.type === "LOST" ? "FOUND" : "LOST";
    effectiveSearchQuery =
      effectiveSearchQuery ||
      [mergedDraft.title, mergedDraft.brand, mergedDraft.color, mergedDraft.category, mergedDraft.location]
        .filter((part): part is string => Boolean(part && part.trim()))
        .join(" ") ||
      message;
    matches = await searchApprovedItems(effectiveSearchQuery, effectiveSearchType, 3);
  } else if (parsed.intent === "search") {
    effectiveSearchQuery = effectiveSearchQuery || message;
    matches = await searchApprovedItems(effectiveSearchQuery, effectiveSearchType, 3);
  }

  const navigation: Array<{ label: string; href: string }> = [];
  const safeNav = sanitizeNavigationHref(parsed.navigationPath, userRole);
  if (safeNav && !(parsed.intent === "report" && (safeNav === "/report/lost" || safeNav === "/report/found"))) {
    navigation.push({ label: parsed.navigationLabel?.trim() || "Open page", href: safeNav });
  }
  if (parsed.intent === "search") {
    const searchHref = effectiveSearchQuery
      ? `/items?q=${encodeURIComponent(effectiveSearchQuery)}&type=${effectiveSearchType}`
      : `/items?type=${effectiveSearchType}`;
    if (!navigation.some((n) => n.href.startsWith("/items"))) {
      navigation.push({ label: "See all results in Search", href: searchHref });
    }
    if (!matches.length) {
      navigation.push({
        label: effectiveSearchType === "FOUND" ? "Report Lost Item" : "Report Found Item",
        href: effectiveSearchType === "FOUND" ? "/report/lost" : "/report/found",
      });
    }
  } else if (parsed.intent === "report" && mergedDraft) {
    if (matches.length) {
      navigation.push({
        label: "See all results in Search",
        href: `/items?q=${encodeURIComponent(effectiveSearchQuery.slice(0, 80))}&type=${effectiveSearchType}`,
      });
    }
    navigation.push({
      label: mergedDraft.type === "LOST" ? "Report Lost Item" : "Report Found Item",
      href: buildReportHref(mergedDraft),
    });
  }

  let finalReply = parsed.reply;
  if (parsed.intent === "report" && mergedDraft && matches.length === 0) {
    const noMatchPhrase =
      mergedDraft.type === "LOST"
        ? "No matching items found. Report your lost item."
        : "No matching items found. Report your found item.";
    if (!/no matching/i.test(finalReply)) {
      finalReply = `${noMatchPhrase} ${finalReply}`.trim();
    }
  }

  return {
    ok: true,
    intent: parsed.intent,
    reply: finalReply,
    matches,
    navigation,
    reportDraft,
    modelUsed: geminiResult.modelUsed,
  };
}
