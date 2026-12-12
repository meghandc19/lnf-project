import { z } from "zod";
import { handleApiError } from "@/lib/api/handle-error";
import { getAutoApproveThreshold, retryObservationAnalysis, setAutoApproveThreshold } from "@/lib/ai/analysis";
import { requireAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const runtime = "nodejs";

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("mark_reviewed"), observationId: z.string().min(1).max(128) }),
  z.object({ action: z.literal("mark_unreviewed"), observationId: z.string().min(1).max(128) }),
  z.object({ action: z.literal("retry"), observationId: z.string().min(1).max(128) }),
  z.object({ action: z.literal("retry_all_failed") }),
  z.object({ action: z.literal("set_threshold"), threshold: z.number().int().min(50).max(100) }),
]);

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const url = new URL(request.url);
    const filter = url.searchParams.get("filter") ?? "all";
    const targetType = url.searchParams.get("targetType") ?? "ALL";

    const where = {
      ...(targetType !== "ALL" && ["LOST_ITEM", "FOUND_ITEM", "REPORT_MESSAGE", "CLAIM_MESSAGE", "PROFILE_IMAGE"].includes(targetType)
        ? { targetType: targetType as "LOST_ITEM" | "FOUND_ITEM" | "REPORT_MESSAGE" | "CLAIM_MESSAGE" | "PROFILE_IMAGE" }
        : {}),
      ...(filter === "unreviewed"
        ? { reviewedByAdmin: false }
        : filter === "auto_approved"
          ? { autoApproved: true }
        : filter === "warnings"
          ? { riskLevel: { in: ["NEEDS_REVIEW", "SUSPICIOUS"] as ("NEEDS_REVIEW" | "SUSPICIOUS")[] } }
          : filter === "failed"
            ? { status: { in: ["FAILED", "QUOTA_EXHAUSTED"] } }
            : {}),
    };

    const [observations, totalUnreviewed, attentionCount, threshold] = await Promise.all([
      prisma.aiObservation.findMany({
        where,
        orderBy: [{ reviewedByAdmin: "asc" }, { analyzedAt: "desc" }],
        take: 100,
        include: {
          user: { select: { id: true, name: true, username: true, image: true, status: true } },
        },
      }),
      prisma.aiObservation.count({ where: { reviewedByAdmin: false } }),
      prisma.aiObservation.count({
        where: { reviewedByAdmin: false, riskLevel: { in: ["NEEDS_REVIEW", "SUSPICIOUS"] } },
      }),
      getAutoApproveThreshold(),
    ]);

    const lostIds = observations.filter((o) => o.targetType === "LOST_ITEM").map((o) => o.targetId);
    const foundIds = observations.filter((o) => o.targetType === "FOUND_ITEM").map((o) => o.targetId);
    const reportMsgIds = observations.filter((o) => o.targetType === "REPORT_MESSAGE").map((o) => o.targetId);
    const claimMsgIds = observations.filter((o) => o.targetType === "CLAIM_MESSAGE").map((o) => o.targetId);

    const [lostItems, foundItems, reportMessages, claimMessages] = await Promise.all([
      lostIds.length
        ? prisma.lostItem.findMany({
          where: { id: { in: lostIds } },
          select: {
            id: true,
            title: true,
            moderation: true,
            status: true,
            location: true,
            category: { select: { name: true } },
            images: { select: { url: true }, take: 1 },
          },
        })
        : Promise.resolve([]),
      foundIds.length
        ? prisma.foundItem.findMany({
          where: { id: { in: foundIds } },
          select: {
            id: true,
            title: true,
            moderation: true,
            status: true,
            location: true,
            category: { select: { name: true } },
            images: { select: { url: true }, take: 1 },
          },
        })
        : Promise.resolve([]),
      reportMsgIds.length
        ? prisma.reportMessage.findMany({
          where: { id: { in: reportMsgIds } },
          select: {
            id: true,
            lostItem: { select: { id: true, title: true } },
            foundItem: { select: { id: true, title: true } },
          },
        })
        : Promise.resolve([]),
      claimMsgIds.length
        ? prisma.message.findMany({
          where: { id: { in: claimMsgIds } },
          select: {
            id: true,
            conversation: {
              select: {
                claim: {
                  select: {
                    id: true,
                    foundItem: { select: { id: true, title: true } },
                  },
                },
              },
            },
          },
        })
        : Promise.resolve([]),
    ]);

    const lostMap = new Map(lostItems.map((i) => [i.id, i]));
    const foundMap = new Map(foundItems.map((i) => [i.id, i]));
    const reportMsgMap = new Map(reportMessages.map((m) => [m.id, m]));
    const claimMsgMap = new Map(claimMessages.map((m) => [m.id, m]));

    const items = observations.map((obs) => {
      if (obs.targetType === "LOST_ITEM") {
        const lost = lostMap.get(obs.targetId);
        return {
          ...obs,
          targetMeta: lost
            ? {
              kind: "LOST" as const,
              title: lost.title,
              category: lost.category.name,
              location: lost.location,
              moderation: lost.moderation,
              status: lost.status,
              imageUrl: lost.images[0]?.url ?? null,
              adminHref: `/admin/reports?type=LOST&mode=all&q=${encodeURIComponent(lost.title)}`,
              publicHref: `/items/lost/${lost.id}`,
            }
            : null,
        };
      }
      if (obs.targetType === "FOUND_ITEM") {
        const found = foundMap.get(obs.targetId);
        return {
          ...obs,
          targetMeta: found
            ? {
              kind: "FOUND" as const,
              title: found.title,
              category: found.category.name,
              location: found.location,
              moderation: found.moderation,
              status: found.status,
              imageUrl: found.images[0]?.url ?? null,
              adminHref: `/admin/reports?type=FOUND&mode=all&q=${encodeURIComponent(found.title)}`,
              publicHref: `/items/found/${found.id}`,
            }
            : null,
        };
      }
      if (obs.targetType === "REPORT_MESSAGE") {
        const msg = reportMsgMap.get(obs.targetId);
        const item = msg?.lostItem ?? msg?.foundItem;
        const itemType = msg?.lostItem ? "lost" : "found";
        return {
          ...obs,
          targetMeta: msg
            ? {
              kind: "MESSAGE" as const,
              title: item ? `Private hint on “${item.title}”` : "Private report message",
              imageUrl: null,
              adminHref: item ? `/dashboard/reports/${itemType}/${encodeURIComponent(item.id)}/communications` : "/admin?view=messages",
              publicHref: item ? `/items/${itemType}/${item.id}` : null,
            }
            : null,
        };
      }
      if (obs.targetType === "CLAIM_MESSAGE") {
        const msg = claimMsgMap.get(obs.targetId);
        const claim = msg?.conversation?.claim;
        return {
          ...obs,
          targetMeta: msg
            ? {
              kind: "MESSAGE" as const,
              title: claim?.foundItem ? `Claim chat on “${claim.foundItem.title}”` : "Claim message",
              imageUrl: null,
              adminHref: claim?.id ? `/claims/${claim.id}` : "/admin?view=claims",
              publicHref: claim?.foundItem ? `/items/found/${claim.foundItem.id}` : null,
            }
            : null,
        };
      }
      return {
        ...obs,
        targetMeta: {
          kind: "PROFILE" as const,
          title: obs.user ? `Profile photo for ${obs.user.name}` : "Uploaded profile photo",
          imageUrl: obs.user?.image ?? null,
          adminHref: obs.user ? `/admin/users/${obs.user.id}` : "/admin?view=users",
          publicHref: null,
        },
      };
    });

    return Response.json(
      { ok: true, totalUnreviewed, attentionCount, threshold, items },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json({ message: "Request verification failed." }, { status: 403 });
    }
    const admin = await requireAdmin();
    const limit = checkRateLimit(hashRateLimitKey("admin-ai-notifications", admin.id), 30, 60 * 60 * 1000);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterMs);

    const parsed = actionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ message: "Invalid AI notification action." }, { status: 400 });
    }

    if (parsed.data.action === "mark_reviewed" || parsed.data.action === "mark_unreviewed") {
      await prisma.aiObservation.update({
        where: { id: parsed.data.observationId },
        data: { reviewedByAdmin: parsed.data.action === "mark_reviewed" },
      });
      return Response.json({ ok: true });
    }

    if (parsed.data.action === "retry") {
      const result = await retryObservationAnalysis(parsed.data.observationId);
      if (!result.ok) {
        return Response.json({ message: result.message }, { status: 404 });
      }
      return Response.json({ ok: true });
    }

    if (parsed.data.action === "retry_all_failed") {
      const failed = await prisma.aiObservation.findMany({
        where: { status: { in: ["FAILED", "QUOTA_EXHAUSTED"] } },
        orderBy: { analyzedAt: "desc" },
        take: 5,
        select: { id: true },
      });
      for (const row of failed) {
        await retryObservationAnalysis(row.id).catch(() => undefined);
      }
      return Response.json({ ok: true, retried: failed.length });
    }

    if (parsed.data.action === "set_threshold") {
      const saved = await setAutoApproveThreshold(parsed.data.threshold, admin.id);
      return Response.json({ ok: true, threshold: saved });
    }

    return Response.json({ message: "Unsupported action." }, { status: 400 });
  } catch (error) {
    return handleApiError(error);
  }
}
