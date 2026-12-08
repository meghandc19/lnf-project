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

  function openAssistant() {
    setHasLoaded(true);
    setOpen(true);
  }

  return (
    <>
      {hasLoaded && <ZoroWidget open={open} onClose={() => setOpen(false)} />}
      {!open && (
        <button
          type="button"
          className="zoro-fab"
          onClick={openAssistant}
          aria-label="Open ZORO AI Assistant"
          title="Ask ZORO AI"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/img/zoro-launcher.webp"
            alt="ZORO AI Assistant"
            width={42}
            height={42}
            decoding="async"
            className="zoro-fab-logo"
          />
          <span className="zoro-fab-badge" aria-hidden="true">AI</span>
        </button>
      )}
    </>
  );
}
