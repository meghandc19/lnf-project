"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import ClaimStatusBadge from "@/components/claims/ClaimStatusBadge";
import {
  getReturnProgressStage,
  RETURN_PROGRESS_STEPS,
} from "@/lib/claims/return-workflow";
import styles from "./ClaimConversation.module.css";

type Message = {
  id: string;
  content: string;
  type?: "TEXT" | "SYSTEM";
  senderId: string;
  createdAt: string;
  sender: { name: string; username: string | null };
};

type Conversation = {
  id: string;
  status: string;
  explanation?: string | null;
  approvedAt?: string | null;
  collectionLocation?: string | null;
  collectionInstructions?: string | null;
  collectionSharedAt?: string | null;
  handedOverAt?: string | null;
  receivedAt?: string | null;
  recoveredAt?: string | null;
  viewerRole: "CLAIMANT" | "FINDER" | "CUSTODIAN" | "ADMIN";
  itemType: "LOST" | "FOUND";
  item: {
    id: string;
    title: string;
    location: string;
    status?: string;
    custodyStatus: string | null;
    custodian: { name: string; username: string | null } | null;
    images: { url: string }[];
  };
  other: { name: string; username: string | null; image: string | null } | null;
};

type OwnReport = { id: string; reason: string; description: string; createdAt: string };

