"use client";

import { useMemo, useState } from "react";
import { generateQrMatrix, qrMatrixToSvgPath } from "@/lib/handovers/qr";

export type HandoverCredentialSummary = {
  id: string;
  qrToken: string;
  qrPayload: string;
  backupCode: string;
  expiresAt: string;
  custodianName: string;
  custodyLocation: string;
};

export default function HandoverCredentialCard({ handover }: { handover: HandoverCredentialSummary }) {
  const [copied, setCopied] = useState(false);

  const qr = useMemo(() => {
    const matrix = generateQrMatrix(handover.qrPayload);
    return { size: matrix.length, path: qrMatrixToSvgPath(matrix) };
  }, [handover.qrPayload]);

  async function copyToken() {
    try {
      await navigator.clipboard.writeText(handover.qrPayload);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable
    }
  }

  return (
    <section className="recovery-code-panel" aria-labelledby="handover-credentials-heading">
      <h2 id="handover-credentials-heading">Handover credentials for {handover.custodianName}</h2>
      <p>
        Bring this item to <strong>{handover.custodyLocation}</strong>. Show this QR code or 4-digit backup code to the Custodian only when handing over the physical item.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "18px", alignItems: "center", marginBlock: "10px" }}>
        <svg
          width="156"
          height="156"
          viewBox={`-2 -2 ${qr.size + 4} ${qr.size + 4}`}
          role="img"
          aria-label="Handover verification QR code"
          style={{ background: "#fff", border: "1px solid #d4e3d8", borderRadius: "10px", padding: "4px" }}
        >
          <rect x="-2" y="-2" width={qr.size + 4} height={qr.size + 4} fill="#ffffff" />
          <path d={qr.path} fill="#102d23" />
        </svg>
        <div style={{ display: "grid", gap: "8px" }}>
          <div>
            <small style={{ display: "block", color: "var(--muted)" }}>4-digit backup code</small>
            <strong style={{ fontSize: "26px", letterSpacing: "0.2em" }}>{handover.backupCode}</strong>
          </div>
          <small style={{ color: "var(--muted)" }}>
            Expires {new Date(handover.expiresAt).toLocaleString()} · Single-use
          </small>
          <button className="button button-outline" type="button" onClick={() => void copyToken()}>
            {copied ? "Copied QR credential" : "Copy QR credential"}
          </button>
        </div>
      </div>
    </section>
  );
}
