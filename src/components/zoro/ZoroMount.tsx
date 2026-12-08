"use client";

import dynamic from "next/dynamic";
import { useState } from "react";

const ZoroWidget = dynamic(() => import("./ZoroWidget"), {
  ssr: false,
  loading: () => null,
});

export default function ZoroMount() {
  const [open, setOpen] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);

  function toggleOpen() {
    setHasLoaded(true);
    setOpen((prev) => !prev);
  }

  return (
    <>
      {hasLoaded && <ZoroWidget open={open} onClose={() => setOpen(false)} />}
      {!open && (
        <button
          type="button"
          className="zoro-fab"
          onClick={toggleOpen}
          aria-label="Open ZORO AI Assistant"
        >
          <span className="zoro-fab-dot" aria-hidden="true">✦</span>
          <span className="zoro-fab-text">Ask ZORO</span>
        </button>
      )}
    </>
  );
}
