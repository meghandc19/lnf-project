"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ZoroReportDraft, ZoroResponsePayload, ZoroSearchResultItem } from "@/lib/ai/zoro";
import {
  formatTextForSpeech,
  selectBestBrowserVoice,
  splitIntoSpeechChunks,
  type VoiceSelectionResult,
} from "@/lib/ai/speech-utils";

type ChatEntry = {
  id: string;
  role: "user" | "zoro";
  text: string;
  matches?: ZoroSearchResultItem[];
  navigation?: Array<{ label: string; href: string }>;
};

type BrowserSpeechRecognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type WindowWithSpeech = Window & {
  SpeechRecognition?: new () => BrowserSpeechRecognition;
  webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
};

const QUICK_PROMPTS = [
  "I lost my black wallet yesterday",
  "I found a water bottle near library",
  "How does Safe-Keeper work?",
] as const;

export default function ZoroWidget({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [messages, setMessages] = useState<ChatEntry[]>([
    {
      id: "welcome",
      role: "zoro",
      text: "Hi! I’m ZORO, your REVOK assistant. Ask me to search Lost & Found items, explain how REVOK or Safe-Keeper works, or type or speak to report a lost or found belonging.",
      navigation: [
        { label: "Search items", href: "/items" },
        { label: "How REVOK works", href: "/how-it-works" },
      ],
    },
  ]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [activeDraft, setActiveDraft] = useState<(ZoroReportDraft & { missingFields: string[]; readyToConfirm: boolean }) | null>(null);

  const [speechSupported] = useState(() => {
    if (typeof window === "undefined") return false;
    const win = window as WindowWithSpeech;
    return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
  });
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [micPermissionHint, setMicPermissionHint] = useState<"none" | "prompt" | "denied" | "service">("none");
  const [speakReplies, setSpeakReplies] = useState(false);
  const [speechState, setSpeechState] = useState<"idle" | "loading" | "speaking">("idle");
  const [activeVoiceLabel, setActiveVoiceLabel] = useState("");

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const seqRef = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const ttsCacheRef = useRef<Map<string, { url: string; label: string }>>(new Map());
  const browserVoiceRef = useRef<VoiceSelectionResult<SpeechSynthesisVoice> | null>(null);
  const speakSessionRef = useRef(0);

  function nextMsgId(prefix: string) {
    seqRef.current += 1;
    return `${prefix}-${seqRef.current}`;
  }

  const refreshBrowserVoices = useCallback(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      const voices = window.speechSynthesis.getVoices();
      browserVoiceRef.current = selectBestBrowserVoice(voices);
    } catch {
      browserVoiceRef.current = null;
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speakSessionRef.current += 1;
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {
        // Ignore audio reset failures.
      }
      audioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore Web Speech cancel failures.
      }
    }
    setSpeechState("idle");
    setActiveVoiceLabel("");
  }, []);

  useEffect(() => {
    refreshBrowserVoices();
    const synth = typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
    synth?.addEventListener?.("voiceschanged", refreshBrowserVoices);
    const cache = ttsCacheRef.current;

    return () => {
      synth?.removeEventListener?.("voiceschanged", refreshBrowserVoices);
      ttsAbortRef.current?.abort();
      if (audioRef.current) {
        try {
          audioRef.current.pause();
        } catch {
          // Ignore pause errors.
        }
      }
      if (synth) {
        try {
          synth.cancel();
        } catch {
          // Ignore cancel errors.
        }
      }
      for (const entry of cache.values()) {
        URL.revokeObjectURL(entry.url);
      }
      cache.clear();
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore cleanup stop errors.
      }
    };
  }, [refreshBrowserVoices]);

  useEffect(() => {
    if (open) {
      feedEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, activeDraft, open]);

  function speakViaBrowserFallback(cleanText: string, sessionId: number) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      if (speakSessionRef.current === sessionId) {
        setSpeechState("idle");
        setActiveVoiceLabel("");
      }
      return;
    }

    refreshBrowserVoices();
    const selection = browserVoiceRef.current;
    const chunks = splitIntoSpeechChunks(cleanText);
    if (!chunks.length) {
      if (speakSessionRef.current === sessionId) {
        setSpeechState("idle");
        setActiveVoiceLabel("");
      }
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const chosenVoice = selection?.voice ?? null;
      const label = chosenVoice
        ? `${chosenVoice.name}${selection?.quality === "standard-english" ? " (fallback)" : ""}`
        : "Browser English voice";

      setSpeechState("speaking");
      setActiveVoiceLabel(label);

      let idx = 0;
      const speakNextChunk = () => {
        if (speakSessionRef.current !== sessionId) return;
        if (idx >= chunks.length) {
          setSpeechState("idle");
          setActiveVoiceLabel("");
          return;
        }
        const utterance = new SpeechSynthesisUtterance(chunks[idx]);
        idx += 1;
        if (chosenVoice) {
          utterance.voice = chosenVoice;
          utterance.lang = chosenVoice.lang || "en-IN";
        } else {
          utterance.lang = "en-IN";
        }
        // Slightly warm, conversational rhythm without dragging or sounding rushed
        utterance.rate = selection?.quality.startsWith("natural") ? 1.03 : 1.04;
        utterance.pitch = selection?.quality === "standard-english" ? 0.96 : 1.0;
        utterance.volume = 1;
        utterance.onend = () => {
          if (speakSessionRef.current !== sessionId) return;
          if (idx < chunks.length) {
            setTimeout(speakNextChunk, 95);
          } else {
            setSpeechState("idle");
            setActiveVoiceLabel("");
          }
        };
        utterance.onerror = () => {
          if (speakSessionRef.current === sessionId) {
            setSpeechState("idle");
            setActiveVoiceLabel("");
          }
        };
        window.speechSynthesis.speak(utterance);
      };

      speakNextChunk();
    } catch {
      if (speakSessionRef.current === sessionId) {
        setSpeechState("idle");
        setActiveVoiceLabel("");
      }
    }
  }

  async function playAudioBlobUrl(url: string, label: string, cleanText: string, sessionId: number) {
    if (speakSessionRef.current !== sessionId) return;
    try {
      const audio = new Audio(url);
      audioRef.current = audio;
      setSpeechState("speaking");
      setActiveVoiceLabel(label);
      audio.onended = () => {
        if (speakSessionRef.current === sessionId) {
          audioRef.current = null;
          setSpeechState("idle");
          setActiveVoiceLabel("");
        }
      };
      audio.onerror = () => {
        audioRef.current = null;
        if (speakSessionRef.current === sessionId) {
          speakViaBrowserFallback(cleanText, sessionId);
        }
      };
      await audio.play();
    } catch {
      audioRef.current = null;
      if (speakSessionRef.current === sessionId) {
        speakViaBrowserFallback(cleanText, sessionId);
      }
    }
  }

  async function speakText(rawText: string) {
    if (!speakReplies || typeof window === "undefined") return;
    const cleanText = formatTextForSpeech(rawText, 240);
    if (!cleanText) return;

    stopSpeaking();
    const sessionId = speakSessionRef.current;

    refreshBrowserVoices();
    const browserSelection = browserVoiceRef.current;

    // Use native device voice immediately only when a genuine natural Indian-English male voice exists.
    if (browserSelection?.isNaturalIndianMale && browserSelection.voice) {
      speakViaBrowserFallback(cleanText, sessionId);
      return;
    }

    const cached = ttsCacheRef.current.get(cleanText);
    if (cached) {
      await playAudioBlobUrl(cached.url, cached.label, cleanText, sessionId);
      return;
    }

    const controller = new AbortController();
    ttsAbortRef.current = controller;
    setSpeechState("loading");
    setActiveVoiceLabel("Preparing natural voice…");

    try {
      const response = await fetch("/api/zoro/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: cleanText }),
        signal: controller.signal,
      });
      if (speakSessionRef.current !== sessionId) return;

      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok || !data.audioBase64) {
        speakViaBrowserFallback(cleanText, sessionId);
        return;
      }

      const byteString = atob(data.audioBase64);
      const bytes = new Uint8Array(byteString.length);
      for (let i = 0; i < byteString.length; i += 1) {
        bytes[i] = byteString.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: data.mimeType || "audio/wav" });
      const objectUrl = URL.createObjectURL(blob);

      if (ttsCacheRef.current.size >= 12) {
        const oldestKey = ttsCacheRef.current.keys().next().value;
        if (oldestKey) {
          const old = ttsCacheRef.current.get(oldestKey);
          if (old) URL.revokeObjectURL(old.url);
          ttsCacheRef.current.delete(oldestKey);
        }
      }
      const label = data.voiceLabel || "Gemini Natural Male (Orus · en-IN)";
      ttsCacheRef.current.set(cleanText, { url: objectUrl, label });
      await playAudioBlobUrl(objectUrl, label, cleanText, sessionId);
    } catch {
      if (speakSessionRef.current === sessionId) {
        speakViaBrowserFallback(cleanText, sessionId);
      }
    } finally {
      if (ttsAbortRef.current === controller) {
        ttsAbortRef.current = null;
      }
    }
  }

  async function getMicPermissionState(): Promise<"granted" | "prompt" | "denied" | "unknown"> {
    if (typeof navigator === "undefined" || !navigator.permissions?.query) return "unknown";
    try {
      const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
      return status.state;
    } catch {
      return "unknown";
    }
  }

  async function ensureMicrophoneAccess(forcePrompt: boolean): Promise<{ ok: true } | { ok: false; state: "prompt" | "denied" | "service" }> {
    const perm = await getMicPermissionState();
    if (perm === "denied" && !forcePrompt) {
      return { ok: false, state: "denied" };
    }
    if ((perm === "prompt" || forcePrompt) && typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
        return { ok: true };
      } catch (err) {
        const errName = err instanceof DOMException ? err.name : "";
        if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
          const after = await getMicPermissionState();
          return { ok: false, state: after === "prompt" ? "prompt" : "denied" };
        }
        return { ok: false, state: "service" };
      }
    }
    return { ok: true };
  }

  async function startVoiceRecording(forcePrompt = false) {
    stopSpeaking();
    setVoiceError("");
    setMicPermissionHint("none");
    if (listening && !forcePrompt) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore stop errors.
      }
      setListening(false);
      return;
    }

    const win = window as WindowWithSpeech;
    const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechCtor) {
      setVoiceError("Voice input is unavailable in this browser. Type your message below.");
      return;
    }

    const access = await ensureMicrophoneAccess(forcePrompt);
    if (!access.ok) {
      setMicPermissionHint(access.state);
      if (access.state === "prompt") {
        setVoiceError("Tap ‘Allow mic once / Allow’ when your browser asks for microphone access.");
      } else if (access.state === "denied") {
        setVoiceError("Microphone is blocked in browser settings. Enable Mic (or Allow once) in the address bar and tap Retry mic.");
      } else {
        setVoiceError("Could not connect to device microphone right now. Please retry or type below.");
      }
      return;
    }

    try {
      const rec = new SpeechCtor();
      rec.lang = "en-IN";
      rec.interimResults = true;
      rec.continuous = false;
      const basePrefix = input.trim() ? `${input.trim()} ` : "";
      rec.onresult = (event) => {
        const transcriptParts: string[] = [];
        for (let i = 0; i < event.results.length; i += 1) {
          const item = event.results[i]?.[0]?.transcript;
          if (item) transcriptParts.push(item);
        }
        const combined = `${basePrefix}${transcriptParts.join(" ").trim()}`.trim();
        setInput(combined.slice(0, 1000));
      };
      rec.onerror = async (event) => {
        setListening(false);
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          const currentPerm = await getMicPermissionState();
          if (currentPerm === "granted") {
            setMicPermissionHint("service");
            setVoiceError(
              "Chrome has microphone permission on, but browser voice service could not start. Tap Retry mic or check OS Microphone access.",
            );
          } else if (currentPerm === "prompt") {
            setMicPermissionHint("prompt");
            setVoiceError("Microphone permission is needed for this session. Tap Allow mic once to enable voice.");
          } else {
            setMicPermissionHint("denied");
            setVoiceError("Microphone is blocked for this site. Allow Mic in the address bar lock icon, then tap Retry mic.");
          }
        } else if (event.error === "no-speech") {
          setVoiceError("No speech detected. Tap the microphone to try again or type your message.");
        } else {
          setVoiceError("Voice recognition stopped. You can edit the text or tap Retry mic.");
        }
      };
      rec.onend = () => {
        setListening(false);
      };
      recognitionRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
      setMicPermissionHint("service");
      setVoiceError("Could not start voice recording right now. Tap Retry mic or type your message.");
    }
  }

  function toggleVoiceRecording() {
    void startVoiceRecording(false);
  }

  async function sendMessage(textOverride?: string) {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;

    stopSpeaking();

    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore stop errors.
      }
      setListening(false);
    }

    const userMsg: ChatEntry = { id: nextMsgId("u"), role: "user", text };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!textOverride) setInput("");
    setVoiceError("");
    setSending(true);

    try {
      const response = await fetch("/api/zoro/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          history: nextHistory
            .filter((entry) => entry.id !== "welcome")
            .slice(-8)
            .map((entry) => ({ role: entry.role, text: entry.text })),
          existingDraft: activeDraft
            ? {
                type: activeDraft.type,
                title: activeDraft.title ?? null,
                category: activeDraft.category ?? null,
                color: activeDraft.color ?? null,
                brand: activeDraft.brand ?? null,
                description: activeDraft.description ?? null,
                location: activeDraft.location ?? null,
                occurredAtLocal: activeDraft.occurredAtLocal ?? null,
                occurredAtApproximate: Boolean(activeDraft.occurredAtApproximate),
                custodyStatus: activeDraft.custodyStatus ?? null,
                privateDetails: activeDraft.privateDetails ?? null,
              }
            : null,
        }),
      });

      const payload = (await response.json()) as Partial<ZoroResponsePayload> & { message?: string };
      if (!response.ok || !payload.ok) {
        setMessages((prev) => [
          ...prev,
          {
            id: nextMsgId("z"),
            role: "zoro",
            text: payload.message ?? "I couldn’t process that request right now. REVOK’s search and report forms still work normally.",
          },
        ]);
        return;
      }

      const zoroReplyText = payload.reply ?? "How else can I help with REVOK?";
      setMessages((prev) => [
        ...prev,
        {
          id: nextMsgId("z"),
          role: "zoro",
          text: zoroReplyText,
          matches: payload.matches ?? [],
          navigation: payload.navigation ?? [],
        },
      ]);
      if (payload.reportDraft !== undefined) {
        setActiveDraft(payload.reportDraft);
      }
      void speakText(zoroReplyText);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: nextMsgId("z"),
          role: "zoro",
          text: "Could not reach ZORO right now. Please check your connection or use REVOK’s normal search and reporting pages.",
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  const userPromptCount = messages.filter((entry) => entry.role === "user").length;
  const maxPromptsPerSession = 5;
  const reachedPromptLimit = userPromptCount >= maxPromptsPerSession && !sending;

  const resetChat = useCallback(() => {
    stopSpeaking();
    setMessages((prev) => prev.slice(0, 1));
    setActiveDraft(null);
    setVoiceError("");
    setMicPermissionHint("none");
  }, [stopSpeaking]);

  useEffect(() => {
    if (!reachedPromptLimit) return;
    const timer = setTimeout(() => {
      resetChat();
    }, 6000);
    return () => clearTimeout(timer);
  }, [reachedPromptLimit, resetChat]);

  function handleClose() {
    stopSpeaking();
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore stop errors.
      }
      setListening(false);
    }
    if (userPromptCount >= maxPromptsPerSession) {
      resetChat();
    }
    onClose();
  }

  function handleNavigateClose() {
    handleClose();
  }

  if (!open) return null;

  return (
    <aside className="zoro-panel" role="dialog" aria-label="ZORO AI Assistant">
      <header className="zoro-panel-header">
        <div className="zoro-panel-title">
          <span className="zoro-avatar" aria-hidden="true">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/img/zoro-launcher.webp"
              alt=""
              width={26}
              height={26}
              decoding="async"
            />
          </span>
          <div>
            <strong>ZORO</strong>
            <span>
              {userPromptCount > 0
                ? `${Math.min(userPromptCount, maxPromptsPerSession)}/${maxPromptsPerSession} prompts`
                : "REVOK AI Assistant"}
            </span>
          </div>
        </div>
        <div className="zoro-panel-header-actions">
          {speechState !== "idle" && (
            <button
              type="button"
              className="zoro-stop-speech-btn"
              onClick={stopSpeaking}
              aria-label="Stop ZORO speaking"
              title="Stop current speech"
            >
              Stop
            </button>
          )}
          <button
            type="button"
            className={`zoro-icon-btn${speakReplies ? " is-active" : ""}`}
            onClick={() => {
              const next = !speakReplies;
              if (!next) stopSpeaking();
              setSpeakReplies(next);
            }}
            title={speakReplies ? "Mute ZORO voice replies" : "Unmute ZORO voice replies"}
            aria-label={speakReplies ? "Mute ZORO voice replies" : "Unmute ZORO voice replies"}
          >
            {speakReplies ? "🔊" : "🔇"}
          </button>
          <button
            type="button"
            className="zoro-icon-btn"
            onClick={resetChat}
            title="Start new conversation"
            aria-label="Reset ZORO chat"
          >
            ↺
          </button>
          <button
            type="button"
            className="zoro-icon-btn zoro-close-btn"
            onClick={handleClose}
            aria-label="Close ZORO assistant"
          >
            ✕
          </button>
        </div>
      </header>

      <div className="zoro-feed">
        {messages.map((entry) => (
          <div key={entry.id} className={`zoro-msg zoro-msg-${entry.role}`}>
            <div className="zoro-bubble">
              <p>{entry.text}</p>

              {entry.matches && entry.matches.length > 0 && (
                <div className="zoro-search-results">
                  <small className="zoro-matches-note">
                    Possible matches (verification required):
                  </small>
                  {entry.matches.slice(0, 3).map((match) => (
                    <Link
                      key={`${match.type}-${match.id}`}
                      href={`/items/${match.type.toLowerCase()}/${encodeURIComponent(match.id)}`}
                      className="zoro-match-card"
                      onClick={handleNavigateClose}
                    >
                      {match.imageUrl ? (
                        <Image
                          src={match.imageUrl}
                          alt={match.title}
                          width={44}
                          height={44}
                          unoptimized
                        />
                      ) : (
                        <span className="zoro-match-placeholder" aria-hidden="true">
                          {match.type === "FOUND" ? "📦" : "🔎"}
                        </span>
                      )}
                      <div>
                        <strong>{match.title}</strong>
                        <small>
                          {match.type === "FOUND" ? "Found" : "Lost"} · {match.status.toLowerCase()} · {match.location}
                        </small>
                      </div>
                    </Link>
                  ))}
                </div>
              )}

              {entry.navigation && entry.navigation.length > 0 && (
                <div className="zoro-nav-pills">
                  {entry.navigation.map((nav) => (
                    <Link
                      key={nav.href}
                      href={nav.href}
                      className="zoro-nav-pill"
                      onClick={handleNavigateClose}
                    >
                      {nav.label} →
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}

        {messages.length === 1 && !sending && !activeDraft && (
          <div className="zoro-quick-prompts" aria-label="Suggested prompts">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="zoro-chip-btn"
                disabled={sending}
                onClick={() => void sendMessage(prompt)}
              >
                {prompt}
              </button>
            ))}
          </div>
        )}

        {sending && (
          <div className="zoro-msg zoro-msg-zoro">
            <div className="zoro-bubble zoro-typing">ZORO is thinking…</div>
          </div>
        )}
        <div ref={feedEndRef} />
      </div>

      {speechState !== "idle" && (
        <div className="zoro-speech-bar" role="status">
          <span>
            {speechState === "loading" ? "Connecting natural voice…" : `Speaking · ${activeVoiceLabel || "ZORO"}`}
          </span>
          <button type="button" onClick={stopSpeaking}>
            Stop voice
          </button>
        </div>
      )}
      {reachedPromptLimit && (
        <div className="zoro-speech-bar" role="status">
          <span>5/5 prompts reached — refreshing chat automatically…</span>
          <button type="button" onClick={resetChat}>
            Refresh now
          </button>
        </div>
      )}
      {voiceError && (
        <div className="zoro-voice-status" role="status">
          <span>{voiceError}</span>
          {micPermissionHint !== "none" && (
            <button
              type="button"
              className="zoro-voice-retry-btn"
              onClick={() => void startVoiceRecording(true)}
            >
              {micPermissionHint === "prompt" ? "Allow mic once" : "Retry mic"}
            </button>
          )}
        </div>
      )}
      {listening && (
        <p className="zoro-voice-status is-listening" role="status">
          Listening… speak clearly, then review your words or tap mic to stop.
        </p>
      )}

      <form
        className="zoro-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
      >
        {speechSupported && (
          <button
            type="button"
            className={`zoro-mic-btn${listening ? " is-listening" : ""}`}
            onClick={toggleVoiceRecording}
            aria-label={listening ? "Stop voice input" : "Speak to ZORO"}
            title={listening ? "Stop voice input" : "Voice input"}
          >
            🎙
          </button>
        )}
        <textarea
          rows={1}
          maxLength={1000}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void sendMessage();
            }
          }}
          placeholder="Ask ZORO or describe your item…"
          aria-label="Message ZORO"
          disabled={sending}
        />
        <button
          type="submit"
          className="zoro-send-btn"
          disabled={sending || !input.trim()}
          aria-label="Send message to ZORO"
        >
          Send
        </button>
      </form>
    </aside>
  );
}
