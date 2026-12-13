import axios from "axios";
import { nanoid } from "nanoid";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:3001";

function getClientId(): string {
  const existing = localStorage.getItem("clientId");
  if (existing) return existing;
  const id = nanoid(24);
  localStorage.setItem("clientId", id);
  return id;
}

export const CLIENT_ID = getClientId();

export const api = axios.create({
  baseURL: `${API_URL}/api`,
  headers: { "X-Client-Id": CLIENT_ID },
  timeout: 30_000,
});

export const API_BASE = API_URL;

export function apiError(error: unknown, fallback: string) {
  if (axios.isAxiosError(error) && typeof error.response?.data?.error === "string") return error.response.data.error;
  return fallback;
}

export type Connector = {
  state: "missing" | "configured" | "reachable" | "denied" | "unavailable";
  detail: string;
  model: string;
};

export type Connections = {
  local: Connector;
  soniox: Connector;
  openRouter: Connector;
  maxUploadMb: number;
  transcriptionProvider: string;
  checkedAt?: string;
};

export function notifyRecordsChanged() {
  window.dispatchEvent(new Event("audiochat:records-changed"));
}

export type Segment = {
  start: number;
  end: number;
  text: string;
  speaker?: string | null;
  confidence?: number;
  language?: string;
  words?: Array<{ start: number; end: number; word: string; speaker?: string | null }>;
};

export type Analysis = {
  summary: string;
  tasks: Array<{ text: string; assignee?: string | null; due?: string | null; timestamp?: string | null; evidence?: Evidence[] }>;
  facts: Array<{ text: string; type?: string; timestamp?: string | null; evidence?: Evidence[] }>;
  sentimentOverall: "positive" | "neutral" | "negative";
  sentimentTimeline: Array<{ start: number; end: number; label: string; score?: number }>;
  keywords: string[];
  speakers: Array<{ id: string; talkTimeSec: number; share: number }>;
};

export type Evidence = { segmentIndex: number; quote: string };

export type ArchiveMatch = {
  chatId: string;
  title: string;
  name: string;
  hasAudio: boolean;
  segmentIndex: number;
  start: number;
  end: number;
  text: string;
  speaker: string | null;
};

export type Audio = {
  id: string;
  originalName: string;
  durationSec: number;
  language?: string;
  diarized: boolean;
  hasAudio?: boolean;
  speakerLabels?: Record<string, string>;
  transcript?: { fullText: string; segments: Segment[]; processingReport?: ProcessingReport | null };
  analysis?: Analysis;
};

export type ProcessingReport = {
  monologue?: unknown;
  youtubeId?: string;
  provider: string;
  steps: Array<{ agent: string; status: "completed" | "warning"; detail: string; durationMs: number }>;
  issues: Array<{ segmentIndex: number; code: string; message: string }>;
  warnings: string[];
  analysisStale?: boolean;
  speakerIds?: string[];
  audit?: {
    status: "verified" | "partial" | "unavailable";
    accepted: number;
    revised: number;
    omitted: number;
    failures: number;
    error?: string;
    events: Array<{ role: "manager" | "analyst" | "reviewer"; part: number; action: string; detail: string }>;
  };
};

export type Message = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoningDetails?: unknown;
  createdAt: string;
};

export type Chat = {
  pinned?: boolean;
  bookmarks?: Array<{segmentIndex:number;note:string}>;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  audioId?: string | null;
  audio?: Audio | null;
  messages?: Message[];
  processingJob?: {
    progress?: {seconds:number;total:number;voices:number;saved:number;parts:number};
    analysis?: {completed:number;count:number};
    status: "queued" | "running" | "failed" | "done";
    stage: "queued" | "download" | "transcription" | "analysis" | "failed" | "done";
    download?: {bytes:number;total?:number};
    originalName: string;
    provider?: "local" | "soniox" | "groq" | null;
    error: string | null;
  } | null;
};

export async function streamMessage(
  chatId: string,
  content: string,
  callbacks: {
    onContent?: (delta: string) => void;
    onDone?: (msg: { id: string; content: string }) => void;
  },
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/messages/${chatId}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Client-Id": CLIENT_ID,
    },
    body: JSON.stringify({ content }),
    signal,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Сервер вернул ошибку ${res.status}.`);
  }
  if (!res.body) throw new Error("Сервер не начал отправку ответа.");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.startsWith("event:")) {
          event = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          const data = line.slice(5).trim();
          let parsed;
          try { parsed = JSON.parse(data); } catch { continue; }
          if (event === "delta") callbacks.onContent?.(parsed.content ?? "");
          else if (event === "done") {
            callbacks.onDone?.(parsed);
            return;
          } else if (event === "error") {
            throw new Error(parsed.message ?? "Не удалось получить ответ.");
          }
        }
      }
    }
    throw new Error("Ответ оборвался. Попробуйте ещё раз.");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
