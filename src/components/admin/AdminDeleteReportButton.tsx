"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** Admin action button that permanently removes a lost or found report. */
export default function AdminDeleteReportButton({
  id,
  type,
  title,
}: {
  id: string;
  type: "LOST" | "FOUND";
  title: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function handleDelete() {
    const kindLabel = type === "LOST" ? "lost" : "found";
    if (
      !window.confirm(
        `Permanently delete this ${kindLabel} report (“${title}”)? It will be completely removed from the website, including photos, claims, and messages, and cannot be undone.`,
      )
    ) {
      return;
    }

    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(
        `/api/admin/items/${encodeURIComponent(id)}?type=${type}`,
        { method: "DELETE" },
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setMessage(result.message ?? "Report could not be deleted.");
        return;
      }
      router.refresh();
    } catch {
      setMessage("Could not reach REVOK. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-delete-report">
      <div className="button-row">
        <button
          type="button"
          className="button button-danger"
          disabled={busy}
          onClick={() => void handleDelete()}
        >
          {busy ? "Deleting…" : "Delete report permanently"}
        </button>
      </div>
      {message && (
        <p role="status" aria-live="polite">
          {message}
        </p>
      )}
    </div>
  );
}
