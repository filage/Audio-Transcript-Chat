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
});

export const API_BASE = API_URL;

export type Segment = {
  start: number;
  end: number;
  text: string;
  speaker?: string | null;
  words?: Array<{ start: number; end: number; word: string; speaker?: string | null }>;
};

export type Analysis = {
  summary: string;
  tasks: Array<{ text: string; assignee?: string | null; due?: string | null; timestamp?: string | null }>;
  facts: Array<{ text: string; type?: string; timestamp?: string | null }>;
  sentimentOverall: "positive" | "neutral" | "negative";
  sentimentTimeline: Array<{ start: number; end: number; label: string; score?: number }>;
  keywords: string[];
  speakers: Array<{ id: string; talkTimeSec: number; share: number }>;
};

export type Audio = {
  id: string;
  originalName: string;
  durationSec: number;
  language?: string;
  diarized: boolean;
  speakerLabels?: Record<string, string>;
  transcript?: { fullText: string; segments: Segment[] };
  analysis?: Analysis;
};

export type Message = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoningDetails?: unknown;
  createdAt: string;
};

export type Chat = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  audioId?: string | null;
  audio?: Audio | null;
  messages?: Message[];
};

export async function streamMessage(
  chatId: string,
  content: string,
  callbacks: {
    onContent?: (delta: string) => void;
    onDone?: (msg: { id: string; content: string; reasoningDetails: unknown }) => void;
    onError?: (msg: string) => void;
  },
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/messages/${chatId}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Client-Id": CLIENT_ID,
    },
    body: JSON.stringify({ content }),
  });
  if (!res.ok || !res.body) {
    callbacks.onError?.(`HTTP ${res.status}`);
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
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
        try {
          const parsed = JSON.parse(data);
          if (event === "delta") callbacks.onContent?.(parsed.content ?? "");
          else if (event === "done") callbacks.onDone?.(parsed);
          else if (event === "error") callbacks.onError?.(parsed.message ?? "error");
        } catch { /* ignore */ }
      }
    }
  }
}
