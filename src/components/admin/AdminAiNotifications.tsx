"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import ItemReviewControls from "@/components/admin/ItemReviewControls";

type CandidateMatch = {
  id: string;
  type: "LOST" | "FOUND";
  title: string;
  location: string;
  score: number;
  relation: "DUPLICATE" | "POTENTIAL_MATCH";
};

type AiObservationItem = {
  id: string;
  targetType: "LOST_ITEM" | "FOUND_ITEM" | "REPORT_MESSAGE" | "CLAIM_MESSAGE" | "PROFILE_IMAGE";
  targetId: string;
  userId: string | null;
  status: string;
  riskLevel: "LOOKS_OK" | "NEEDS_REVIEW" | "SUSPICIOUS";
  recommendation: string;
  summary: string;
  textAnalysis: string | null;
  imageAnalysis: string | null;
  descriptionMatch: boolean | null;
  aiGeneratedSuspected: boolean;
  inappropriateSuspected: boolean;
  identityDocSuspected: boolean;
  indicators: { warnings?: string[]; categories?: string[]; consistencyStatus?: string; containsPeopleConcern?: string } | null;
  duplicateMatches: CandidateMatch[] | null;
  modelUsed: string | null;
  errorMessage: string | null;
  reviewedByAdmin: boolean;
  analyzedAt: string;
  user: {
    id: string;
    name: string;
    username: string | null;
    image: string | null;
    status: string;
  } | null;
  targetMeta: {
    kind: "LOST" | "FOUND" | "MESSAGE" | "PROFILE";
    title: string;
    category?: string;
    location?: string;
    moderation?: string;
    status?: string;
    imageUrl: string | null;
    adminHref: string;
    publicHref: string | null;
  } | null;
};

const dateFormatter = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

function recommendationBadge(obs: AiObservationItem) {
  if (obs.status === "QUOTA_EXHAUSTED") return { label: "Quota paused · Manual review", tone: "amber" };
  if (obs.status === "FAILED") return { label: "Analysis failed · Retry", tone: "amber" };
  if (obs.riskLevel === "SUSPICIOUS") return { label: "SUSPICIOUS · HIGH RISK", tone: "red" };
  if (obs.riskLevel === "NEEDS_REVIEW") return { label: "NEEDS REVIEW", tone: "amber" };
  if (obs.recommendation === "RECOMMEND_APPROVE") return { label: "RECOMMENDED: APPROVE", tone: "green" };
  return { label: "LOOKS OK", tone: "green" };
}

function targetTypeLabel(type: AiObservationItem["targetType"]) {
  switch (type) {
    case "LOST_ITEM":
      return "Lost report";
    case "FOUND_ITEM":
      return "Found report";
    case "REPORT_MESSAGE":
      return "Hint / Comment";
    case "CLAIM_MESSAGE":
      return "Claim message";
    case "PROFILE_IMAGE":
      return "Profile photo";
  }
}

