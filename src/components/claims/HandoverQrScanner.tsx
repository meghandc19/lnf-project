"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import jsQR from "jsqr";

type PendingHandoverOption = {
  id: string;
  foundItem: { title: string; location: string };
  finder: { name: string };
};

type HandoverQrScannerProps = {
  pendingRequests: PendingHandoverOption[];
  busy: boolean;
  errorMessage: string;
  onScanQr: (qrToken: string) => void;
  onSubmitCode: (handoverId: string, backupCode: string) => void;
  onClose: () => void;
};

type BarcodeDetectorLike = {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
};

export default function HandoverQrScanner({
  pendingRequests,
  busy,
  errorMessage,
  onScanQr,
  onSubmitCode,
  onClose,
}: HandoverQrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const onScanRef = useRef(onScanQr);
  const busyRef = useRef(busy);
  const lastScannedRef = useRef<{ value: string; at: number }>({ value: "", at: 0 });

  useEffect(() => {
    onScanRef.current = onScanQr;
  }, [onScanQr]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const [cameraLoading, setCameraLoading] = useState(true);
  const [cameraError, setCameraError] = useState("");
  const [manualQr, setManualQr] = useState("");
  const [selectedHandoverId, setSelectedHandoverId] = useState(pendingRequests[0]?.id ?? "");
  const [backupCode, setBackupCode] = useState("");

  const effectiveHandoverId = pendingRequests.some((item) => item.id === selectedHandoverId)
    ? selectedHandoverId
    : (pendingRequests[0]?.id ?? "");

  useEffect(() => {
    let active = true;
    let scanTimer: number | null = null;

    function stopStream() {
      if (scanTimer !== null) {
        window.clearInterval(scanTimer);
        scanTimer = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    }

    async function startCamera() {
      setCameraLoading(true);
      setCameraError("");

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError("Camera access is not available in this browser. Enter the 4-digit code or QR credential below.");
        setCameraLoading(false);
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCameraLoading(false);

        const DetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
          }
        ).BarcodeDetector;

        const detector = DetectorCtor ? new DetectorCtor({ formats: ["qr_code"] }) : null;
        const canvas = detector ? null : document.createElement("canvas");
        const ctx = canvas ? canvas.getContext("2d", { willReadFrequently: true }) : null;

        scanTimer = window.setInterval(async () => {
          const video = videoRef.current;
          if (!active || busyRef.current || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
            return;
          }
          try {
            let rawValue = "";
            if (detector) {
              const results = await detector.detect(video);
              rawValue = results.find((item) => typeof item.rawValue === "string" && item.rawValue.trim())?.rawValue?.trim() ?? "";
            } else if (canvas && ctx) {
              const scale = Math.min(1, 640 / video.videoWidth);
              const targetW = Math.max(1, Math.round(video.videoWidth * scale));
              const targetH = Math.max(1, Math.round(video.videoHeight * scale));
              if (canvas.width !== targetW || canvas.height !== targetH) {
                canvas.width = targetW;
                canvas.height = targetH;
              }
              ctx.drawImage(video, 0, 0, targetW, targetH);
              const imageData = ctx.getImageData(0, 0, targetW, targetH);
              const decoded = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: "dontInvert" });
              rawValue = decoded?.data?.trim() ?? "";
            }
            const nowMs = Date.now();
            if (
              rawValue &&
              active &&
              (rawValue !== lastScannedRef.current.value || nowMs - lastScannedRef.current.at > 1500)
            ) {
              lastScannedRef.current = { value: rawValue, at: nowMs };
              onScanRef.current(rawValue);
            }
          } catch {
            // Ignore transient frame decode errors
          }
        }, 120);
      } catch (error) {
        if (!active) return;
        setCameraLoading(false);
        const name = error instanceof DOMException ? error.name : "";
        setCameraError(
          name === "NotAllowedError"
            ? "Camera permission was denied. Allow camera access in your browser settings or use the 4-digit code below."
            : name === "NotFoundError"
              ? "No camera was found on this device. Use the 4-digit backup code below."
              : "Could not start the camera. You can still enter the 4-digit backup code below.",
        );
      }
    }

    void startCamera();
    return () => {
      active = false;
      stopStream();
    };
  }, [facingMode]);

  function handleClose() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    onClose();
  }

  function submitManualCode(event: FormEvent) {
    event.preventDefault();
    if (!effectiveHandoverId || !/^\d{4}$/.test(backupCode)) return;
    onSubmitCode(effectiveHandoverId, backupCode);
  }

  function submitManualQr(event: FormEvent) {
    event.preventDefault();
    if (!manualQr.trim()) return;
    onScanQr(manualQr.trim());
  }

  return (
    <section className="dashboard-claim-card" aria-label="Handover QR scanner" style={{ marginBottom: "18px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
        <div>
          <strong>QR Handover Scanner</strong>
          <span style={{ display: "block", fontSize: "13px", color: "var(--muted)" }}>
            Point your camera at the finder&apos;s QR code or enter their 4-digit backup code below.
          </span>
        </div>
        <div className="button-row">
          <button
            className="button button-outline"
            type="button"
            onClick={() => setFacingMode((prev) => (prev === "environment" ? "user" : "environment"))}
          >
            Switch to {facingMode === "environment" ? "front" : "rear"} camera
          </button>
          <button className="button button-outline" type="button" onClick={handleClose}>
            Close scanner
          </button>
        </div>
      </div>

      <div style={{ marginTop: "12px", borderRadius: "14px", overflow: "hidden", background: "#102d23", maxWidth: "420px" }}>
        {cameraError ? (
          <p className="auth-message" role="alert" style={{ margin: "12px" }}>{cameraError}</p>
        ) : (
          <>
            {cameraLoading && (
              <p role="status" style={{ color: "#fff", padding: "14px", margin: 0 }}>
                Starting camera…
              </p>
            )}
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              aria-label="QR scanner camera preview"
              style={{ width: "100%", display: cameraLoading ? "none" : "block", maxHeight: "320px", objectFit: "cover" }}
            />
          </>
        )}
      </div>

      {errorMessage && (
        <p className="auth-message" role="alert" style={{ marginTop: "10px" }}>
          {errorMessage}
        </p>
      )}

      <form onSubmit={submitManualCode} style={{ marginTop: "14px", display: "grid", gap: "10px" }}>
        <strong style={{ fontSize: "14px" }}>Manual 4-digit code entry</strong>
        {pendingRequests.length > 0 ? (
          <>
            <label className="auth-field">
              Pending handover request
              <select
                value={effectiveHandoverId}
                onChange={(event) => setSelectedHandoverId(event.target.value)}
                disabled={busy}
              >
                {pendingRequests.map((req) => (
                  <option key={req.id} value={req.id}>
                    {req.foundItem.title} · Finder: {req.finder.name} ({req.foundItem.location})
                  </option>
                ))}
              </select>
            </label>
            <div className="button-row">
              <input
                type="text"
                inputMode="numeric"
                maxLength={4}
                value={backupCode}
                onChange={(event) => setBackupCode(event.target.value.replace(/\D/g, "").slice(0, 4))}
                placeholder="4-digit code"
                aria-label="4-digit backup handover code"
                style={{ width: "140px" }}
                disabled={busy}
                required
              />
              <button
                className="button button-primary"
                type="submit"
                disabled={busy || !effectiveHandoverId || backupCode.length !== 4}
              >
                {busy ? "Verifying..." : "Verify 4-digit code"}
              </button>
            </div>
          </>
        ) : (
          <p className="auth-help">No pending handover requests are currently assigned to you.</p>
        )}
      </form>

      <form onSubmit={submitManualQr} style={{ marginTop: "12px", display: "grid", gap: "8px" }}>
        <label className="auth-field">
          Or paste QR credential
          <div className="button-row">
            <input
              type="text"
              value={manualQr}
              onChange={(event) => setManualQr(event.target.value)}
              placeholder="revok-handover:..."
              disabled={busy}
              style={{ flex: "1 1 220px" }}
            />
            <button className="button button-outline" type="submit" disabled={busy || !manualQr.trim()}>
              {busy ? "Verifying..." : "Verify QR"}
            </button>
          </div>
        </label>
      </form>
    </section>
  );
}
