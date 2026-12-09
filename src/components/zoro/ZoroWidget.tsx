"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { ZoroReportDraft, ZoroResponsePayload, ZoroSearchResultItem } from "@/lib/ai/zoro";
import {
  formatTextForSpeech,
  selectBestBrowserVoice,
  splitIntoSpeechChunks,
  type VoiceSelectionResult,
} from "@/lib/ai/speech-utils";
import { ITEM_CATEGORIES, LOST_ITEM_CATEGORIES } from "@/lib/items/categories";

type ChatEntry = {
  id: string;
  role: "user" | "zoro";
  text: string;
  matches?: ZoroSearchResultItem[];
  navigation?: Array<{ label: string; href: string }>;
  submittedReport?: {
    id: string;
    type: "LOST" | "FOUND";
    title: string;
    handover?: {
      backupCode: string;
      custodianName: string;
      custodyLocation: string;
    };
  };
};

type StewardOption = {
  id: string;
  name: string;
  custodyLocation: string | null;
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
  "Any black wallet found?",
  "Help me report a lost item",
  "How does Safe-Keeper work?",
] as const;

function toDatetimeLocalValue(isoOrLocal: string | null | undefined): string {
  if (!isoOrLocal) return "";
  const trimmed = isoOrLocal.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed)) return trimmed.slice(0, 16);
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "";
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  const hours = String(parsed.getHours()).padStart(2, "0");
  const mins = String(parsed.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hours}:${mins}`;
}

function isFutureDate(date: Date): boolean {
  return date.getTime() > Date.now();
}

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
  const [draftImages, setDraftImages] = useState<File[]>([]);
  const [stewardId, setStewardId] = useState("");
  const [stewards, setStewards] = useState<StewardOption[]>([]);
  const [submittingDraft, setSubmittingDraft] = useState(false);
  const [draftError, setDraftError] = useState("");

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

  useEffect(() => {
    if (activeDraft?.type === "FOUND" && activeDraft.custodyStatus === "HANDOVER_PENDING" && stewards.length === 0) {
      fetch("/api/handovers", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (Array.isArray(data?.stewards)) {
            setStewards(data.stewards);
          }
        })
        .catch(() => undefined);
    }
  }, [activeDraft?.type, activeDraft?.custodyStatus, stewards.length]);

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
    setDraftError("");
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

  async function submitConfirmedDraft(event: FormEvent) {
    event.preventDefault();
    if (!activeDraft || submittingDraft) return;
    setDraftError("");

    const title = activeDraft.title?.trim() ?? "";
    const category = activeDraft.category?.trim() ?? "";
    const color = activeDraft.color?.trim() ?? "";
    const description = activeDraft.description?.trim() ?? "";
    const location = activeDraft.location?.trim() ?? "";
    const dateVal = toDatetimeLocalValue(activeDraft.occurredAtLocal);

    if (title.length < 3 || !category || description.length < 10 || location.length < 3 || !dateVal) {
      setDraftError("Please fill in item name, category, location, date/time, and at least 10 characters of description.");
      return;
    }
    if (activeDraft.type === "LOST" && color.length < 2) {
      setDraftError("Please include the item’s color for a Lost item report.");
      return;
    }

    const occurredDate = new Date(dateVal);
    if (Number.isNaN(occurredDate.getTime()) || isFutureDate(occurredDate)) {
      setDraftError("Please select a valid date and time that is not in the future.");
      return;
    }

    if (activeDraft.type === "FOUND" && activeDraft.custodyStatus === "HANDOVER_PENDING" && !stewardId) {
      setDraftError("Select an active Safe-Keeper or choose 'Keep it with me'.");
      return;
    }

    setSubmittingDraft(true);
    try {
      const form = new FormData();
      form.set("type", activeDraft.type);
      form.set("title", title);
      form.set("category", category);
      if (color) form.set("color", color);
      if (activeDraft.brand?.trim()) form.set("brand", activeDraft.brand.trim());
      form.set("description", description);
      form.set("location", location);
      form.set("occurredAt", occurredDate.toISOString());
      if (activeDraft.occurredAtApproximate) form.set("occurredAtApproximate", "true");
      if (activeDraft.privateDetails?.trim()) form.set("privateDetails", activeDraft.privateDetails.trim());

      if (activeDraft.type === "FOUND") {
        const custody = activeDraft.custodyStatus ?? "WITH_FINDER";
        form.set("custodyStatus", custody);
        if (custody === "HANDOVER_PENDING" && stewardId) {
          form.set("stewardId", stewardId);
        }
      }

      for (const file of draftImages.slice(0, 3)) {
        form.append("images", file);
      }

      const res = await fetch("/api/items", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) {
        setDraftError(
          res.status === 401 || res.status === 403
            ? `${data.message ?? "Sign in and verify your phone number first."} You can open Login or Profile below.`
            : data.message ?? "Could not submit your report.",
        );
        return;
      }

      const createdReport = data.report as { id: string; type: "LOST" | "FOUND"; title: string };
      const handover = data.handover as { backupCode: string; custodianName: string; custodyLocation: string } | undefined;

      setMessages((prev) => [
        ...prev,
        {
          id: nextMsgId("z-sub"),
          role: "zoro",
          text: `Your ${createdReport.type.toLowerCase()} report “${createdReport.title}” is saved and queued for admin moderation review.`,
          submittedReport: {
            id: createdReport.id,
            type: createdReport.type,
            title: createdReport.title,
            handover: handover
              ? {
                  backupCode: handover.backupCode,
                  custodianName: handover.custodianName,
                  custodyLocation: handover.custodyLocation,
                }
              : undefined,
          },
          navigation: [
            { label: "Open in Dashboard", href: `/dashboard?view=${createdReport.type.toLowerCase()}` },
            { label: "View report", href: `/items/${createdReport.type.toLowerCase()}/${createdReport.id}` },
          ],
        },
      ]);
      setActiveDraft(null);
      setDraftImages([]);
      setStewardId("");
    } catch {
      setDraftError("Network error submitting your report. Your details are still kept here so you can retry.");
    } finally {
      setSubmittingDraft(false);
    }
  }

  const userPromptCount = messages.filter((entry) => entry.role === "user").length;
  const maxPromptsPerSession = 5;
  const reachedPromptLimit = userPromptCount >= maxPromptsPerSession && !sending;

  const resetChat = useCallback(() => {
    stopSpeaking();
    setMessages((prev) => prev.slice(0, 1));
    setActiveDraft(null);
    setDraftImages([]);
    setDraftError("");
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

  const categories = activeDraft?.type === "LOST" ? LOST_ITEM_CATEGORIES : ITEM_CATEGORIES;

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

              {entry.submittedReport?.handover && (
                <div className="zoro-handover-notice">
                  <strong>Safe-Keeper handover ready</strong>
                  <p>
                    Handover to {entry.submittedReport.handover.custodianName} (
                    {entry.submittedReport.handover.custodyLocation}). Backup code:{" "}
                    <code>{entry.submittedReport.handover.backupCode}</code>
                  </p>
                </div>
              )}

              {entry.matches && entry.matches.length > 0 && (
                <div className="zoro-search-results">
                  {entry.matches.map((match) => (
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
                          {match.type === "FOUND" ? "Found" : "Lost"} · {match.location} ·{" "}
                          {new Date(match.occurredAt).toLocaleDateString()}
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

        {activeDraft && (
          <form className="zoro-draft-card" onSubmit={(e) => void submitConfirmedDraft(e)}>
            <div className="zoro-draft-head">
              <div>
                <span className="report-kind">
                  {activeDraft.type === "LOST" ? "Lost report draft" : "Found report draft"}
                </span>
                <h4>Review &amp; confirm before submitting</h4>
              </div>
              <button
                type="button"
                className="zoro-draft-dismiss"
                onClick={() => setActiveDraft(null)}
              >
                Cancel draft
              </button>
            </div>

            {activeDraft.missingFields.length > 0 && (
              <p className="zoro-draft-missing">
                Still needed: {activeDraft.missingFields.join(", ")} (you can speak, type, or fill fields directly).
              </p>
            )}

            <div className="zoro-draft-grid">
              <label>
                Item name
                <input
                  type="text"
                  maxLength={100}
                  value={activeDraft.title ?? ""}
                  onChange={(e) => setActiveDraft({ ...activeDraft, title: e.target.value })}
                  placeholder="e.g., Black Casio calculator"
                />
              </label>

              <label>
                Category
                <select
                  value={activeDraft.category ?? ""}
                  onChange={(e) => setActiveDraft({ ...activeDraft, category: e.target.value })}
                >
                  <option value="">Select category</option>
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Color {activeDraft.type === "LOST" ? "(required)" : "(optional)"}
                <input
                  type="text"
                  maxLength={80}
                  value={activeDraft.color ?? ""}
                  onChange={(e) => setActiveDraft({ ...activeDraft, color: e.target.value })}
                  placeholder="e.g., Black"
                />
              </label>

              <label>
                Brand (optional)
                <input
                  type="text"
                  maxLength={100}
                  value={activeDraft.brand ?? ""}
                  onChange={(e) => setActiveDraft({ ...activeDraft, brand: e.target.value })}
                  placeholder="e.g., Casio"
                />
              </label>

              <label className="zoro-draft-full">
                {activeDraft.type === "LOST" ? "Last seen location" : "Found location"}
                <input
                  type="text"
                  maxLength={180}
                  value={activeDraft.location ?? ""}
                  onChange={(e) => setActiveDraft({ ...activeDraft, location: e.target.value })}
                  placeholder="e.g., Main Library 2nd floor"
                />
              </label>

              <label className="zoro-draft-full">
                Date &amp; time (IST)
                <input
                  type="datetime-local"
                  value={toDatetimeLocalValue(activeDraft.occurredAtLocal)}
                  onChange={(e) => setActiveDraft({ ...activeDraft, occurredAtLocal: e.target.value })}
                />
              </label>

              <label className="zoro-draft-full">
                Description
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={activeDraft.description ?? ""}
                  onChange={(e) => setActiveDraft({ ...activeDraft, description: e.target.value })}
                  placeholder="Unique features, scratches, stickers (10+ characters)"
                />
              </label>

              <label className="zoro-draft-full">
                Private verification hint (optional, kept private)
                <input
                  type="text"
                  maxLength={500}
                  value={activeDraft.privateDetails ?? ""}
                  onChange={(e) => setActiveDraft({ ...activeDraft, privateDetails: e.target.value })}
                  placeholder="Only visible to you and reviewers"
                />
              </label>

              {activeDraft.type === "FOUND" && (
                <label className="zoro-draft-full">
                  Custody option
                  <select
                    value={activeDraft.custodyStatus ?? "WITH_FINDER"}
                    onChange={(e) =>
                      setActiveDraft({
                        ...activeDraft,
                        custodyStatus: e.target.value as "WITH_FINDER" | "HANDOVER_PENDING",
                      })
                    }
                  >
                    <option value="WITH_FINDER">Keep it with me</option>
                    <option value="HANDOVER_PENDING">Give it to a Safe-Keeper</option>
                  </select>
                </label>
              )}

              {activeDraft.type === "FOUND" && activeDraft.custodyStatus === "HANDOVER_PENDING" && (
                <label className="zoro-draft-full">
                  Select Safe-Keeper
                  <select value={stewardId} onChange={(e) => setStewardId(e.target.value)}>
                    <option value="">Choose a Safe-Keeper</option>
                    {stewards.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} {s.custodyLocation ? `(${s.custodyLocation})` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="zoro-draft-full">
                Photos (optional, up to 3)
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => {
                    const selected = Array.from(e.target.files ?? []).slice(0, 3);
                    setDraftImages(selected);
                  }}
                />
                {draftImages.length > 0 && (
                  <small>{draftImages.length} photo(s) attached for upload.</small>
                )}
              </label>
            </div>

            {draftError && (
              <div className="zoro-inline-alert" role="status">
                <p>{draftError}</p>
                <div className="zoro-nav-pills">
                  <Link href="/login" className="zoro-nav-pill" onClick={handleNavigateClose}>Sign in →</Link>
                  <Link href="/profile#phone-settings-heading" className="zoro-nav-pill" onClick={handleNavigateClose}>Verify phone →</Link>
                </div>
              </div>
            )}

            <button type="submit" className="button button-primary zoro-confirm-submit" disabled={submittingDraft}>
              {submittingDraft ? "Submitting report…" : "Confirm & Submit Report"}
            </button>
          </form>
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