export default function ClaimConversation({ claimId, viewerId }: { claimId: string; viewerId: string }) {
  const [claim, setClaim] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [code, setCode] = useState("");
  const [collectionOpen, setCollectionOpen] = useState(false);
  const [collectionLocation, setCollectionLocation] = useState("");
  const [collectionInstructions, setCollectionInstructions] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  const [ownReport, setOwnReport] = useState<OwnReport | null>(null);
  const pollInFlight = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const prevMessageCountRef = useRef(0);

  const load = useCallback(async () => {
    const response = await fetch(`/api/claims/${claimId}/messages`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message ?? "Unable to load this conversation.");
    setClaim(result.claim);
    setMessages(result.messages);
    if (result.claim.viewerRole === "CLAIMANT" && result.claim.status === "APPROVED") {
      const codeResponse = await fetch(`/api/claims/${claimId}/recovery-code`, { cache: "no-store" });
      if (codeResponse.ok) {
        const codeData = await codeResponse.json();
        setRecoveryCode(codeData.code);
      } else {
        setRecoveryCode("");
      }
    } else {
      setRecoveryCode("");
    }
    const reportResponse = await fetch(`/api/claims/${claimId}/reports`, { cache: "no-store" });
    if (reportResponse.ok) {
      const reportData = await reportResponse.json();
      setOwnReport(reportData.report ?? null);
    }
  }, [claimId]);

  useEffect(() => {
    function refreshVisibleConversation() {
      if (document.visibilityState !== "visible" || pollInFlight.current) return;
      pollInFlight.current = true;
      void load()
        .catch((reason: unknown) =>
          setError(reason instanceof Error ? reason.message : "Unable to refresh this conversation."),
        )
        .finally(() => {
          pollInFlight.current = false;
        });
    }
    const initial = window.setTimeout(refreshVisibleConversation, 0);
    const timer = window.setInterval(refreshVisibleConversation, 6000);
    document.addEventListener("visibilitychange", refreshVisibleConversation);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisibleConversation);
    };
  }, [load]);

  useEffect(() => {
    if (messages.length > prevMessageCountRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
    prevMessageCountRef.current = messages.length;
  }, [messages.length]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/claims/${claimId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: text }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "Message could not be sent.");
      setText("");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Message could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  async function runReturnAction(
    action: "approve" | "decline" | "withdraw" | "confirm_handover" | "confirm_receipt",
  ) {
    const prompts: Record<typeof action, string> = {
      approve:
        "Approve this return request? This agrees to proceed with the return discussion and lets you share public collection details.",
      decline: "Decline this return request? The conversation history will remain available.",
      withdraw: "Withdraw your return request? The owner/finder will be notified and the request will close.",
      confirm_handover:
        "Confirm that you have physically handed over the item? The return finishes once the requester also confirms receipt.",
      confirm_receipt:
        "Confirm that you have physically received the item? Only confirm after holding the item.",
    };
    if (!window.confirm(prompts[action])) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/claims/${claimId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "This action could not be completed.");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "This action could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  async function saveCollectionDetails(event: FormEvent) {
    event.preventDefault();
    if (busy || collectionLocation.trim().length < 3) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/claims/${claimId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "share_collection",
          collectionLocation: collectionLocation.trim(),
          ...(collectionInstructions.trim()
            ? { collectionInstructions: collectionInstructions.trim() }
            : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "Collection details could not be saved.");
      setCollectionOpen(false);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Collection details could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function recover(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/claims/${claimId}/recover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "Recovery could not be confirmed.");
      setCode("");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Recovery could not be confirmed.");
    } finally {
      setBusy(false);
    }
  }

  async function report(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      const response = await fetch(`/api/claims/${claimId}/reports`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "Report could not be sent.");
      setReportOpen(false);
      setError("Your report was sent to REVOK admins for review.");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Report could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  async function withdrawReport() {
    if (!window.confirm("Withdraw your report? It will be removed from the admin review queue.")) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/claims/${claimId}/reports`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "Report could not be withdrawn.");
      setOwnReport(null);
      setError(result.message ?? "Your report was withdrawn.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Report could not be withdrawn.");
    } finally {
      setBusy(false);
    }
  }

  if (!claim) {
    return (
      <main className={`claim-conversation-page ${styles.conversation}`}>
        <p>{error || "Loading conversation…"}</p>
      </main>
    );
  }

  const closed = ["CANCELLED", "REJECTED", "RECOVERED"].includes(claim.status);
  const isHolder = claim.viewerRole === "FINDER" || claim.viewerRole === "CUSTODIAN";
  const isRequester = claim.viewerRole === "CLAIMANT";
  const stage = getReturnProgressStage(claim);
  const backHref = isHolder ? "/dashboard/claims?view=received" : "/dashboard/claims?view=sent";

  const primaryHeaderAction =
    claim.viewerRole !== "ADMIN" && !closed
      ? claim.status === "PENDING" && isHolder
        ? {
            label: "Approve Return Request",
            onClick: () => void runReturnAction("approve"),
          }
        : claim.status === "APPROVED" && isHolder && !claim.handedOverAt
          ? {
              label: "Confirm Handed Over",
              onClick: () => void runReturnAction("confirm_handover"),
            }
          : claim.status === "APPROVED" && isRequester && !claim.receivedAt
            ? {
                label: "Confirm Receipt",
                onClick: () => void runReturnAction("confirm_receipt"),
              }
            : null
      : null;

  return (
    <main className={`claim-conversation-page ${styles.conversation}`}>
      <header className={styles.topHeader}>
        <div className={styles.headerRow}>
          <Link href={backHref} className={`button button-outline ${styles.backBtn}`} aria-label="Back to return requests">
            ← Back
          </Link>
          {claim.item.images[0] ? (
            <Image
              className={styles.thumb}
              src={claim.item.images[0].url}
              width={48}
              height={48}
              unoptimized
              alt=""
            />
          ) : (
            <span className={styles.thumbPlaceholder} aria-hidden="true">
              ✳
            </span>
          )}
          <div className={styles.headerMeta}>
            <div className={styles.headerTitleLine}>
              <Link
                href={`/items/${claim.itemType.toLowerCase()}/${encodeURIComponent(claim.item.id)}`}
                className={styles.itemTitleLink}
              >
                <h1>{claim.item.title}</h1>
              </Link>
              <ClaimStatusBadge
                status={claim.status}
                custodyStatus={claim.item.custodyStatus}
                collectionSharedAt={claim.collectionSharedAt}
                collectionLocation={claim.collectionLocation}
                handedOverAt={claim.handedOverAt}
                receivedAt={claim.receivedAt}
              />
            </div>
            <p className={styles.otherUserLine}>
              {claim.other?.name ?? "REVOK user"}
              {claim.other?.username ? ` · @${claim.other.username}` : ""} ·{" "}
              {claim.itemType === "FOUND" ? "Found item" : "Lost item"}
            </p>
          </div>
          {primaryHeaderAction && (
            <button
              type="button"
              className={`button button-primary ${styles.headerActionBtn}`}
              disabled={busy}
              onClick={primaryHeaderAction.onClick}
            >
              {primaryHeaderAction.label}
            </button>
          )}
        </div>

        {claim.status !== "REJECTED" && claim.status !== "CANCELLED" && (
          <ol className={styles.progressStepper} aria-label="Return progress">
            {RETURN_PROGRESS_STEPS.map((stepLabel, index) => {
              const stepNum = index + 1;
              const isDone = claim.status === "RECOVERED" ? true : stepNum < stage;
              const isCurrent = claim.status !== "RECOVERED" && stepNum === stage;
              return (
                <li
                  key={stepLabel}
                  className={`${styles.progressStep}${isDone ? ` ${styles.isDone}` : ""}${isCurrent ? ` ${styles.isCurrent}` : ""}`}
                >
                  <span className={styles.stepDot} aria-hidden="true">
                    {isDone ? "✓" : stepNum}
                  </span>
                  <span className={styles.stepLabel}>{stepLabel}</span>
                </li>
              );
            })}
          </ol>
        )}
      </header>

      <section className={styles.contextCards} aria-label="Return request details">
        {claim.explanation && (
          <div className={styles.infoBanner}>
            <strong>Ownership explanation</strong>
            <p>{claim.explanation}</p>
          </div>
        )}

        {(claim.collectionLocation || claim.collectionInstructions) && (
          <div className={styles.collectionBanner}>
            <strong>Public collection details</strong>
            {claim.collectionLocation && <p>Location: {claim.collectionLocation}</p>}
            {claim.collectionInstructions && <p>Instructions: {claim.collectionInstructions}</p>}
          </div>
        )}

        {claim.item.custodyStatus === "WITH_STEWARD" && claim.item.custodian && (
          <div className={styles.infoBanner}>
            <strong>Safe-Keeper custody</strong>
            <p>
              Currently held by {claim.item.custodian.name}
              {claim.item.custodian.username ? ` (@${claim.item.custodian.username})` : ""}.
            </p>
          </div>
        )}

        {recoveryCode && (
          <section className={`recovery-code-panel ${styles.recoveryPanel}`}>
            <strong>Your one-time recovery code: {recoveryCode}</strong>
            <p>Optional backup verification if handing over through a Safe-Keeper desk.</p>
            <button
              type="button"
              className="button button-outline"
              onClick={() => void navigator.clipboard.writeText(recoveryCode)}
            >
              Copy code
            </button>
          </section>
        )}
      </section>

      <section className={`claim-chat ${styles.chatShell}`} aria-label="Private return conversation">
        <div className={`claim-chat-messages ${styles.chatMessages}`}>
          {messages.length ? (
            messages.map((message) => {
              const isSystem = message.type === "SYSTEM";
              const isMine = !isSystem && message.senderId === viewerId;
              return (
                <article
                  key={message.id}
                  className={
                    isSystem
                      ? styles.systemBubble
                      : `claim-chat-message ${isMine ? "mine" : "theirs"} ${isMine ? styles.bubbleMine : styles.bubbleTheirs}`
                  }
                >
                  <p>{message.content}</p>
                  <small>
                    {isSystem
                      ? new Date(message.createdAt).toLocaleString()
                      : `${isMine ? "You" : message.sender.name} · ${new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
                  </small>
                </article>
              );
            })
          ) : (
            <p className={styles.emptyMessages}>No messages yet. Start coordinating the return below.</p>
          )}
          <div ref={messagesEndRef} />
        </div>

        {!closed && claim.viewerRole !== "ADMIN" && (
          <form className={`claim-chat-compose ${styles.composeBar}`} onSubmit={send}>
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={2000}
              rows={1}
              placeholder="Write a message about this return…"
              aria-label="Message"
              required
            />
            <button className={`button button-primary ${styles.sendBtn}`} disabled={busy || !text.trim()}>
              Send
            </button>
          </form>
        )}
      </section>

      {claim.viewerRole !== "ADMIN" && (
        <section className={`claim-action-panel ${styles.actionsSection}`} aria-label="Return actions">
          {!closed && (
            <div className={styles.actionStack}>
              {claim.status === "PENDING" && isHolder && (
                <div className="button-row">
                  <button
                    type="button"
                    className="button button-primary"
                    disabled={busy}
                    onClick={() => void runReturnAction("approve")}
                  >
                    Approve Return Request
                  </button>
                  <button
                    type="button"
                    className="button button-outline"
                    disabled={busy}
                    onClick={() => void runReturnAction("decline")}
                  >
                    Decline
                  </button>
                </div>
              )}

              {claim.status === "APPROVED" && isHolder && (
                <div className={styles.approvedControls}>
                  <div className="button-row">
                    <button
                      type="button"
                      className="button button-outline"
                      disabled={busy}
                      onClick={() => {
                        setCollectionLocation(claim.collectionLocation ?? "");
                        setCollectionInstructions(claim.collectionInstructions ?? "");
                        setCollectionOpen((prev) => !prev);
                      }}
                    >
                      {claim.collectionLocation ? "Update collection details" : "Share public collection details"}
                    </button>
                    <button
                      type="button"
                      className="button button-primary"
                      disabled={busy || Boolean(claim.handedOverAt)}
                      onClick={() => void runReturnAction("confirm_handover")}
                    >
                      {claim.handedOverAt ? "Step A: Handover confirmed ✓" : "Step A: Confirm item handed over"}
                    </button>
                  </div>

                  {collectionOpen && (
                    <form className={styles.collectionForm} onSubmit={saveCollectionDetails}>
                      <label>
                        Public collection location
                        <input
                          type="text"
                          required
                          minLength={3}
                          maxLength={180}
                          value={collectionLocation}
                          onChange={(e) => setCollectionLocation(e.target.value)}
                          placeholder="e.g. Main Library reception desk"
                        />
                      </label>
                      <label>
                        Safe collection instructions (optional)
                        <textarea
                          rows={2}
                          maxLength={500}
                          value={collectionInstructions}
                          onChange={(e) => setCollectionInstructions(e.target.value)}
                          placeholder="e.g. Available between 1:00 PM and 2:00 PM near security counter."
                        />
                      </label>
                      <div className="button-row">
                        <button type="submit" className="button button-primary" disabled={busy}>
                          Save &amp; notify requester
                        </button>
                        <button
                          type="button"
                          className="button button-outline"
                          onClick={() => setCollectionOpen(false)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}

                  {claim.item.custodyStatus === "WITH_STEWARD" && (
                    <form className="recovery-verify-form" onSubmit={recover}>
                      <label>
                        Verify Safe-Keeper recovery code
                        <input
                          value={code}
                          onChange={(event) => setCode(event.target.value)}
                          minLength={16}
                          maxLength={16}
                          autoCapitalize="characters"
                          placeholder="16-character code"
                          required
                        />
                      </label>
                      <button className="button button-outline" disabled={busy}>
                        Verify code
                      </button>
                    </form>
                  )}
                </div>
              )}

              {claim.status === "APPROVED" && isRequester && (
                <div className="button-row">
                  <button
                    type="button"
                    className="button button-primary"
                    disabled={busy || Boolean(claim.receivedAt)}
                    onClick={() => void runReturnAction("confirm_receipt")}
                  >
                    {claim.receivedAt ? "Step B: Receipt confirmed ✓" : "Step B: Confirm item received"}
                  </button>
                </div>
              )}

              {isRequester && !claim.handedOverAt && !claim.receivedAt && (
                <div className="button-row">
                  <button
                    type="button"
                    className="button button-outline"
                    disabled={busy}
                    onClick={() => void runReturnAction("withdraw")}
                  >
                    Withdraw request
                  </button>
                </div>
              )}
            </div>
          )}

          <div className={styles.safetyFooter}>
            <small>
              A return request is not proof of ownership. Both physical handover and receipt confirmation are required to mark an item returned.
            </small>
            {!ownReport && (
              <button
                type="button"
                className="button button-outline"
                onClick={() => setReportOpen((value) => !value)}
              >
                Report issue to Admin
              </button>
            )}
          </div>
        </section>
      )}

      {ownReport && (
        <section className="claim-action-panel claim-own-report">
          <strong>You reported this conversation</strong>
          <p>
            <b>Reason:</b> {ownReport.reason}
          </p>
          <p>{ownReport.description}</p>
          <small>
            Sent {new Date(ownReport.createdAt).toLocaleString()}. Visible to REVOK admins for review.
          </small>
          <button
            className="button button-outline"
            type="button"
            disabled={busy}
            onClick={() => void withdrawReport()}
          >
            Withdraw report
          </button>
        </section>
      )}

      {reportOpen && (
        <form className="claim-report-form" onSubmit={report}>
          <label>
            Reason
            <select name="reason" required>
              <option value="">Choose a reason</option>
              {[
                "Misleading information",
                "Suspicious ownership claim",
                "Refused to return the item after approval",
                "Item handed over to another person without explanation",
                "Harassment or abusive messages",
                "Suspected scam",
                "Other",
              ].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            What happened?
            <textarea name="description" minLength={20} maxLength={3000} required />
          </label>
          <button className="button button-primary" disabled={busy}>
            Send report
          </button>
        </form>
      )}

      {error && (
        <p className="auth-message" role="status">
          {error}
        </p>
      )}
    </main>
  );
}
