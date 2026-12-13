import fs from "node:fs";
import axios, { type AxiosInstance } from "axios";
import FormData from "form-data";
import { setTimeout as sleep } from "node:timers/promises";
import { env } from "../env.js";
import type { TranscriptionOptions, TranscriptionResult, WhisperSegment } from "./ml.js";

export type SonioxToken = {
  text: string;
  start_ms: number;
  end_ms: number;
  speaker?: string | null;
  confidence?: number;
  language?: string | null;
  translation_status?: string | null;
  is_audio_event?: boolean | null;
};

// Tokens are subwords: concatenate verbatim, never insert spaces between tokens.
// Map provider IDs by first appearance to preserve the app's zero-based IDs.
export function normalizeSoniox(tokens: SonioxToken[], durationMs = 0): TranscriptionResult {
  const ids = new Map<string, string>();
  const languages = new Map<string, number>();
  const segments: WhisperSegment[] = [];
  let current: WhisperSegment | undefined;
  for (const token of tokens) {
    if (token.translation_status === "translation" || token.is_audio_event || !token.text || /^<[^>]+>$/.test(token.text.trim())) continue;
    if (!Number.isFinite(token.start_ms) || !Number.isFinite(token.end_ms) || token.start_ms < 0 || token.end_ms < token.start_ms) continue;
    const start = token.start_ms / 1000;
    const end = token.end_ms / 1000;
    let speaker: string | null = null;
    if (token.speaker != null && String(token.speaker).trim()) {
      const raw = String(token.speaker);
      if (!ids.has(raw)) ids.set(raw, `SPEAKER_${String(ids.size).padStart(2, "0")}`);
      speaker = ids.get(raw)!;
    }
    const language = token.language || undefined;
    if (language) languages.set(language, (languages.get(language) ?? 0) + Math.max(1, token.text.trim().length));
    const wordBoundary = /^\s/.test(token.text) || /[\s.!?…]$/.test(current?.text ?? "");
    if (!current || current.speaker !== speaker || start - current.end > 1.5 || (end - current.start > 18 && wordBoundary) || current.language !== language) {
      current = { start, end, text: "", speaker, words: [], language };
      segments.push(current);
    }
    current.text += token.text;
    current.end = Math.max(current.end, end);
    const confidence = typeof token.confidence === "number" && Number.isFinite(token.confidence)
      ? Math.max(0, Math.min(1, token.confidence)) : undefined;
    current.words.push({ start, end, word: token.text, speaker, confidence, language });
  }
  for (const segment of segments) {
    segment.text = segment.text.trim();
    const scores = segment.words.filter((word) => word.confidence !== undefined);
    if (scores.length) segment.confidence = scores.reduce((sum, word) => sum + word.confidence!, 0) / scores.length;
  }
  const nonempty = segments.filter((segment) => segment.text);
  return {
    segments: nonempty,
    fullText: nonempty.map((segment) => segment.text).join(" "),
    duration: Math.max(durationMs / 1000, ...nonempty.map((segment) => segment.end), 0),
    language: [...languages].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "unknown",
    diarized: nonempty.some((segment) => !!segment.speaker),
    provider: "soniox",
  };
}

type Settings = { apiKey: string; baseURL: string; model: string; timeoutMs: number; pollMs: number };
type Dependencies = { client?: AxiosInstance; sleep?: (ms: number) => Promise<unknown> };

