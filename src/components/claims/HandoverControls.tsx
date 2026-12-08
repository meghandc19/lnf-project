"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import HandoverCredentialCard, { type HandoverCredentialSummary } from "@/components/claims/HandoverCredentialCard";

const HandoverQrScanner = dynamic(() => import("@/components/claims/HandoverQrScanner"), {
  ssr: false,
  loading: () => <p className="notice-card" role="status">Starting QR scanner…</p>,
});

type Custodian = { id: string; name: string; custodyLocation: string | null };
type HandoverRequest = {
  id: string;
  status: string;
  custodyLocationSnapshot?: string | null;
  credentialsExpiresAt?: string | null;
  codeAttempts?: number;
  foundItem: { id: string; title: string; location: string; category: { name: string }; images: { url: string }[] };
  finder: { name: string; username: string | null };
};
type CustodyItem = {
  id: string;
  title: string;
  description: string;
  location: string;
  status: string;
  custodyStatus: string | null;
  custodyLocation: string | null;
  custodyReceivedAt: string | null;
  foundAt: string;
  category: { name: string };
  images: { url: string }[];
  user: { name: string; username: string | null } | null;
};
type CustodyClaim = {
  id: string;
  status: string;
  user: { name: string; username: string | null };
  foundItem: { title: string };
};

type ResolvedHandover = {
  id: string;
  credentialType: "qr" | "code";
  credentialValue: string;
  custodyLocation: string | null;
  foundItem: {
    id: string;
    title: string;
    description: string;
    location: string;
    foundAt: string;
    createdAt: string;
    category: { name: string };
    images: { url: string }[];
  };
  finder: {
    name: string;
    username: string | null;
  };
};

async function readResponse(response: Response) {
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      typeof result.message === "string" ? result.message : "Could not load handover information.",
    );
  }
  return result;
}

export function HandoverButton({ foundItemId }: { foundItemId: string }) {
  const [custodians, setCustodians] = useState<Custodian[]>([]);
  const [selected, setSelected] = useState("");
  const [message, setMessage] = useState("");
  const [handover, setHandover] = useState<HandoverCredentialSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void fetch("/api/handovers", { cache: "no-store" })
      .then(readResponse)
      .then((result) => {
        if (active) setCustodians(result.stewards ?? []);
      })
      .catch((error: unknown) => {
        if (active) setMessage(error instanceof Error ? error.message : "Could not load available Safe-Keepers.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function submit() {
    if (busy || !selected) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/handovers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ foundItemId, stewardId: selected }),
      });
      const result = await readResponse(response);
      if (result.handover) setHandover(result.handover);
      setMessage(result.message ?? "Handover request sent. Custody changes only after the Safe-Keeper confirms physical receipt.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not send the handover request.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <small role="status">Loading available REVOK Safe-Keepers...</small>;
  if (!custodians.length) {
    return <small role={message ? "alert" : "status"}>{message || "No REVOK Safe-Keepers are currently available."}</small>;
  }

  return (
    <div className="handover-controls">
      {!handover ? (
        <>
          <label>
            Give it to a Safe-Keeper
            <select value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="">Choose a REVOK Safe-Keeper</option>
              {custodians.map((custodian) => (
                <option key={custodian.id} value={custodian.id}>
                  {custodian.custodyLocation ? `${custodian.custodyLocation} — Safe-Keeper: ${custodian.name}` : `Safe-Keeper: ${custodian.name}`}
                </option>
              ))}
            </select>
          </label>
          <button className="button button-outline" disabled={busy || !selected} onClick={() => void submit()}>
            {busy ? "Sending..." : "Request Safe-Keeper handover"}
          </button>
        </>
      ) : (
        <HandoverCredentialCard handover={handover} />
      )}
      {message && <small role="status">{message}</small>}
    </div>
  );
}

