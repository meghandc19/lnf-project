"use client";

import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ITEM_CATEGORIES, LOST_ITEM_CATEGORIES } from "@/lib/items/categories";
import { type HandoverCredentialSummary } from "@/components/claims/HandoverCredentialCard";
import {
  MAX_FOUND_IMAGE_BYTES,
  MAX_FOUND_PHOTOS,
  MAX_LOST_PHOTOS,
  planReportPhotoAdditions,
  removeReportPhotoById,
} from "@/lib/items/lost-photo-helpers";

const HandoverCredentialCard = dynamic(() => import("@/components/claims/HandoverCredentialCard"), {
  ssr: false,
  loading: () => <p className="notice-card" role="status">Preparing Safe-Keeper QR credential…</p>,
});

const LostPhotoCropModal = dynamic(() => import("@/components/reports/LostPhotoCropModal"), {
  ssr: false,
});

type ReportPhotoEntry = {
  id: string;
  file: File;
  originalFile: File;
  preview: string;
  isCropped: boolean;
  loadError: boolean;
};

function createPhotoId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `photo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function localDateTimeValue() {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function autoSizeTextarea(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  const nextHeight = Math.min(Math.max(el.scrollHeight, 44), 180);
  el.style.height = `${nextHeight}px`;
  el.style.overflowY = el.scrollHeight > 180 ? "auto" : "hidden";
}

type ExtendedTrackCapabilities = MediaTrackCapabilities & {
  torch?: boolean;
  facingMode?: string[];
};

type ExtendedConstraintSet = MediaTrackConstraintSet & {
  torch?: boolean;
};

function CameraCapture({
  disabled,
  maxReached,
  photoCount,
  maxImages,
  onCapture,
}: {
  disabled: boolean;
  maxReached: boolean;
  photoCount: number;
  maxImages: number;
  onCapture: (file: File) => void;
}) {
  const [cameraOpen, setCameraOpen] = useState(false);
  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const [canSwitchCamera, setCanSwitchCamera] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [retry, setRetry] = useState(0);
  const [cameraMessage, setCameraMessage] = useState("");
  const [captureMessage, setCaptureMessage] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const activeTrackRef = useRef<MediaStreamTrack | null>(null);

  useEffect(() => {
    if (!cameraOpen) return;
    let active = true;
    let stream: MediaStream | undefined;
    const video = videoRef.current;

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: facingMode } }, audio: false })
      .then((nextStream) => {
        stream = nextStream;
        if (!active) {
          nextStream.getTracks().forEach((track) => track.stop());
          return;
        }
        const track = nextStream.getVideoTracks()[0] ?? null;
        activeTrackRef.current = track;
        const caps = (typeof track?.getCapabilities === "function" ? track.getCapabilities() : null) as ExtendedTrackCapabilities | null;
        setTorchSupported(Boolean(caps?.torch));
        setTorchOn(false);

        if (navigator.mediaDevices?.enumerateDevices) {
          void navigator.mediaDevices
            .enumerateDevices()
            .then((devices) => {
              if (!active) return;
              const videoInputs = devices.filter((device) => device.kind === "videoinput");
              setCanSwitchCamera(videoInputs.length > 1 || (caps?.facingMode?.length ?? 0) > 1);
            })
            .catch(() => {
              if (active) setCanSwitchCamera((caps?.facingMode?.length ?? 0) > 1);
            });
        } else {
          setCanSwitchCamera((caps?.facingMode?.length ?? 0) > 1);
        }

        if (video) video.srcObject = nextStream;
      })
      .catch((error: unknown) => {
        if (!active) return;
        const name = error instanceof DOMException ? error.name : "";
        setCameraMessage(
          name === "NotAllowedError"
            ? "Camera permission was denied. Allow camera access in your browser settings and retry."
            : name === "NotFoundError"
              ? "No camera was found on this device. A live camera photo is required for found items."
              : "The camera could not be opened. Check browser permission and try again.",
        );
      });

    return () => {
      active = false;
      activeTrackRef.current = null;
      stream?.getTracks().forEach((track) => track.stop());
      if (video) video.srcObject = null;
      setTorchOn(false);
      setTorchSupported(false);
    };
  }, [cameraOpen, facingMode, retry]);

  function openCamera() {
    setCameraMessage("");
    setCaptureMessage("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraMessage("Camera access is unavailable in this browser. Try Chrome or Safari with camera permission.");
      return;
    }
    setCameraOpen(true);
  }

  function closeCamera() {
    const video = videoRef.current;
    const currentStream = video?.srcObject instanceof MediaStream ? video.srcObject : null;
    currentStream?.getTracks().forEach((track) => track.stop());
    if (video) video.srcObject = null;
    activeTrackRef.current = null;
    setTorchOn(false);
    setTorchSupported(false);
    setCaptureMessage("");
    setCameraOpen(false);
  }

  async function toggleTorch() {
    const track = activeTrackRef.current;
    if (!track || !torchSupported) return;
    const nextTorch = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: nextTorch } as ExtendedConstraintSet],
      });
      setTorchOn(nextTorch);
    } catch {
      setTorchSupported(false);
    }
  }

  async function capturePhoto() {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      setCaptureMessage("The camera is still starting. Wait a moment and try again.");
      return;
    }
    const maxDimension = 1600;
    const scale = Math.min(1, maxDimension / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      setCaptureMessage("This browser could not capture the photo. Please retry.");
      return;
    }
    context.drawImage(video, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!blob || blob.type !== "image/jpeg") {
      setCaptureMessage("The photo could not be prepared. Please take it again.");
      return;
    }
    if (blob.size >= MAX_FOUND_IMAGE_BYTES) {
      setCaptureMessage("Photo size exceeded. Move slightly further away and try again.");
      return;
    }
    const capturedFile = new File([blob], `found-item-${Date.now()}.jpg`, { type: "image/jpeg" });
    closeCamera();
    onCapture(capturedFile);
  }

  return (
    <div className="found-camera">
      {!cameraOpen ? (
        <div className="found-photo-actions">
          <button
            className="button button-primary found-camera-open"
            type="button"
            disabled={disabled || maxReached}
            onClick={openCamera}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
            Open camera
          </button>
        </div>
      ) : (
        <div className="found-camera-panel">
          {cameraMessage ? (
            <p className="auth-message report-upload-error" role="status">{cameraMessage}</p>
          ) : (
            <div className="found-camera-frame">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                onLoadedMetadata={(event) => {
                  void event.currentTarget.play();
                }}
                aria-label="Live camera preview"
              />
              {(canSwitchCamera || torchSupported) && (
                <div className="found-camera-overlay-tools">
                  {canSwitchCamera && (
                    <button
                      type="button"
                      className="found-camera-chip"
                      onClick={() => setFacingMode((current) => (current === "environment" ? "user" : "environment"))}
                      aria-label="Switch front or rear camera"
                    >
                      Switch camera
                    </button>
                  )}
                  {torchSupported && (
                    <button
                      type="button"
                      className={`found-camera-chip${torchOn ? " is-active" : ""}`}
                      onClick={() => void toggleTorch()}
                      aria-pressed={torchOn}
                    >
                      {torchOn ? "Flash on" : "Flash"}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {captureMessage && <p className="auth-message report-upload-error" role="status">{captureMessage}</p>}
          <div className="found-camera-actions">
            {cameraMessage ? (
              <button
                className="button button-outline"
                type="button"
                onClick={() => {
                  setCameraMessage("");
                  setRetry((value) => value + 1);
                }}
              >
                Retry camera
              </button>
            ) : (
              <button
                className="button button-primary"
                type="button"
                disabled={disabled}
                onClick={() => void capturePhoto()}
              >
                Capture
              </button>
            )}
            <button className="button button-outline" type="button" onClick={closeCamera}>
              Close
            </button>
          </div>
        </div>
      )}
      <div className="found-photo-meta-row">
        <span className="found-photo-counter" aria-live="polite">
          {photoCount}/{maxImages} photos
        </span>
        <span className="found-photo-hint">Required · Max 2 photos · &lt; 4 MB each</span>
      </div>
      {cameraMessage && !cameraOpen && <p className="auth-message report-upload-error" role="status">{cameraMessage}</p>}
    </div>
  );
}

export type ReportInitialDraft = {
  title?: string;
  category?: string;
  color?: string;
  brand?: string;
  location?: string;
  description?: string;
  occurredAt?: string;
};

export default function ReportForm({
  type,
  initialDraft,
}: {
  type: "LOST" | "FOUND";
  initialDraft?: ReportInitialDraft;
}) {
  const isLost = type === "LOST";
  const maxImages = isLost ? MAX_LOST_PHOTOS : MAX_FOUND_PHOTOS;
  const validCategories: readonly string[] = isLost ? LOST_ITEM_CATEGORIES : ITEM_CATEGORIES;
  const initialCategory =
    initialDraft?.category && validCategories.includes(initialDraft.category) ? initialDraft.category : "";
  const initialOccurredAt =
    initialDraft?.occurredAt && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(initialDraft.occurredAt)
      ? initialDraft.occurredAt.slice(0, 16)
      : localDateTimeValue();

  const [category, setCategory] = useState(initialCategory);
  const [photos, setPhotos] = useState<ReportPhotoEntry[]>([]);
  const photosRef = useRef<ReportPhotoEntry[]>([]);
  const [croppingPhotoId, setCroppingPhotoId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [message, setMessage] = useState("");
  const [photoMessage, setPhotoMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submittedReportId, setSubmittedReportId] = useState("");
  const [submittedHandover, setSubmittedHandover] = useState<HandoverCredentialSummary | null>(null);
  const [availableStewards, setAvailableStewards] = useState<{ id: string; name: string; custodyLocation: string | null }[]>([]);
  const [custodyChoice, setCustodyChoice] = useState<"WITH_FINDER" | "HANDOVER_PENDING">("WITH_FINDER");
  const [selectedCustodian, setSelectedCustodian] = useState("");
  const [selectedSteward, setSelectedSteward] = useState("");
  const [handoverMessage, setHandoverMessage] = useState("");
  const [handoverBusy, setHandoverBusy] = useState(false);
  const [hasValidationErrors, setHasValidationErrors] = useState(false);

  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);

  useEffect(() => () => {
    for (const entry of photosRef.current) {
      if (entry.preview.startsWith("blob:")) URL.revokeObjectURL(entry.preview);
    }
  }, []);

  useEffect(() => {
    if (!isLost) {
      void fetch("/api/handovers", { cache: "no-store" })
        .then(async (response) => {
          const result = await response.json();
          if (response.ok) setAvailableStewards(result.stewards ?? []);
        })
        .catch(() => undefined);
    }
  }, [isLost]);

  async function requestStewardHandover() {
    if (!submittedReportId || !selectedSteward) return;
    setHandoverBusy(true);
    setHandoverMessage("");
    try {
      const response = await fetch("/api/handovers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ foundItemId: submittedReportId, stewardId: selectedSteward }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "Could not send handover request.");
      if (result.handover) setSubmittedHandover(result.handover);
      setHandoverMessage("Handover request sent. The item stays with you until the Safe-Keeper confirms physical receipt.");
    } catch (error) {
      setHandoverMessage(error instanceof Error ? error.message : "Could not send the handover request.");
    } finally {
      setHandoverBusy(false);
    }
  }

  function addFiles(selected: FileList | File[]) {
    const batch = Array.from(selected);
    const { accepted, warning } = planReportPhotoAdditions(photos.length, batch, type);
    setPhotoMessage(warning);
    if (!accepted.length) return;

    const newEntries: ReportPhotoEntry[] = accepted.map((file) => ({
      id: createPhotoId(),
      file,
      originalFile: file,
      preview: URL.createObjectURL(file),
      isCropped: false,
      loadError: false,
    }));
    setPhotos((current) => [...current, ...newEntries]);
  }

  function removePhoto(id: string) {
    setPhotoMessage("");
    if (croppingPhotoId === id) setCroppingPhotoId(null);
    setPhotos((current) => {
      const target = current.find((entry) => entry.id === id);
      if (target?.preview.startsWith("blob:")) URL.revokeObjectURL(target.preview);
      return removeReportPhotoById(current, id);
    });
  }

  function applyCroppedPhoto(id: string, croppedFile: File) {
    const nextPreview = URL.createObjectURL(croppedFile);
    setPhotos((current) =>
      current.map((entry) => {
        if (entry.id !== id) return entry;
        if (entry.preview.startsWith("blob:")) URL.revokeObjectURL(entry.preview);
        return {
          ...entry,
          file: croppedFile,
          preview: nextPreview,
          isCropped: true,
          loadError: false,
        };
      }),
    );
    setCroppingPhotoId(null);
    setPhotoMessage("");
  }

  function restoreOriginalPhoto(id: string) {
    setPhotos((current) =>
      current.map((entry) => {
        if (entry.id !== id) return entry;
        if (entry.preview.startsWith("blob:")) URL.revokeObjectURL(entry.preview);
        return {
          ...entry,
          file: entry.originalFile,
          preview: URL.createObjectURL(entry.originalFile),
          isCropped: false,
          loadError: false,
        };
      }),
    );
    setCroppingPhotoId(null);
  }

  function handlePreviewLoadError(id: string) {
    const target = photosRef.current.find((entry) => entry.id === id);
    if (!target) return;
    if (target.preview.startsWith("blob:")) {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          const dataUrl = reader.result;
          setPhotos((current) =>
            current.map((entry) => (entry.id === id ? { ...entry, preview: dataUrl, loadError: false } : entry)),
          );
        } else {
          setPhotos((current) =>
            current.map((entry) => (entry.id === id ? { ...entry, loadError: true } : entry)),
          );
        }
      };
      reader.onerror = () => {
        setPhotos((current) =>
          current.map((entry) => (entry.id === id ? { ...entry, loadError: true } : entry)),
        );
      };
      reader.readAsDataURL(target.file);
      return;
    }
    setPhotos((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, loadError: true } : entry)),
    );
  }

  function handleDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    addFiles(event.dataTransfer.files);
  }

  async function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || submitted) return;
    if (!isLost && photos.length === 0) {
      setHasValidationErrors(true);
      setPhotoMessage("Add at least 1 photo of the found item.");
      setMessage("Add at least 1 photo of the found item before submitting.");
      return;
    }
    if (!event.currentTarget.checkValidity()) {
      setHasValidationErrors(true);
      setMessage("Complete the highlighted required fields before submitting.");
      event.currentTarget.querySelector<HTMLElement>(":invalid")?.focus();
      return;
    }
    if (!isLost && custodyChoice === "HANDOVER_PENDING" && !selectedCustodian) {
      setHasValidationErrors(true);
      setMessage("Select a Safe-Keeper or choose Keep it with me.");
      return;
    }
    setHasValidationErrors(false);
    setMessage("");
    setSaving(true);
    try {
      const form = new FormData(event.currentTarget);
      const occurredAtValue = String(form.get("occurredAt") ?? "");
      const occurredAt = new Date(occurredAtValue);
      if (!occurredAtValue || Number.isNaN(occurredAt.getTime())) {
        setMessage("Choose a valid date and time for when the item was lost or found.");
        return;
      }
      if (occurredAt.getTime() > Date.now()) {
        setMessage("The date and time cannot be in the future. Choose an earlier estimate.");
        return;
      }
      form.set("type", type);
      form.set("occurredAt", occurredAt.toISOString());
      if (isLost) {
        form.set("subcategory", String(form.get("category")) === "Other" ? String(form.get("otherItemType") ?? "") : "");
        form.set("occurredAtApproximate", form.has("occurredAtApproximate") ? "true" : "false");
      } else {
        form.set("custodyStatus", custodyChoice);
        if (custodyChoice === "HANDOVER_PENDING") {
          form.set("stewardId", selectedCustodian);
        } else {
          form.delete("stewardId");
        }
      }
      for (const { file } of photos) form.append("images", file);
      const response = await fetch("/api/items", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message ?? "We couldn’t save the report. Check the required details and try again.");
        return;
      }
      setSubmitted(true);
      setSubmittedReportId(typeof result.report?.id === "string" ? result.report.id : "");
      if (result.handover) setSubmittedHandover(result.handover);
      setMessage(`Your ${isLost ? "lost" : "found"} report was submitted successfully. It is undergoing automated safety review and will appear in Search Items once approved.`);
    } catch {
      setMessage("We couldn’t reach REVOK. Your details are still on this page; please try again.");
    } finally {
      setSaving(false);
    }
  }

  const foundPhotos = !isLost && (
    <div className="auth-field found-photo-field">
      <CameraCapture
        disabled={saving || submitted}
        maxReached={photos.length >= maxImages}
        photoCount={photos.length}
        maxImages={maxImages}
        onCapture={(file) => addFiles([file])}
      />
      {photoMessage && <p className="auth-message report-upload-error" role="alert">{photoMessage}</p>}
      {photos.length > 0 && (
        <div className={`lost-preview-grid found-preview-grid${photos.length === 1 ? " is-single" : ""}`}>
          {photos.map((entry, index) => (
            <div className="lost-preview-tile" key={entry.id}>
              {!entry.loadError ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  className="found-preview-image"
                  src={entry.preview}
                  alt={`Found item photo ${index + 1}`}
                  onError={() => handlePreviewLoadError(entry.id)}
                />
              ) : (
                <span className="lost-preview-fallback">
                  Photo ready: {entry.file.name}
                </span>
              )}
              <button
                type="button"
                className="lost-preview-remove"
                aria-label={`Remove photo ${index + 1}`}
                title={`Remove photo ${index + 1}`}
                disabled={saving || submitted}
                onClick={() => removePhoto(entry.id)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const lostPhotos = isLost && (
    <div className="auth-field">
      {photos.length < maxImages && (
        <label
          className={`lost-upload-box${dragging ? " is-dragging" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <input
            type="file"
            accept="image/*"
            multiple
            className="visually-hidden"
            disabled={saving || submitted}
            onChange={(event) => {
              if (event.target.files) addFiles(event.target.files);
              event.currentTarget.value = "";
            }}
          />
          <span className="lost-upload-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M12 4v11m-4-7 4-4 4 4" />
            </svg>
          </span>
          <span className="lost-upload-copy">
            <strong>Add item photos</strong>
            <span>Optional · Up to 2 photos · 3 MB each</span>
          </span>
        </label>
      )}
      <p className="lost-photo-restriction">
        Upload genuine item photos. Avoid identifiable faces, QR codes, sensitive information and AI-generated images.
      </p>
      {photos.length > 0 && (
        <p className="lost-photo-count" aria-live="polite">
          {photos.length} of {maxImages} {photos.length === 1 ? "photo" : "photos"} added
        </p>
      )}
      {photoMessage && <p className="auth-message report-upload-error" role="status">{photoMessage}</p>}
      {photos.length > 0 && (
        <div className={`lost-preview-grid${photos.length === 1 ? " is-single" : ""}`}>
          {photos.map((entry, index) => (
            <div className="lost-preview-tile" key={entry.id}>
              <button
                type="button"
                className="lost-preview-tap"
                onClick={() => setCroppingPhotoId(entry.id)}
                disabled={saving || submitted}
                aria-label={`Crop selected photo ${index + 1}`}
              >
                {!entry.loadError ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={entry.preview}
                    alt={`Selected lost item photo ${index + 1}`}
                    onError={() => handlePreviewLoadError(entry.id)}
                  />
                ) : (
                  <span className="lost-preview-fallback">
                    Photo ready: {entry.file.name}
                  </span>
                )}
                <span className="lost-preview-crop-pill" aria-hidden="true">
                  {entry.isCropped ? "Cropped" : "Tap to crop"}
                </span>
              </button>
              <button
                type="button"
                className="lost-preview-remove"
                aria-label={`Remove photo ${index + 1}`}
                title={`Remove photo ${index + 1}`}
                disabled={saving || submitted}
                onClick={() => removePhoto(entry.id)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const croppingTarget = croppingPhotoId ? photos.find((p) => p.id === croppingPhotoId) : null;

  return (
    <form
      className={`report-form${isLost ? " report-form-lost" : " report-form-found"}${hasValidationErrors ? " has-validation-errors" : ""}`}
      onSubmit={submitReport}
      noValidate={!isLost}
    >
      {isLost ? (
        <>
          <section className="found-form-section" aria-labelledby="lost-info-heading">
            <div className="found-section-heading">
              <span className="found-section-number">01</span>
              <h2 id="lost-info-heading">Item information</h2>
            </div>
            <label className="auth-field">
              <span>Item name <span className="report-required">Required</span></span>
              <input name="title" required minLength={3} maxLength={100} defaultValue={initialDraft?.title ?? ""} placeholder="e.g. Green backpack" />
            </label>
            <label className="auth-field">
              <span>Category <span className="report-required">Required</span></span>
              <select name="category" required value={category} onChange={(event) => setCategory(event.target.value)}>
                <option value="" disabled>Select a category</option>
                {LOST_ITEM_CATEGORIES.map((itemCategory) => (
                  <option key={itemCategory} value={itemCategory}>{itemCategory}</option>
                ))}
              </select>
            </label>
            {category === "Other" && (
              <label className="auth-field">
                What kind of item is it? <small>(optional)</small>
                <input name="otherItemType" maxLength={80} placeholder="e.g. Umbrella, water bottle" />
              </label>
            )}
            <div className="report-field-grid">
              <label className="auth-field">
                <span>Brand <small>(optional)</small></span>
                <input name="brand" maxLength={100} defaultValue={initialDraft?.brand ?? ""} placeholder="Brand or maker" />
              </label>
              <label className="auth-field">
                <span>Colour <span className="report-required">Required</span></span>
                <input name="color" maxLength={80} defaultValue={initialDraft?.color ?? ""} placeholder="Main colour" required />
              </label>
            </div>
          </section>

          <section className="found-form-section" aria-labelledby="lost-desc-heading">
            <div className="found-section-heading">
              <span className="found-section-number">02</span>
              <h2 id="lost-desc-heading">Description</h2>
            </div>
            <label className="auth-field">
              <span>Describe the item <span className="report-required">Required</span></span>
              <textarea
                className="lost-auto-textarea"
                name="description"
                required
                minLength={10}
                maxLength={2000}
                rows={1}
                defaultValue={initialDraft?.description ?? ""}
                placeholder="Visible marks or key details…"
                onInput={(event) => autoSizeTextarea(event.currentTarget)}
              />
            </label>
          </section>

          <section className="found-form-section" aria-labelledby="lost-where-heading">
            <div className="found-section-heading">
              <span className="found-section-number">03</span>
              <h2 id="lost-where-heading">Location</h2>
            </div>
            <label className="auth-field">
              <span>Last seen at <span className="report-required">Required</span></span>
              <input
                name="location"
                required
                minLength={3}
                maxLength={180}
                defaultValue={initialDraft?.location ?? ""}
                placeholder="e.g. KVG College Library, C Block"
              />
              <small className="report-field-help">Enter a public place or landmark, not your home address.</small>
            </label>
            <label className="auth-field">
              <span>Date and time lost <span className="report-required">Required</span></span>
              <input
                name="occurredAt"
                type="datetime-local"
                max={localDateTimeValue()}
                defaultValue={initialOccurredAt}
                required
              />
              <span className="report-checkbox-row">
                <input name="occurredAtApproximate" type="checkbox" value="true" />
                <span>This date and time is approximate</span>
              </span>
            </label>
          </section>

          <section className="found-form-section" aria-labelledby="lost-photos-heading">
            <div className="found-section-heading">
              <span className="found-section-number">04</span>
              <h2 id="lost-photos-heading">Photos <small>(optional)</small></h2>
            </div>
            {lostPhotos}
          </section>

          <section className="found-form-section" aria-labelledby="lost-private-heading">
            <div className="found-section-heading">
              <span className="found-section-number">05</span>
              <h2 id="lost-private-heading">Private ownership detail</h2>
            </div>
            <label className="auth-field">
              <span className="visually-hidden">Private ownership detail</span>
              <textarea
                className="lost-auto-textarea"
                name="privateDetails"
                maxLength={1000}
                rows={1}
                placeholder="Hidden mark or private clue…"
                onInput={(event) => autoSizeTextarea(event.currentTarget)}
              />
              <small className="report-field-help">Private verification detail — never shown in public search results.</small>
            </label>
          </section>
        </>
      ) : (
        <>
          <section className="found-form-section" aria-labelledby="found-photo-heading">
            <div className="found-section-heading">
              <span className="found-section-number">01</span>
              <h2 id="found-photo-heading">Item Photo</h2>
            </div>
            {foundPhotos}
          </section>

          <section className="found-form-section" aria-labelledby="found-info-heading">
            <div className="found-section-heading">
              <span className="found-section-number">02</span>
              <h2 id="found-info-heading">Item information</h2>
            </div>
            <label className="auth-field">
              <span>Item name <span className="report-required">Required</span></span>
              <input name="title" required minLength={3} maxLength={100} defaultValue={initialDraft?.title ?? ""} placeholder="e.g. Black water bottle" />
            </label>
            <div className="report-field-grid">
              <label className="auth-field">
                <span>Brand <small>(optional)</small></span>
                <input name="brand" maxLength={100} defaultValue={initialDraft?.brand ?? ""} placeholder="Brand or maker" />
              </label>
              <label className="auth-field">
                <span>Colour <small>(optional)</small></span>
                <input name="color" maxLength={80} defaultValue={initialDraft?.color ?? ""} placeholder="Main colour" />
              </label>
            </div>
            <label className="auth-field">
              <span>Category <span className="report-required">Required</span></span>
              <select name="category" required value={category} onChange={(event) => setCategory(event.target.value)}>
                <option value="" disabled>Select a category</option>
                {ITEM_CATEGORIES.map((itemCategory) => (
                  <option key={itemCategory} value={itemCategory}>{itemCategory}</option>
                ))}
              </select>
            </label>
          </section>

          <section className="found-form-section" aria-labelledby="found-desc-heading">
            <div className="found-section-heading">
              <span className="found-section-number">03</span>
              <h2 id="found-desc-heading">Description</h2>
            </div>
            <label className="auth-field">
              <span>Describe the item <span className="report-required">Required</span></span>
              <textarea
                className="lost-auto-textarea"
                name="description"
                required
                minLength={10}
                maxLength={2000}
                rows={1}
                defaultValue={initialDraft?.description ?? ""}
                placeholder="Visible marks or key details…"
                onInput={(event) => autoSizeTextarea(event.currentTarget)}
              />
            </label>
            <p className="report-safety-note">Do not include passwords, OTPs, PINs or private ID numbers.</p>
          </section>

          <section className="found-form-section" aria-labelledby="found-location-heading">
            <div className="found-section-heading">
              <span className="found-section-number">04</span>
              <h2 id="found-location-heading">Found location and date/time</h2>
            </div>
            <label className="auth-field">
              <span>Where did you find it? <span className="report-required">Required</span></span>
              <input
                name="location"
                required
                minLength={3}
                maxLength={180}
                defaultValue={initialDraft?.location ?? ""}
                placeholder="e.g. KVG College Library"
              />
            </label>
            <label className="auth-field">
              <span>Date and time found <span className="report-required">Required</span></span>
              <input
                name="occurredAt"
                type="datetime-local"
                max={localDateTimeValue()}
                defaultValue={initialOccurredAt}
                required
              />
            </label>
          </section>

          <section className="found-form-section" aria-labelledby="found-custody-heading">
            <div className="found-section-heading">
              <span className="found-section-number">05</span>
              <h2 id="found-custody-heading">Where is the item now?</h2>
            </div>
            <fieldset className="found-custody-options">
              <legend className="visually-hidden">Choose who is keeping the item</legend>
              <label className="found-custody-card">
                <input
                  type="radio"
                  name="custodyStatus"
                  value="WITH_FINDER"
                  checked={custodyChoice === "WITH_FINDER"}
                  onChange={() => {
                    setCustodyChoice("WITH_FINDER");
                    setSelectedCustodian("");
                  }}
                  disabled={saving || submitted}
                  required
                />
                <span className="found-custody-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.5-4 2.8-6 7-6s6.5 2 7 6" /></svg>
                </span>
                <span>
                  <strong>Keep it with me</strong>
                  <small>I am keeping the item safely until its owner claims it.</small>
                </span>
              </label>
              <label className="found-custody-card">
                <input
                  type="radio"
                  name="custodyStatus"
                  value="HANDOVER_PENDING"
                  checked={custodyChoice === "HANDOVER_PENDING"}
                  onChange={() => setCustodyChoice("HANDOVER_PENDING")}
                  disabled={saving || submitted}
                  required
                />
                <span className="found-custody-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1v-9.5Z" /></svg>
                </span>
                <span>
                  <strong>Give it to a Safe-Keeper</strong>
                  <small>Select a designated college Safe-Keeper to hold the item securely.</small>
                </span>
              </label>
            </fieldset>
            {custodyChoice === "HANDOVER_PENDING" && (
              <div className="found-safekeeper-picker">
                {availableStewards.length ? (
                  <>
                    <fieldset className="found-safekeeper-list">
                      <legend className="found-safekeeper-legend">Select a Safe-Keeper</legend>
                      {availableStewards.map((custodian) => (
                        <label className="found-safekeeper-row" key={custodian.id}>
                          <input
                            type="radio"
                            name="stewardId"
                            value={custodian.id}
                            checked={selectedCustodian === custodian.id}
                            onChange={() => setSelectedCustodian(custodian.id)}
                            disabled={saving || submitted}
                            required
                          />
                          <span className="found-safekeeper-info">
                            <strong>{custodian.name}</strong>
                            <small>{custodian.custodyLocation || "College custody desk"}</small>
                          </span>
                        </label>
                      ))}
                    </fieldset>
                    {selectedCustodian && (() => {
                      const chosen = availableStewards.find((c) => c.id === selectedCustodian);
                      return chosen ? (
                        <div className="found-safekeeper-confirm" role="status">
                          <p><strong>Selected Safe-Keeper:</strong> {chosen.name}</p>
                          <p><strong>Collection location:</strong> {chosen.custodyLocation || "College custody desk"}</p>
                          <p className="found-safekeeper-note">Custody transfers only after physical receipt is confirmed.</p>
                        </div>
                      ) : null;
                    })()}
                  </>
                ) : (
                  <p className="auth-message" role="status">
                    No Safe-Keeper is currently available. You can choose &ldquo;Keep it with me&rdquo; to submit your report.
                  </p>
                )}
              </div>
            )}
          </section>

          <section className="found-form-section" aria-labelledby="found-private-heading">
            <div className="found-section-heading">
              <span className="found-section-number">06</span>
              <h2 id="found-private-heading">Private identifying detail</h2>
            </div>
            <label className="auth-field">
              <span>Private detail <small>(optional)</small></span>
              <textarea
                className="lost-auto-textarea"
                name="privateDetails"
                maxLength={1000}
                rows={1}
                placeholder="Hidden mark or private clue…"
                onInput={(event) => autoSizeTextarea(event.currentTarget)}
              />
              <small className="report-field-help">Private verification detail — never shown in public search.</small>
            </label>
          </section>
        </>
      )}
      {message && (
        <p className={`auth-message${submitted ? " found-success-message" : ""}`} role={submitted ? "status" : "alert"} aria-live="polite">
          {message}
          {submitted && <> <Link href="/dashboard">View dashboard</Link></>}
        </p>
      )}
      {submitted && isLost && submittedReportId && (
        <Link className="button button-outline" href={`/items/lost/${submittedReportId}`}>
          Review report and possible matches
        </Link>
      )}
      {submitted && !isLost && submittedHandover && <HandoverCredentialCard handover={submittedHandover} />}
      {submitted && !isLost && submittedReportId && !submittedHandover && (
        <section className="report-steward-handover">
          <h2>Where is the item now?</h2>
          {availableStewards.length ? (
            <>
              <fieldset className="found-safekeeper-list">
                <legend className="found-safekeeper-legend">Request handover to a REVOK Safe-Keeper</legend>
                {availableStewards.map((custodian) => (
                  <label className="found-safekeeper-row" key={custodian.id}>
                    <input
                      type="radio"
                      name="postSubmitStewardId"
                      value={custodian.id}
                      checked={selectedSteward === custodian.id}
                      onChange={() => setSelectedSteward(custodian.id)}
                    />
                    <span className="found-safekeeper-info">
                      <strong>{custodian.name}</strong>
                      <small>{custodian.custodyLocation || "College custody desk"}</small>
                    </span>
                  </label>
                ))}
              </fieldset>
              <button
                className="button button-outline"
                type="button"
                disabled={handoverBusy || !selectedSteward}
                onClick={() => void requestStewardHandover()}
              >
                {handoverBusy ? "Sending…" : "Request handover"}
              </button>
            </>
          ) : (
            <p>No REVOK Safe-Keepers are currently available. You can keep the item with you for now.</p>
          )}
          {handoverMessage && <p role="status">{handoverMessage}</p>}
        </section>
      )}
      <button className="auth-submit" type="submit" disabled={saving || submitted}>
        {saving ? "Submitting report…" : submitted ? "Report submitted" : isLost ? "Submit Lost Report" : "Submit Found Report"}
      </button>
      <p className="report-privacy-note">
        {isLost
          ? "Reports remain private while pending review. Approved reports become searchable. Avoid sharing personal contact details publicly."
          : "Reports remain private while pending review. Approved reports and photos become public. Avoid personal contact details."}
      </p>

      {croppingTarget && (
        <LostPhotoCropModal
          file={croppingTarget.file}
          originalFile={croppingTarget.originalFile}
          isCropped={croppingTarget.isCropped}
          onClose={() => setCroppingPhotoId(null)}
          onKeepOriginal={() => restoreOriginalPhoto(croppingTarget.id)}
          onConfirmCrop={(croppedFile) => applyCroppedPhoto(croppingTarget.id, croppedFile)}
        />
      )}
    </form>
  );
}