// Dependency injection allows lifecycle tests without uploading real audio or using paid APIs.
export async function transcribeSoniox(
  filePath: string,
  originalName: string,
  options?: TranscriptionOptions,
  overrides: Partial<Settings> = {},
  dependencies: Dependencies = {},
): Promise<TranscriptionResult> {
  const settings: Settings = {
    apiKey: env.SONIOX_API_KEY, baseURL: env.SONIOX_BASE_URL,
    model: env.SONIOX_MODEL, timeoutMs: env.SONIOX_TIMEOUT_MS, pollMs: 1500, ...overrides,
  };
  if (!settings.apiKey) throw new Error("Добавьте SONIOX_API_KEY в backend/.env и перезапустите backend.");
  if (!Number.isFinite(settings.timeoutMs) || settings.timeoutMs <= 0) throw new Error("SONIOX_TIMEOUT_MS должен быть положительным числом.");
  const baseURL = new URL(settings.baseURL);
  if (baseURL.protocol !== "https:") throw new Error("SONIOX_BASE_URL должен использовать HTTPS.");
  await fs.promises.access(filePath);
  const client = dependencies.client ?? axios.create({
    baseURL: settings.baseURL.replace(/\/$/, ""),
    headers: { Authorization: `Bearer ${settings.apiKey}` },
    timeout: Math.min(60000, settings.timeoutMs),
    maxRedirects: 0,
  });
  const wait = dependencies.sleep ?? sleep;
  const deadline = Date.now() + settings.timeoutMs;
  const warnings: string[] = [];
  let fileId: string | undefined;
  let transcriptionId: string | undefined;
  let failure: Error | undefined;

  async function read(url: string) {
    for (let attempt = 0; ; attempt++) {
      if (Date.now() >= deadline) throw new Error("Превышено время ожидания Soniox. Попробуйте запись меньшей длительности.");
      try {
        return await client.get(url, { timeout: Math.min(30000, deadline - Date.now()) });
      } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        if (attempt >= 2 || (status !== 429 && !(status && status >= 500))) throw error;
        await wait(1000 * 2 ** attempt);
      }
    }
  }

  async function remove(url: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await client.delete(url, { timeout: 10000 }); return; }
      catch (error) {
        if (axios.isAxiosError(error) && error.response?.status === 404) return;
        if (attempt < 2) await wait(500 * 2 ** attempt);
      }
    }
    // Keep exact resource IDs for manual cleanup; never log Axios config containing API keys.
    console.warn(`Soniox: не удалось удалить ${url}`);
    warnings.push("Не удалось подтвердить удаление одного из рабочих ресурсов Soniox. Проверьте его в консоли Soniox; идентификатор записан в журнале backend.");
  }

  try {
    const form = new FormData();
    const stream = fs.createReadStream(filePath);
    form.append("file", stream, { filename: originalName });
    let uploaded;
    try {
      uploaded = await client.post("/files", form, { timeout: settings.timeoutMs, headers: form.getHeaders(), maxBodyLength: Infinity, maxContentLength: Infinity });
    } finally { stream.destroy(); }
    fileId = uploaded.data.id;
    if (!fileId) throw new Error("Soniox не вернул идентификатор загруженного файла.");
    const created = await client.post("/transcriptions", {
      file_id: fileId,
      model: settings.model,
      enable_speaker_diarization: true,
      enable_language_identification: true,
      ...(options?.language ? { language_hints: [options.language] } : {}),
    });
    transcriptionId = created.data.id;
    if (!transcriptionId) throw new Error("Soniox не вернул идентификатор транскрипции.");
    let duration = 0;
    while (true) {
      const { data } = await read(`/transcriptions/${encodeURIComponent(transcriptionId)}`);
      if (data.status === "error") throw new Error(`Soniox: ${data.error_message || data.error_type || "ошибка распознавания"}`);
      if (data.status === "completed") { duration = data.audio_duration_ms ?? 0; break; }
      if (data.status !== "queued" && data.status !== "processing") throw new Error("Soniox вернул неизвестный статус обработки.");
      await wait(settings.pollMs);
    }
    const { data } = await read(`/transcriptions/${encodeURIComponent(transcriptionId)}/transcript`);
    if (!Array.isArray(data.tokens)) throw new Error("Soniox не вернул токены транскрипта.");
    // Warnings reference this array and are populated by cleanup in finally.
    return { ...normalizeSoniox(data.tokens, duration), warnings };
  } catch (error) {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      failure = new Error(`Soniox${status ? ` HTTP ${status}` : " недоступен"}. ${status === 401 ? "Проверьте SONIOX_API_KEY." : status === 402 ? "Проверьте баланс в консоли Soniox." : "Проверьте настройки и повторите обработку."}`);
    } else {
      failure = error instanceof Error ? error : new Error("Ошибка обработки Soniox.");
    }
    throw failure;
  } finally {
    if (transcriptionId) await remove(`/transcriptions/${encodeURIComponent(transcriptionId)}`);
    if (fileId) await remove(`/files/${encodeURIComponent(fileId)}`);
    if (failure && warnings.length) failure.message += ` ${warnings[0]}`;
  }
}