export default function StewardDashboard({ autoOpenScanner = false }: { autoOpenScanner?: boolean }) {
  const [requests, setRequests] = useState<HandoverRequest[]>([]);
  const [itemsInCustody, setItemsInCustody] = useState<CustodyItem[]>([]);
  const [claims, setClaims] = useState<CustodyClaim[]>([]);
  const [message, setMessage] = useState("");
  const [scannerError, setScannerError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [scannerOpen, setScannerOpen] = useState(autoOpenScanner);
  const [codeInputs, setCodeInputs] = useState<Record<string, string>>({});
  const [resolved, setResolved] = useState<ResolvedHandover | null>(null);
  const [objectFilter, setObjectFilter] = useState<"all" | "received" | "awaiting" | "returned">("all");
  const [friendStatus, setFriendStatus] = useState<Record<string, string>>({});
  const [quickCodeId, setQuickCodeId] = useState("");
  const [quickCode, setQuickCode] = useState("");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editLocation, setEditLocation] = useState("");

  function startEditItem(item: CustodyItem) {
    setEditingItemId(item.id);
    setEditTitle(item.title);
    setEditDescription(item.description);
    setEditLocation(item.location);
    setMessage("");
  }

  async function saveEditItem(itemId: string) {
    if (busyId) return;
    setBusyId(`edit-${itemId}`);
    setMessage("");
    try {
      const response = await fetch(`/api/items/${encodeURIComponent(itemId)}?type=FOUND`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: editTitle.trim(),
          description: editDescription.trim(),
          location: editLocation.trim(),
        }),
      });
      await readResponse(response);
      setEditingItemId(null);
      setMessage("Item details updated. The finder's report now reflects these changes.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update item details.");
    } finally {
      setBusyId("");
    }
  }

  async function addFinderAsFriend(username: string) {
    if (!username || friendStatus[username] === "sending") return;
    setFriendStatus((prev) => ({ ...prev, [username]: "sending" }));
    try {
      const response = await fetch("/api/account/friends", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof result.message === "string" ? result.message : "Could not send friend request.");
      setFriendStatus((prev) => ({ ...prev, [username]: result.message ?? "Friend request sent." }));
    } catch (error) {
      setFriendStatus((prev) => ({
        ...prev,
        [username]: error instanceof Error ? error.message : "Could not send friend request.",
      }));
    }
  }

  async function load() {
    try {
      const result = await readResponse(await fetch("/api/handovers", { cache: "no-store" }));
      setRequests(result.requests ?? []);
      setItemsInCustody(result.itemsInCustody ?? []);
      setClaims(result.claims ?? []);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load handover information.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function resolveByQr(qrToken: string) {
    if (!qrToken.trim() || busyId) return;
    setBusyId("qr-resolve");
    setScannerError("");
    setMessage("");
    try {
      const response = await fetch("/api/handovers/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ qrToken: qrToken.trim() }),
      });
      const result = await readResponse(response);
      setResolved({
        id: result.handover.id,
        credentialType: "qr",
        credentialValue: qrToken.trim(),
        custodyLocation: result.handover.custodyLocation,
        foundItem: result.handover.foundItem,
        finder: result.handover.finder,
      });
      setScannerOpen(false);
      setMessage("QR credential verified. Inspect the item details below and click Confirm Physical Receipt.");
    } catch (error) {
      setResolved(null);
      const errMsg = error instanceof Error ? error.message : "Could not verify QR credential.";
      setScannerError(errMsg);
      setMessage(errMsg);
    } finally {
      setBusyId("");
    }
  }

  async function resolveByCode(handoverId: string, codeOverride?: string) {
    const code = (codeOverride ?? codeInputs[handoverId] ?? "").trim();
    if (!/^\d{4}$/.test(code) || busyId) {
      const errMsg = "Enter the 4-digit backup handover code.";
      setScannerError(errMsg);
      setMessage(errMsg);
      return;
    }
    setBusyId(handoverId);
    setScannerError("");
    setMessage("");
    try {
      const response = await fetch("/api/handovers/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handoverId, backupCode: code }),
      });
      const result = await readResponse(response);
      setResolved({
        id: result.handover.id,
        credentialType: "code",
        credentialValue: code,
        custodyLocation: result.handover.custodyLocation,
        foundItem: result.handover.foundItem,
        finder: result.handover.finder,
      });
      setScannerOpen(false);
      setMessage("4-digit code verified. Inspect the item details below and click Confirm Physical Receipt.");
    } catch (error) {
      setResolved(null);
      const errMsg = error instanceof Error ? error.message : "Could not verify the handover code.";
      setScannerError(errMsg);
      setMessage(errMsg);
      await load();
    } finally {
      setBusyId("");
    }
  }

  async function confirmReceipt() {
    if (!resolved || busyId) return;
    setBusyId(resolved.id);
    setMessage("");
    try {
      const payload =
        resolved.credentialType === "qr"
          ? { id: resolved.id, action: "accept", qrToken: resolved.credentialValue }
          : { id: resolved.id, action: "accept", backupCode: resolved.credentialValue };
      const response = await fetch("/api/handovers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      await readResponse(response);
      setResolved(null);
      setMessage("Physical receipt confirmed. The item is now in your custody.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not confirm physical receipt.");
    } finally {
      setBusyId("");
    }
  }

  async function decline(id: string) {
    if (busyId) return;
    if (!window.confirm("Decline this item handover?")) return;
    setBusyId(id);
    setMessage("");
    try {
      const response = await fetch("/api/handovers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action: "decline" }),
      });
      await readResponse(response);
      if (resolved?.id === id) setResolved(null);
      setMessage("Handover declined.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update the handover.");
    } finally {
      setBusyId("");
    }
  }

  const pendingRequests = requests.filter((req) => req.status === "PENDING");
  const effectiveQuickCodeId = pendingRequests.some((req) => req.id === quickCodeId)
    ? quickCodeId
    : (pendingRequests[0]?.id ?? "");

  return (
    <section className="dashboard-claims" id="custodian-handover">
      <div className="dashboard-section-heading">
        <div>
          <h2>Safe-Keeper Dashboard</h2>
          <p>
            Pending handover requests: <strong>{pendingRequests.length}</strong>
          </p>
        </div>
        <div className="button-row">
          <button
            className="button button-primary"
            type="button"
            onClick={() => {
              setScannerError("");
              setScannerOpen((open) => !open);
            }}
          >
            {scannerOpen ? "Close QR Scanner" : "Scan QR Code"}
          </button>
          <Link className="button button-outline" href="/handover">
            Full Safe-Keeper desk
          </Link>
        </div>
      </div>

      {!scannerOpen && pendingRequests.length > 0 && (
        <form
          className="notice-card"
          style={{ marginBottom: "14px", display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}
          onSubmit={(event) => {
            event.preventDefault();
            if (effectiveQuickCodeId && /^\d{4}$/.test(quickCode)) {
              void resolveByCode(effectiveQuickCodeId, quickCode);
            }
          }}
        >
          <strong style={{ marginRight: "4px" }}>Quick 4-digit code:</strong>
          {pendingRequests.length > 1 && (
            <select
              aria-label="Select pending handover item"
              value={effectiveQuickCodeId}
              onChange={(event) => setQuickCodeId(event.target.value)}
              disabled={Boolean(busyId)}
            >
              {pendingRequests.map((req) => (
                <option key={req.id} value={req.id}>
                  {req.foundItem.title} ({req.finder.name})
                </option>
              ))}
            </select>
          )}
          <input
            type="text"
            inputMode="numeric"
            maxLength={4}
            aria-label="Enter 4-digit handover code"
            placeholder="4-digit code"
            value={quickCode}
            onChange={(event) => setQuickCode(event.target.value.replace(/\D/g, "").slice(0, 4))}
            style={{ width: "130px" }}
            disabled={Boolean(busyId)}
          />
          <button
            type="submit"
            className="button button-primary"
            disabled={Boolean(busyId) || !effectiveQuickCodeId || quickCode.length !== 4}
          >
            {busyId === effectiveQuickCodeId ? "Verifying..." : "Verify code"}
          </button>
        </form>
      )}

      {message && <p className="auth-message" role="status">{message}</p>}

      {scannerOpen && (
        <HandoverQrScanner
          pendingRequests={pendingRequests}
          busy={Boolean(busyId)}
          errorMessage={scannerError}
          onScanQr={(qrToken) => void resolveByQr(qrToken)}
          onSubmitCode={(handoverId, code) => void resolveByCode(handoverId, code)}
          onClose={() => setScannerOpen(false)}
        />
      )}

      {resolved && (
        <article className="notice-card" style={{ marginBottom: "18px" }} aria-label="Handover confirmation details">
          <strong>Verify item before confirming physical receipt</strong>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", alignItems: "flex-start", marginBlock: "10px" }}>
            {resolved.foundItem.images[0]?.url && (
              <Image
                src={resolved.foundItem.images[0].url}
                width={140}
                height={110}
                alt={resolved.foundItem.title}
                unoptimized
                style={{ borderRadius: "10px", objectFit: "cover" }}
              />
            )}
            <dl className="item-detail-facts" style={{ margin: 0, flex: "1 1 260px" }}>
              <div><dt>Item</dt><dd>{resolved.foundItem.title} ({resolved.foundItem.category.name})</dd></div>
              <div><dt>Description</dt><dd>{resolved.foundItem.description}</dd></div>
              <div><dt>Original report date</dt><dd>{new Date(resolved.foundItem.createdAt).toLocaleString()}</dd></div>
              <div><dt>Found date &amp; time</dt><dd>{new Date(resolved.foundItem.foundAt).toLocaleString()}</dd></div>
              <div><dt>Found location</dt><dd>{resolved.foundItem.location}</dd></div>
              <div>
                <dt>Finder</dt>
                <dd>
                  {resolved.finder.name}
                  {resolved.finder.username ? ` · @${resolved.finder.username}` : ""}
                </dd>
              </div>
              <div><dt>Collection location</dt><dd>{resolved.custodyLocation || "Assigned Safe-Keeper location"}</dd></div>
            </dl>
          </div>
          <div className="button-row">
            <button
              className="button button-primary"
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => void confirmReceipt()}
            >
              {busyId === resolved.id ? "Confirming..." : "Confirm Physical Receipt"}
            </button>
            <button className="button button-outline" type="button" onClick={() => setResolved(null)}>
              Cancel
            </button>
          </div>
        </article>
      )}

      <h3>Items Awaiting Handover ({pendingRequests.length})</h3>
      {loading ? (
        <div className="dashboard-claim-card" aria-busy="true">
          <div className="loading-line" style={{ width: "55%", height: "16px", margin: "0 0 6px" }} />
          <div className="loading-line" style={{ width: "80%", height: "12px", margin: 0 }} />
        </div>
      ) : pendingRequests.length ? pendingRequests.map((request) => (
        <article className="dashboard-claim-card" key={request.id}>
          <strong>{request.foundItem.title}</strong>
          <span>{request.foundItem.category.name} · {request.foundItem.location}</span>
          <span>
            Requested by {request.finder.name}{request.finder.username ? ` · @${request.finder.username}` : ""}
            {request.custodyLocationSnapshot ? ` · At ${request.custodyLocationSnapshot}` : ""}
          </span>
          <div className="button-row">
            <input
              type="text"
              inputMode="numeric"
              maxLength={4}
              aria-label={`4-digit handover code for ${request.foundItem.title}`}
              placeholder="4-digit code"
              value={codeInputs[request.id] ?? ""}
              onChange={(event) =>
                setCodeInputs((prev) => ({
                  ...prev,
                  [request.id]: event.target.value.replace(/\D/g, "").slice(0, 4),
                }))
              }
              style={{ width: "120px" }}
            />
            <button
              className="button button-primary"
              type="button"
              disabled={Boolean(busyId) || (codeInputs[request.id] ?? "").length !== 4}
              onClick={() => void resolveByCode(request.id)}
            >
              {busyId === request.id ? "Verifying..." : "Verify code"}
            </button>
            <button
              className="button button-outline"
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => void decline(request.id)}
            >
              Decline
            </button>
          </div>
        </article>
      )) : !message && <p>No pending handover requests.</p>}

      <div id="safe-keeper-objects" style={{ marginTop: "18px" }}>
        <div className="dashboard-section-heading" style={{ marginBottom: "10px" }}>
          <h3>Safe-Keeper Objects ({itemsInCustody.length + pendingRequests.length})</h3>
          <div className="button-row" style={{ gap: "6px" }}>
            <button type="button" style={{ minHeight: "36px", padding: "0 11px", fontSize: "12px" }} className={`button ${objectFilter === "all" ? "button-primary" : "button-outline"}`} onClick={() => setObjectFilter("all")}>All</button>
            <button type="button" style={{ minHeight: "36px", padding: "0 11px", fontSize: "12px" }} className={`button ${objectFilter === "received" ? "button-primary" : "button-outline"}`} onClick={() => setObjectFilter("received")}>Received</button>
            <button type="button" style={{ minHeight: "36px", padding: "0 11px", fontSize: "12px" }} className={`button ${objectFilter === "awaiting" ? "button-primary" : "button-outline"}`} onClick={() => setObjectFilter("awaiting")}>Awaiting</button>
            <button type="button" style={{ minHeight: "36px", padding: "0 11px", fontSize: "12px" }} className={`button ${objectFilter === "returned" ? "button-primary" : "button-outline"}`} onClick={() => setObjectFilter("returned")}>Returned</button>
          </div>
        </div>
        {loading ? (
          <div className="dashboard-claim-card" aria-busy="true">
            <div className="loading-line" style={{ width: "60%", height: "16px", margin: "0 0 8px" }} />
            <div className="loading-line" style={{ width: "85%", height: "12px", margin: 0 }} />
          </div>
        ) : (() => {
          const receivedItems = itemsInCustody.filter((item) => item.custodyStatus === "WITH_STEWARD" && item.status !== "RECOVERED");
          const returnedItems = itemsInCustody.filter((item) => item.custodyStatus === "HANDED_OVER" || item.status === "RECOVERED");
          const shownCustodyItems =
            objectFilter === "received"
              ? receivedItems
              : objectFilter === "returned"
                ? returnedItems
                : objectFilter === "awaiting"
                  ? []
                  : itemsInCustody;
          const shownAwaiting = objectFilter === "all" || objectFilter === "awaiting" ? pendingRequests : [];
          if (!shownCustodyItems.length && !shownAwaiting.length) {
            return !message ? <p>No items in this Safe-Keeper Objects view.</p> : null;
          }
          return (
            <div style={{ display: "grid", gap: "10px" }}>
              {shownCustodyItems.map((item) => {
                const isReturned = item.custodyStatus === "HANDED_OVER" || item.status === "RECOVERED";
                const finderUsername = item.user?.username ?? null;
                const friendNote = finderUsername ? friendStatus[finderUsername] : undefined;
                return (
                  <article className="dashboard-claim-card" key={item.id} style={{ padding: "12px", borderRadius: "12px" }}>
                    <div style={{ display: "flex", gap: "12px", alignItems: "flex-start" }}>
                      {item.images[0]?.url ? (
                        <Image
                          src={item.images[0].url}
                          width={68}
                          height={68}
                          loading="lazy"
                          decoding="async"
                          alt={item.title}
                          unoptimized
                          style={{ width: "68px", height: "68px", flex: "0 0 68px", borderRadius: "10px", objectFit: "cover", background: "#eff7f0" }}
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          style={{ display: "grid", placeItems: "center", width: "68px", height: "68px", flex: "0 0 68px", borderRadius: "10px", background: "#eff7f0", color: "var(--green)", fontSize: "22px" }}
                        >
                          ✳
                        </span>
                      )}
                      <div style={{ flex: "1 1 0", minWidth: 0, display: "grid", gap: "3px" }}>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                          <strong style={{ fontSize: "15px" }}>{item.title}</strong>
                          <span className="status-chip">{isReturned ? "Returned" : "Received"}</span>
                        </div>
                        <span style={{ fontSize: "13px" }}>{item.category.name} · {item.description}</span>
                        <small>
                          Found {new Date(item.foundAt).toLocaleDateString()} at {item.location}
                          {item.custodyReceivedAt ? ` · Received ${new Date(item.custodyReceivedAt).toLocaleString()}` : ""}
                        </small>
                        <small>
                          Desk: {item.custodyLocation || "Assigned Safe-Keeper location"}
                          {item.user ? ` · Finder: ${item.user.name}${finderUsername ? ` (@${finderUsername})` : ""}` : ""}
                        </small>
                      </div>
                    </div>
                    <div className="safe-keeper-action-grid">
                      <Link className="button button-outline" href={`/items/found/${encodeURIComponent(item.id)}`}>Item details</Link>
                      <Link className="button button-outline" href={`/dashboard/reports/found/${encodeURIComponent(item.id)}/communications`}>Message finder</Link>
                      {!isReturned && (
                        <button
                          type="button"
                          className="button button-outline"
                          disabled={Boolean(busyId)}
                          onClick={() => (editingItemId === item.id ? setEditingItemId(null) : startEditItem(item))}
                        >
                          {editingItemId === item.id ? "Cancel edit" : "Edit item"}
                        </button>
                      )}
                      {finderUsername && (
                        <button
                          type="button"
                          className="button button-outline"
                          disabled={friendNote === "sending"}
                          onClick={() => void addFinderAsFriend(finderUsername)}
                        >
                          {friendNote && friendNote !== "sending" ? friendNote : friendNote === "sending" ? "Sending..." : "Add Friend"}
                        </button>
                      )}
                    </div>
                        {editingItemId === item.id && (
                          <form
                            style={{ marginTop: "10px", display: "grid", gap: "8px", padding: "10px", borderRadius: "10px", background: "#f5faf6", border: "1px solid var(--line)" }}
                            onSubmit={(event) => {
                              event.preventDefault();
                              void saveEditItem(item.id);
                            }}
                          >
                            <label className="auth-field">
                              Item name
                              <input type="text" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} minLength={3} maxLength={120} required />
                            </label>
                            <label className="auth-field">
                              Found location
                              <input type="text" value={editLocation} onChange={(e) => setEditLocation(e.target.value)} minLength={3} maxLength={160} required />
                            </label>
                            <label className="auth-field">
                              Description
                              <textarea rows={3} value={editDescription} onChange={(e) => setEditDescription(e.target.value)} minLength={10} maxLength={1000} required />
                            </label>
                            <div className="button-row">
                              <button className="button button-primary" type="submit" disabled={Boolean(busyId)}>
                                {busyId === `edit-${item.id}` ? "Saving..." : "Save item changes"}
                              </button>
                              <button className="button button-outline" type="button" onClick={() => setEditingItemId(null)}>
                                Cancel
                              </button>
                            </div>
                          </form>
                        )}
                  </article>
                );
              })}
              {shownAwaiting.map((req) => (
                <article className="dashboard-claim-card" key={`awaiting-${req.id}`}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                    <strong>{req.foundItem.title}</strong>
                    <span className="status-chip">Awaiting handover</span>
                  </div>
                  <span>{req.foundItem.category.name} · Found at {req.foundItem.location}</span>
                  <small>
                    Finder: {req.finder.name}{req.finder.username ? ` (@${req.finder.username})` : ""}
                    {req.custodyLocationSnapshot ? ` · Collection location: ${req.custodyLocationSnapshot}` : ""}
                  </small>
                  <div className="button-row" style={{ marginTop: "6px" }}>
                    <Link className="button button-outline" href={`/items/found/${encodeURIComponent(req.foundItem.id)}`}>View item details</Link>
                    <Link className="button button-outline" href={`/dashboard/reports/found/${encodeURIComponent(req.foundItem.id)}/communications`}>Message finder</Link>
                  </div>
                </article>
              ))}
            </div>
          );
        })()}
      </div>

      <h3>Claims for items in your custody</h3>
      {loading ? null : claims.length ? claims.map((claim) => (
        <article className="dashboard-claim-card" key={claim.id}>
          <strong>{claim.foundItem.title}</strong>
          <span>Claim from {claim.user.name}{claim.user.username ? ` · @${claim.user.username}` : ""} · {claim.status.toLowerCase()}</span>
          <Link className="button button-outline" href={`/claims/${encodeURIComponent(claim.id)}`}>Open private conversation</Link>
        </article>
      )) : !message && <p>No active claims for items in your custody.</p>}
    </section>
  );
}
