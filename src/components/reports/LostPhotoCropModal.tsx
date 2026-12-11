"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { MAX_LOST_IMAGE_BYTES } from "@/lib/items/lost-photo-helpers";

type LostPhotoCropModalProps = {
  file: File;
  originalFile: File;
  isCropped: boolean;
  onClose: () => void;
  onKeepOriginal: () => void;
  onConfirmCrop: (croppedFile: File) => void;
};

const STAGE_SIZE_PX = 240;
const OUTPUT_SIZE_PX = 960;

export default function LostPhotoCropModal({
  file,
  originalFile,
  isCropped,
  onClose,
  onKeepOriginal,
  onConfirmCrop,
}: LostPhotoCropModalProps) {
  const sourceFile = originalFile ?? file;
  const imageUrl = useMemo(() => URL.createObjectURL(sourceFile), [sourceFile]);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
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
    if (!naturalSize) {
      return { drawW: STAGE_SIZE_PX, drawH: STAGE_SIZE_PX, maxX: 0, maxY: 0 };
    }
    const baseScale = Math.max(STAGE_SIZE_PX / naturalSize.width, STAGE_SIZE_PX / naturalSize.height);
    const totalScale = baseScale * currentZoom;
    const drawW = naturalSize.width * totalScale;
    const drawH = naturalSize.height * totalScale;
    const maxX = Math.max(0, (drawW - STAGE_SIZE_PX) / 2);
    const maxY = Math.max(0, (drawH - STAGE_SIZE_PX) / 2);
    return { drawW, drawH, maxX, maxY };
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

  async function handleDone() {
    if (!imgRef.current || !naturalSize || cropping) return;
    setCropping(true);
    setError("");
    try {
      const canvas = document.createElement("canvas");
      canvas.width = OUTPUT_SIZE_PX;
      canvas.height = OUTPUT_SIZE_PX;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Cropping is unavailable in this browser.");

      const { drawW, drawH } = getScaledDimensions(zoom);
      const ratio = OUTPUT_SIZE_PX / STAGE_SIZE_PX;
      const targetW = drawW * ratio;
      const targetH = drawH * ratio;
      const drawX = (OUTPUT_SIZE_PX - targetW) / 2 + offset.x * ratio;
      const drawY = (OUTPUT_SIZE_PX - targetH) / 2 + offset.y * ratio;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, OUTPUT_SIZE_PX, OUTPUT_SIZE_PX);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(imgRef.current, drawX, drawY, targetW, targetH);

      let blob: Blob | null = null;
      for (const quality of [0.92, 0.84, 0.74]) {
        const candidate = await new Promise<Blob | null>((resolve) => {
          canvas.toBlob((res) => resolve(res), "image/jpeg", quality);
        });
        if (candidate && candidate.size <= MAX_LOST_IMAGE_BYTES) {
          blob = candidate;
          break;
        }
      }

      if (!blob) {
        throw new Error("Cropped photo exceeds 3 MB. Keep the original or choose a smaller photo.");
      }

      const safeBase = sourceFile.name.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "") || "lost-item";
      const croppedFile = new File([blob], `${safeBase}-crop.jpg`, {
        type: "image/jpeg",
        lastModified: Date.now(),
      });
      onConfirmCrop(croppedFile);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not crop this photo.");
    } finally {
      setCropping(false);
    }
  }

  const { drawW, drawH } = getScaledDimensions(zoom);

  return (
    <div className="zoro-cropper-backdrop" role="dialog" aria-modal="true" aria-labelledby="lost-crop-title">
      <div className="zoro-cropper-modal">
        <div className="zoro-cropper-header">
          <div>
            <p className="eyebrow">Adjust photo</p>
            <h3 id="lost-crop-title">Crop item photo</h3>
          </div>
          <button
            type="button"
            className="popover-close-btn"
            onClick={onClose}
            disabled={cropping}
            aria-label="Close crop window"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <p className="zoro-cropper-hint">Drag to position the item and zoom if needed.</p>

        <div className="zoro-cropper-stage-wrap">
          <div
            className="zoro-cropper-stage is-square"
            style={{ width: STAGE_SIZE_PX, height: STAGE_SIZE_PX }}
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
                alt="Crop item preview"
                draggable={false}
                onLoad={(event) => {
                  const target = event.currentTarget;
                  setNaturalSize({
                    width: target.naturalWidth || STAGE_SIZE_PX,
                    height: target.naturalHeight || STAGE_SIZE_PX,
                  });
                }}
                onError={() => {
                  setError("This image format cannot be cropped in your browser. Keep the original photo instead.");
                }}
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
              disabled={!naturalSize || cropping}
              onChange={(event) => handleZoomChange(Number(event.target.value))}
            />
          </label>
        </div>

        {error && (
          <p className="zoro-inline-alert" role="status">
            {error}
          </p>
        )}

        <div className="zoro-cropper-footer">
          <button
            type="button"
            className="button button-outline"
            disabled={cropping}
            onClick={() => {
              if (isCropped) onKeepOriginal();
              else onClose();
            }}
          >
            Keep original
          </button>
          <button
            type="button"
            className="button button-primary"
            disabled={!naturalSize || cropping}
            onClick={() => void handleDone()}
          >
            {cropping ? "Applying…" : "Done"}
          </button>
        </div>
      </div>
    </div>
  );
}