export default function AdminAiNotifications() {
  const [items, setItems] = useState<AiObservationItem[]>([]);
  const [totalUnreviewed, setTotalUnreviewed] = useState(0);
  const [attentionCount, setAttentionCount] = useState(0);
  const [filter, setFilter] = useState<"all" | "unreviewed" | "warnings" | "failed">("all");
  const [targetType, setTargetType] = useState<string>("ALL");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const fetchObservations = useCallback(async () => {
    const res = await fetch(
      `/api/admin/ai-notifications?filter=${encodeURIComponent(filter)}&targetType=${encodeURIComponent(targetType)}`,
      { cache: "no-store" },
    );
    const data = await res.json();
    return { ok: res.ok, data };
  }, [filter, targetType]);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const { ok, data } = await fetchObservations();
      if (!ok) {
        setNotice(data.message ?? "Could not load AI Notifications.");
        return;
      }
      setItems(data.items ?? []);
      setTotalUnreviewed(data.totalUnreviewed ?? 0);
      setAttentionCount(data.attentionCount ?? 0);
    } catch {
      setNotice("Could not reach REVOK server to load AI notifications.");
    } finally {
      setLoading(false);
    }
  }, [fetchObservations]);

  useEffect(() => {
    let active = true;
    fetchObservations()
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok) {
          setNotice(data.message ?? "Could not load AI Notifications.");
          return;
        }
        setItems(data.items ?? []);
        setTotalUnreviewed(data.totalUnreviewed ?? 0);
        setAttentionCount(data.attentionCount ?? 0);
      })
      .catch(() => {
        if (active) setNotice("Could not reach REVOK server to load AI notifications.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchObservations]);

  async function runAction(
    action: "mark_reviewed" | "mark_unreviewed" | "retry" | "retry_all_failed",
    observationId?: string,
  ) {
    setBusyId(observationId ?? "ALL");
    setNotice("");
    try {
      const res = await fetch("/api/admin/ai-notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(observationId ? { action, observationId } : { action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.message ?? "Action could not be completed.");
        return;
      }
      await loadNotifications();
    } catch {
      setNotice("Network error while running action.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="admin-content-panel zoro-admin-panel">
      <div className="admin-section-heading">
        <div>
          <p className="eyebrow">ZORO AI moderation intelligence</p>
          <h2>AI Notifications</h2>
          <p>
            Advisory AI analysis of newly submitted Lost &amp; Found reports, attached images, messages, and flagged profile photos.
            <strong> ZORO never auto-approves, rejects, bans, or changes roles</strong> — human admins make every decision.
          </p>
        </div>
        <div className="zoro-admin-stats">
          <span className="status-chip">{totalUnreviewed} unreviewed</span>
          {attentionCount > 0 && <span className="zoro-badge zoro-badge-amber">{attentionCount} need attention</span>}
        </div>
      </div>

      <div className="zoro-admin-toolbar">
        <div className="zoro-filter-chips" role="group" aria-label="AI notification status filter">
          {(
            [
              ["all", "All alerts"],
              ["unreviewed", "Unreviewed"],
              ["warnings", "Needs review / Suspicious"],
              ["failed", "Retry queue"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`button ${filter === key ? "button-primary" : "button-outline"}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="zoro-toolbar-right">
          <select
            aria-label="Filter by target type"
            value={targetType}
            onChange={(e) => setTargetType(e.target.value)}
            className="zoro-select"
          >
            <option value="ALL">All types</option>
            <option value="LOST_ITEM">Lost reports</option>
            <option value="FOUND_ITEM">Found reports</option>
            <option value="REPORT_MESSAGE">Hints / comments</option>
            <option value="CLAIM_MESSAGE">Claim messages</option>
            <option value="PROFILE_IMAGE">Profile photos</option>
          </select>
          <button
            type="button"
            className="button button-outline"
            disabled={busyId === "ALL"}
            onClick={() => void runAction("retry_all_failed")}
          >
            {busyId === "ALL" ? "Retrying…" : "Retry failed"}
          </button>
        </div>
      </div>

      {notice && (
        <p className="zoro-inline-alert" role="status">
          {notice}
        </p>
      )}

      {loading ? (
        <p>Loading ZORO AI notifications…</p>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p className="eyebrow">All clear</p>
          <h3>No AI notifications match this filter.</h3>
          <p>New reports, suspicious messages, and flagged avatars analyzed by ZORO appear here automatically.</p>
        </div>
      ) : (
        <div className="admin-review-list zoro-ai-list">
          {items.map((obs) => {
            const badge = recommendationBadge(obs);
            const warnings = Array.isArray(obs.indicators?.warnings) ? obs.indicators.warnings : [];
            const duplicates = Array.isArray(obs.duplicateMatches) ? obs.duplicateMatches : [];
            const isItem = obs.targetType === "LOST_ITEM" || obs.targetType === "FOUND_ITEM";
            const itemType = obs.targetType === "LOST_ITEM" ? "LOST" : "FOUND";
            const awaitingModeration =
              isItem && obs.targetMeta?.moderation && obs.targetMeta.moderation !== "APPROVED";

            return (
              <article
                key={obs.id}
                className={`admin-review-card zoro-ai-card${obs.reviewedByAdmin ? " is-reviewed" : ""}`}
              >
                <div className="zoro-ai-card-header">
                  <div className="zoro-ai-badges">
                    <span className="report-kind">{targetTypeLabel(obs.targetType)}</span>
                    <span className={`zoro-badge zoro-badge-${badge.tone}`}>{badge.label}</span>
                    {obs.targetMeta?.moderation && (
                      <span className="status-chip">Moderation: {obs.targetMeta.moderation}</span>
                    )}
                    {obs.reviewedByAdmin && <span className="status-chip">Reviewed by admin</span>}
                  </div>
                  <small>{dateFormatter.format(new Date(obs.analyzedAt))}</small>
                </div>

                <div className="zoro-ai-card-body">
                  {obs.targetMeta?.imageUrl && (
                    <div className="zoro-ai-thumb">
                      <Image
                        src={obs.targetMeta.imageUrl}
                        alt={obs.targetMeta.title}
                        width={110}
                        height={110}
                        unoptimized
                      />
                    </div>
                  )}

                  <div className="zoro-ai-content">
                    <h3>{obs.targetMeta?.title ?? `${targetTypeLabel(obs.targetType)} (${obs.targetId.slice(-8)})`}</h3>
                    <p className="zoro-ai-meta">
                      {obs.user ? (
                        <>
                          Submitted by{" "}
                          <Link className="text-link" href={`/admin/users/${encodeURIComponent(obs.user.id)}`}>
                            {obs.user.name}
                            {obs.user.username ? ` (@${obs.user.username})` : ""}
                          </Link>
                        </>
                      ) : (
                        "System target"
                      )}
                      {obs.targetMeta?.location ? ` · ${obs.targetMeta.location}` : ""}
                      {obs.modelUsed ? ` · Model: ${obs.modelUsed}` : ""}
                    </p>

                    <p className="zoro-ai-summary">
                      <strong>Summary:</strong> {obs.summary}
                    </p>

                    <div className="zoro-ai-signals">
                      {obs.textAnalysis && (
                        <p>
                          <strong>Text check:</strong> {obs.textAnalysis}
                        </p>
                      )}
                      {obs.imageAnalysis && (
                        <p>
                          <strong>Image check:</strong> {obs.imageAnalysis}
                        </p>
                      )}
                      {obs.descriptionMatch !== null && (
                        <p>
                          <strong>Description vs Photo consistency:</strong>{" "}
                          {obs.descriptionMatch ? "Consistent" : "Possible mismatch — verify photo against description"}
                        </p>
                      )}
                    </div>

                    {(obs.aiGeneratedSuspected || obs.inappropriateSuspected || obs.identityDocSuspected || warnings.length > 0) && (
                      <ul className="zoro-warning-list">
                        {obs.aiGeneratedSuspected && (
                          <li>AI-generated uncertainty: image may be synthetic or AI-generated — verify carefully.</li>
                        )}
                        {obs.identityDocSuspected && (
                          <li>Sensitive document alert: possible ID card, Aadhaar, PAN, passport, or bank card detected.</li>
                        )}
                        {obs.inappropriateSuspected && (
                          <li>Safety alert: potential inappropriate, abusive, or scam content.</li>
                        )}
                        {warnings.map((warning, idx) => (
                          <li key={idx}>{warning}</li>
                        ))}
                      </ul>
                    )}

                    {duplicates.length > 0 && (
                      <div className="zoro-duplicates-box">
                        <strong>Suggested duplicates &amp; matches:</strong>
                        <ul>
                          {duplicates.map((cand) => (
                            <li key={`${cand.type}-${cand.id}`}>
                              <span>
                                [{cand.relation === "DUPLICATE" ? "Possible duplicate" : "Potential match"} · {Math.round(cand.score)}%]
                              </span>{" "}
                              <Link
                                className="text-link"
                                href={`/items/${cand.type.toLowerCase()}/${encodeURIComponent(cand.id)}`}
                              >
                                {cand.title}
                              </Link>{" "}
                              ({cand.location})
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {obs.errorMessage && (
                      <p className="zoro-error-note">
                        <strong>Technical note:</strong> {obs.errorMessage}
                      </p>
                    )}

                    <div className="button-row zoro-ai-actions">
                      <button
                        type="button"
                        className="button button-outline"
                        disabled={busyId === obs.id}
                        onClick={() => void runAction("retry", obs.id)}
                      >
                        {busyId === obs.id ? "Working…" : "Retry AI analysis"}
                      </button>
                      <button
                        type="button"
                        className="button button-outline"
                        disabled={busyId === obs.id}
                        onClick={() =>
                          void runAction(obs.reviewedByAdmin ? "mark_unreviewed" : "mark_reviewed", obs.id)
                        }
                      >
                        {obs.reviewedByAdmin ? "Mark unreviewed" : "Mark reviewed"}
                      </button>
                      {obs.targetMeta?.adminHref && (
                        <Link className="button button-outline" href={obs.targetMeta.adminHref}>
                          Open in admin queue
                        </Link>
                      )}
                      {obs.user && (
                        <Link className="button button-outline" href={`/admin/users/${encodeURIComponent(obs.user.id)}`}>
                          User details
                        </Link>
                      )}
                    </div>

                    {awaitingModeration && (
                      <div className="zoro-inline-moderation">
                        <ItemReviewControls id={obs.targetId} type={itemType} />
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
