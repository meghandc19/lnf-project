"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

type Access = "guest" | "restricted" | "unverified" | "eligible" | "owner";

export default function ClaimForm({
  itemType,
  itemId,
  itemTitle,
  access,
  existingClaim,
}: {
  itemType: "LOST" | "FOUND";
  itemId: string;
  itemTitle: string;
  access: Access;
  existingClaim?: { id: string; status: string } | null;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [createdClaim, setCreatedClaim] = useState<{ id: string; status: string } | null>(
    existingClaim ?? null,
  );
  const callbackURL = `/items/${itemType.toLowerCase()}/${encodeURIComponent(itemId)}`;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || createdClaim) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/claims", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemType,
          itemId,
          ...(itemType === "FOUND" ? { foundItemId: itemId } : { lostItemId: itemId }),
          message,
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (result.claimId) {
          setCreatedClaim({ id: result.claimId, status: "PENDING" });
        }
        setError(result.message ?? "Your return request could not be sent. Please try again.");
        return;
      }
      setCreatedClaim(result.claim);
      setOpen(false);
      setMessage("");
    } catch {
      setError("We could not reach REVOK. Your message is still here; please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (access === "owner") return null;
  if (createdClaim) {
    return (
      <div className="claim-status-box" role="status">
        <p className="claim-status-message">
          Return request submitted ({createdClaim.status.toLowerCase()}).
        </p>
        <Link className="button button-primary" href={`/claims/${encodeURIComponent(createdClaim.id)}`}>
          Open return conversation →
        </Link>
      </div>
    );
  }
  if (access === "guest") {
    return (
      <div className="claim-callout">
        <Link className="button button-primary" href={`/login?callbackURL=${encodeURIComponent(callbackURL)}`}>
          Log in to request return
        </Link>
      </div>
    );
  }
  if (access === "restricted") {
    return <p className="claim-status-message">Your account cannot send return requests right now.</p>;
  }
  if (access === "unverified") {
    return (
      <div className="claim-callout">
        <p>Verify your phone number to send a return request.</p>
        <Link className="button button-primary" href={`/register/complete?callbackURL=${encodeURIComponent(callbackURL)}`}>
          Verify phone
        </Link>
      </div>
    );
  }

  return (
    <div className="claim-panel">
      {!open ? (
        <button
          className="button button-primary"
          type="button"
          onClick={() => {
            setOpen(true);
            setError("");
          }}
        >
          Request Return
        </button>
      ) : (
        <form className="claim-form" onSubmit={submit}>
          <label htmlFor="claim-message">
            Why do you believe this item belongs to you?
          </label>
          <textarea
            id="claim-message"
            value={message}
            minLength={10}
            maxLength={1500}
            required
            rows={4}
            onChange={(event) => setMessage(event.target.value)}
            placeholder={`e.g. “My notebook has a blue boat sticker on the back cover.” Share identifying details about ${itemTitle}.`}
          />
          <p className="claim-safety-note">
            A return request is not proof of ownership. Do not share your phone number, passwords, OTPs, PINs, or bank details.
          </p>
          {error && (
            <p className="auth-message" role="alert">
              {error}
            </p>
          )}
          <div className="button-row">
            <button
              className="button button-primary"
              type="submit"
              disabled={busy || message.trim().length < 10}
            >
              {busy ? "Sending request…" : "Send Return Request"}
            </button>
            <button
              className="button button-outline"
              type="button"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setError("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && !open && (
        <p className="auth-message" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
