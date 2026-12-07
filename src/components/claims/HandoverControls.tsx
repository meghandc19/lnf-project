"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import HandoverCredentialCard, { type HandoverCredentialSummary } from "@/components/claims/HandoverCredentialCard";
import HandoverQrScanner from "@/components/claims/HandoverQrScanner";

type Custodian = { id: string; name: string; username: string | null; custodyLocation: string | null };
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
  location: string;
  status: string;
  custodyLocation: string | null;
  custodyReceivedAt: string | null;
  category: { name: string };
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
    phoneNumber: string | null;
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
        if (active) setMessage(error instanceof Error ? error.message : "Could not load available Custodians.");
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
      setMessage(result.message ?? "Handover request sent. Custody changes only after the Custodian confirms receipt.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not send the handover request.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <small role="status">Loading available REVOK Custodians...</small>;
  if (!custodians.length) {
    return <small role={message ? "alert" : "status"}>{message || "No REVOK Custodians are currently available."}</small>;
  }

  return (
    <div className="handover-controls">
      {!handover ? (
        <>
          <label>
            Transfer custody
            <select value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="">Choose a REVOK Custodian</option>
              {custodians.map((custodian) => (
                <option key={custodian.id} value={custodian.id}>
                  {custodian.name}{custodian.custodyLocation ? ` · ${custodian.custodyLocation}` : ""}
                </option>
              ))}
            </select>
          </label>
          <button className="button button-outline" disabled={busy || !selected} onClick={() => void submit()}>
            {busy ? "Sending..." : "Request custodian handover"}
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

  return (
    <section className="dashboard-claims" id="custodian-handover">
      <div className="dashboard-section-heading">
        <div>
          <h2>Custodian Handover Desk</h2>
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
            {scannerOpen ? "Close QR Scanner" : "Accept Handover"}
          </button>
          <Link className="button button-outline" href="/handover">
            Full handover desk
          </Link>
        </div>
      </div>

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
                  {resolved.finder.phoneNumber ? ` · ${resolved.finder.phoneNumber}` : ""}
                </dd>
              </div>
              <div><dt>Collection location</dt><dd>{resolved.custodyLocation || "Assigned custody desk"}</dd></div>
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
      {loading ? <p role="status">Loading handover requests...</p> : requests.length ? requests.map((request) => (
        <article className="dashboard-claim-card" key={request.id}>
          <strong>{request.foundItem.title}</strong>
          <span>{request.foundItem.category.name} · {request.foundItem.location}</span>
          <span>
            Requested by {request.finder.name}{request.finder.username ? ` · @${request.finder.username}` : ""}
            {request.custodyLocationSnapshot ? ` · At ${request.custodyLocationSnapshot}` : ""}
          </span>
          <small>{request.status.toLowerCase()}</small>
          {request.status === "PENDING" && (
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
                Decline handover
              </button>
            </div>
          )}
        </article>
      )) : !message && <p>No custodian handover requests yet.</p>}

      <h3>Items in Your Custody</h3>
      {loading ? null : itemsInCustody.length ? itemsInCustody.map((item) => (
        <article className="dashboard-claim-card" key={item.id}>
          <strong>{item.title}</strong>
          <span>
            {item.category.name} · Found at {item.location}
            {item.custodyLocation ? ` · Stored at ${item.custodyLocation}` : ""}
          </span>
          <small>{item.status.toLowerCase()}</small>
          <Link className="button button-outline" href={`/items/found/${encodeURIComponent(item.id)}`}>View item</Link>
        </article>
      )) : !message && <p>No items currently in your custody.</p>}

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
