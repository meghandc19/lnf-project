import { z } from "zod";
import { ITEM_CATEGORIES, LOST_ITEM_CATEGORIES } from "../items/categories";
import { normalizeSearchText, searchRelevance, searchTokenVariants } from "../items/matching";
import { prisma } from "../prisma";
import { callGeminiJson, wrapUntrustedBlock } from "./gemini";
import {
  formatIstNow,
  isClearlyOffTopic,
  REVOK_SYSTEM_KNOWLEDGE,
  resolveRelativeDateIst,
  ZORO_OFF_TOPIC_REPLY,
} from "./zoro-knowledge";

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

export async function searchApprovedItems(query: string, type: "FOUND" | "LOST"): Promise<ZoroSearchResultItem[]> {
  const normalized = normalizeSearchText(query);
  const tokens = normalized.split(" ").filter((t) => t.length >= 2).slice(0, 6);
  const filters = tokens.map((token) => {
    const variants = searchTokenVariants(token);
    return {
      OR: variants.flatMap((v) => [
        { title: { contains: v, mode: "insensitive" as const } },
        { description: { contains: v, mode: "insensitive" as const } },
        { brand: { contains: v, mode: "insensitive" as const } },
        { color: { contains: v, mode: "insensitive" as const } },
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
        foundAt: true,
        category: { select: { name: true } },
        images: { take: 1, select: { url: true } },
      },
    });
    const ranked = query.trim()
      ? [...rows].sort(
          (a, b) =>
            searchRelevance(query, [b.title, b.brand, b.color, b.category.name, b.description, b.subcategory]) -
            searchRelevance(query, [a.title, a.brand, a.color, a.category.name, a.description, a.subcategory]),
        )
      : rows;
    return ranked.slice(0, 5).map((item) => ({
      id: item.id,
      type: "FOUND",
      title: item.title,
      category: item.category.name,
      location: item.location,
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
      lostAt: true,
      category: { select: { name: true } },
      images: { take: 1, select: { url: true } },
    },
  });
  const ranked = query.trim()
    ? [...rows].sort(
        (a, b) =>
          searchRelevance(query, [b.title, b.brand, b.color, b.category.name, b.description, b.subcategory]) -
          searchRelevance(query, [a.title, a.brand, a.color, a.category.name, a.description, a.subcategory]),
      )
    : rows;
  return ranked.slice(0, 5).map((item) => ({
    id: item.id,
    type: "LOST",
    title: item.title,
    category: item.category.name,
    location: item.location,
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
  "reply": string (helpful, concise REVOK answer; never invent facts; ask for ONE or TWO missing report fields if intent="report"),
  "searchQuery": string | null (if intent="search", concise search terms like "black wallet"),
  "searchType": "FOUND" | "LOST" | null (default "FOUND" when user asks "any ... found?"),
  "navigationPath": string | null (e.g. "/report/lost", "/report/found", "/items", "/dashboard", "/dashboard?view=found", "/dashboard/claims", "/profile", "/handover", "/how-it-works"),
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
For "report": preserve already collected fields from CURRENT ACTIVE DRAFT and merge new fields from LATEST USER MESSAGE. Ask only for missing required fields. If date reference is ambiguous, ask user to clarify and keep occurredAtLocal null.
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
    // Graceful fallback so search & REVOK help still work when free-tier quota is temporarily exhausted
    const searchLook = /\b(any|find|search|found|lost|wallet|bag|bottle|phone|key|keys|card|watch|earbud|laptop|umbrella|glasses|book|ring)\b/i.test(message);
    if (searchLook) {
      const targetType: "FOUND" | "LOST" = /\b(lost)\b/i.test(message) && !/\bfound\b/i.test(message) ? "LOST" : "FOUND";
      const matches = await searchApprovedItems(message, targetType);
      return {
        ok: true,
        intent: "search",
        reply: matches.length
          ? `${geminiResult.reason === "quota_exhausted" ? "ZORO AI is temporarily at free quota, so I ran a direct REVOK search. " : ""}Here ${matches.length === 1 ? "is a matching report" : `are ${matches.length} matching reports`}:`
          : `${geminiResult.reason === "quota_exhausted" ? "ZORO AI is temporarily unavailable, and a direct search found no matching approved reports yet. " : "No matching approved reports were found. "}You can check Search Items or create a ${targetType === "FOUND" ? "Lost" : "Found"} report.`,
        matches,
        navigation: [
          { label: "Search Items", href: `/items?q=${encodeURIComponent(message.slice(0, 60))}&type=${targetType}` },
          { label: targetType === "FOUND" ? "Report Lost Item" : "Report Found Item", href: targetType === "FOUND" ? "/report/lost" : "/report/found" },
        ],
        reportDraft: input.existingDraft
          ? {
              ...input.existingDraft,
              missingFields: getMissingReportFields(input.existingDraft),
              readyToConfirm: getMissingReportFields(input.existingDraft).length === 0,
            }
          : null,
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
        { label: "Report Lost", href: "/report/lost" },
        { label: "Report Found", href: "/report/found" },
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

  let matches: ZoroSearchResultItem[] = [];
  if (parsed.intent === "search") {
    const query = parsed.searchQuery?.trim() || message;
    const type: "FOUND" | "LOST" = parsed.searchType ?? "FOUND";
    matches = await searchApprovedItems(query, type);
  }

  const navigation: Array<{ label: string; href: string }> = [];
  const safeNav = sanitizeNavigationHref(parsed.navigationPath, userRole);
  if (safeNav) {
    navigation.push({ label: parsed.navigationLabel?.trim() || "Open page", href: safeNav });
  }
  if (parsed.intent === "search") {
    const type: "FOUND" | "LOST" = parsed.searchType ?? "FOUND";
    const query = parsed.searchQuery?.trim() || "";
    const searchHref = query ? `/items?q=${encodeURIComponent(query)}&type=${type}` : `/items?type=${type}`;
    if (!navigation.some((n) => n.href.startsWith("/items"))) {
      navigation.push({ label: "See all results in Search", href: searchHref });
    }
    if (!matches.length) {
      navigation.push({
        label: type === "FOUND" ? "Create Lost Report" : "Create Found Report",
        href: type === "FOUND" ? "/report/lost" : "/report/found",
      });
    }
  }

  let reportDraft: ZoroResponsePayload["reportDraft"] = null;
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

    const merged: ZoroReportDraft = {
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
    const missingFields = getMissingReportFields(merged);
    reportDraft = {
      ...merged,
      missingFields,
      readyToConfirm: missingFields.length === 0,
    };
  }

  return {
    ok: true,
    intent: parsed.intent,
    reply: parsed.reply,
    matches,
    navigation,
    reportDraft,
    modelUsed: geminiResult.modelUsed,
  };
}
