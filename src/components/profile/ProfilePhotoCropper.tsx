"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type ProfilePhotoCropperProps = {
  file: File;
  busy?: boolean;
  onCancel: () => void;
  onReplaceFile: (file: File) => void;
  onConfirm: (croppedFile: File) => void | Promise<void>;
};

const CROP_VIEWPORT_PX = 256;
const OUTPUT_SIZE_PX = 512;

export default function ProfilePhotoCropper({
  file,
  busy = false,
  onCancel,
  onReplaceFile,
  onConfirm,
}: ProfilePhotoCropperProps) {
  const imageUrl = useMemo(() => URL.createObjectURL(file), [file]);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [shape, setShape] = useState<"circle" | "square">("circle");
  const [error, setError] = useState("");
  const [cropping, setCropping] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragStartRef = useRef<{ pointerId: number; x: number; y: number; originX: number; originY: number } | null>(null);

  useEffect(() => {
    return () => {
      URL.revokeObjectURL(imageUrl);
    };
  }, [imageUrl]);

  function getScaledDimensions(currentZoom: number) {
    if (!naturalSize) return { baseScale: 1, drawW: CROP_VIEWPORT_PX, drawH: CROP_VIEWPORT_PX, maxX: 0, maxY: 0 };
    const baseScale = Math.max(CROP_VIEWPORT_PX / naturalSize.width, CROP_VIEWPORT_PX / naturalSize.height);
    const totalScale = baseScale * currentZoom;
    const drawW = naturalSize.width * totalScale;
    const drawH = naturalSize.height * totalScale;
    const maxX = Math.max(0, (drawW - CROP_VIEWPORT_PX) / 2);
    const maxY = Math.max(0, (drawH - CROP_VIEWPORT_PX) / 2);
    return { baseScale, drawW, drawH, maxX, maxY };
  }

  function clampOffset(nextX: number, nextY: number, currentZoom: number) {
    const { maxX, maxY } = getScaledDimensions(currentZoom);
    return {
      x: Math.min(maxX, Math.max(-maxX, nextX)),
      y: Math.min(maxY, Math.max(-maxY, nextY)),
    };
  }

  function handleZoomChange(nextZoom: number) {
    const clampedZoom = Math.min(3, Math.max(1, nextZoom));
    setZoom(clampedZoom);
    setOffset((prev) => clampOffset(prev.x, prev.y, clampedZoom));
  }

  async function handleConfirm() {
    if (!imgRef.current || !naturalSize || cropping || busy) return;
    setCropping(true);
    setError("");
    try {
      const canvas = document.createElement("canvas");
      canvas.width = OUTPUT_SIZE_PX;
      canvas.height = OUTPUT_SIZE_PX;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is unavailable in this browser.");

      const { drawW, drawH } = getScaledDimensions(zoom);
      const ratio = OUTPUT_SIZE_PX / CROP_VIEWPORT_PX;
      const targetW = drawW * ratio;
      const targetH = drawH * ratio;
      const drawX = (OUTPUT_SIZE_PX - targetW) / 2 + offset.x * ratio;
      const drawY = (OUTPUT_SIZE_PX - targetH) / 2 + offset.y * ratio;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, OUTPUT_SIZE_PX, OUTPUT_SIZE_PX);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(imgRef.current, drawX, drawY, targetW, targetH);

      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((result) => resolve(result), "image/jpeg", 0.9);
      });
      if (!blob) throw new Error("Could not crop this photo. Try a standard JPEG or PNG.");

      const safeBase = file.name.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "") || "profile-avatar";
      const croppedFile = new File([blob], `${safeBase}-cropped.jpg`, {
        type: "image/jpeg",
        lastModified: Date.now(),
      });
      await onConfirm(croppedFile);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process the cropped photo.");
    } finally {
      setCropping(false);
    }
  }

  const { drawW, drawH } = getScaledDimensions(zoom);

  return (
    <div className="zoro-cropper-backdrop" role="dialog" aria-modal="true" aria-labelledby="cropper-title">
      <div className="zoro-cropper-modal">
        <div className="zoro-cropper-header">
          <div>
            <p className="eyebrow">Profile photo adjustment</p>
            <h3 id="cropper-title">Position and crop your photo</h3>
          </div>
          <button
            type="button"
            className="button button-outline"
            disabled={cropping || busy}
            onClick={onCancel}
            aria-label="Close photo cropper"
          >
            Cancel
          </button>
        </div>

        <p className="zoro-cropper-hint">Drag the photo to center your face or avatar, then adjust zoom.</p>

        <div className="zoro-cropper-stage-wrap">
          <div
            className={`zoro-cropper-stage${shape === "circle" ? " is-circle" : " is-square"}`}
            style={{ width: CROP_VIEWPORT_PX, height: CROP_VIEWPORT_PX }}
            onPointerDown={(event) => {
              if (!naturalSize) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              dragStartRef.current = {
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                originX: offset.x,
                originY: offset.y,
              };
            }}
            onPointerMove={(event) => {
              const drag = dragStartRef.current;
              if (!drag || drag.pointerId !== event.pointerId) return;
              const next = clampOffset(
                drag.originX + (event.clientX - drag.x),
                drag.originY + (event.clientY - drag.y),
                zoom,
              );
              setOffset(next);
            }}
            onPointerUp={(event) => {
              if (dragStartRef.current?.pointerId === event.pointerId) {
                dragStartRef.current = null;
              }
            }}
            onPointerCancel={() => {
              dragStartRef.current = null;
            }}
          >
            {imageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                ref={imgRef}
                src={imageUrl}
                alt="Crop preview"
                draggable={false}
                onLoad={(e) => {
                  const target = e.currentTarget;
                  setNaturalSize({
                    width: target.naturalWidth || CROP_VIEWPORT_PX,
                    height: target.naturalHeight || CROP_VIEWPORT_PX,
                  });
                }}
                onError={() => setError("Could not preview this photo. Choose a valid JPEG, PNG, or WebP image.")}
                style={{
                  width: `${drawW}px`,
                  height: `${drawH}px`,
                  transform: `translate(${offset.x}px, ${offset.y}px)`,
                }}
              />
            )}
          </div>
        </div>

        <div className="zoro-cropper-controls">
          <label className="zoro-zoom-label">
            <span>Zoom ({zoom.toFixed(1)}x)</span>
            <input
              type="range"
              min={1}
              max={3}
              step={0.05}
              value={zoom}
              disabled={!naturalSize || cropping || busy}
              onChange={(e) => handleZoomChange(Number(e.target.value))}
            />
          </label>

          <div className="zoro-shape-toggle" role="group" aria-label="Preview mask shape">
            <button
              type="button"
              className={`button ${shape === "circle" ? "button-primary" : "button-outline"}`}
              onClick={() => setShape("circle")}
            >
              Circle preview
            </button>
            <button
              type="button"
              className={`button ${shape === "square" ? "button-primary" : "button-outline"}`}
              onClick={() => setShape("square")}
            >
              Square preview
            </button>
          </div>
        </div>

        {error && (
          <p className="zoro-inline-alert" role="status">
            {error}
          </p>
        )}

        <div className="zoro-cropper-footer">
          <label className="button button-outline">
            Choose another photo
            <input
              type="file"
              accept="image/*"
              className="visually-hidden"
              disabled={cropping || busy}
              onChange={(event) => {
                const nextFile = event.target.files?.[0];
                event.currentTarget.value = "";
                if (nextFile) onReplaceFile(nextFile);
              }}
            />
          </label>
          <button
            type="button"
            className="button button-primary"
            disabled={!naturalSize || cropping || busy}
            onClick={() => void handleConfirm()}
          >
            {cropping || busy ? "Uploading cropped photo…" : "Confirm crop & upload"}
          </button>
        </div>
      </div>
    </div>
  );
}
