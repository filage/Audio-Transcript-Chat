import { env } from "../env.js";
import { localMlEndpoint } from "./local-ml.js";

type ConnectionState = "missing" | "configured" | "reachable" | "denied" | "unavailable";
type ConnectionStatus = { state: ConnectionState; detail: string; model: string };

function initialStatus(apiKey: string, variable: string, model: string): ConnectionStatus {
  return apiKey.trim()
    ? { state: "configured", detail: "Ключ указан. Проверьте подключение.", model }
    : { state: "missing", detail: `Добавьте ${variable} в backend/.env.`, model };
}

export function connectionSettings() {
  const local: ConnectionStatus = {
    state: "configured",
    model: "faster-whisper · ECAPA-TDNN",
    detail: "Для локальной обработки запустите Python-сервис.",
  };
  return {
    local,
    soniox: initialStatus(env.SONIOX_API_KEY, "SONIOX_API_KEY", env.SONIOX_MODEL),
    openRouter: initialStatus(env.OPENROUTER_API_KEY, "OPENROUTER_API_KEY", env.OPENROUTER_MODEL),
    transcriptionProvider: env.TRANSCRIPTION_PROVIDER,
    maxUploadMb: env.MAX_UPLOAD_MB,
  };
}

async function readMetadata(base: string, endpoint: string, key: string) {
  const url = new URL(`${base.replace(/\/$/, "")}${endpoint}`);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Error("Invalid provider URL");
  const reply = await fetch(url, {
    headers: { Authorization: `Bearer ${key.trim()}` },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  return reply;
}

function statusFromHttp(status: number, model: string, name: string): ConnectionStatus {
  if (status === 401) return { model, state: "denied", detail: `${name} отклонил ключ (401). Проверьте ключ${name === "Soniox" ? " и регион проекта" : ""}.` };
  if (status === 403) return { model, state: "denied", detail: `${name} не разрешил запрос (403). Проверьте права ключа.` };
  if (status === 402) return { model, state: "denied", detail: `${name} требует доступный баланс (402).` };
  return { model, state: "unavailable", detail: `${name} вернул ошибку HTTP ${status}. Попробуйте позже.` };
}

export async function checkLocal(status: ConnectionStatus): Promise<ConnectionStatus> {
  try {
    const response = await fetch(localMlEndpoint("/health"), { signal: AbortSignal.timeout(2500), redirect: "error", cache: "no-store" });
    if (response.ok && response.headers.get("content-type")?.includes("application/json")) {
      const data = await response.json() as { ok?: boolean; model?: string; diarization?: string };
      if (data.ok && typeof data.model === "string" && data.diarization === "ECAPA-TDNN") {
        return { state: "reachable", model: `Whisper ${data.model} · ECAPA-TDNN`, detail: "Локальный сервис запущен. При первой обработке он загрузит модели, если их ещё нет." };
      }
    }
  } catch {
    // The local service is optional while another mode is selected.
  }
  return { ...status, state: "unavailable", detail: "Локальный сервис недоступен. Запустите npm run dev:ml." };
}

async function checkSoniox(status: ConnectionStatus): Promise<ConnectionStatus> {
  if (status.state === "missing") return status;
  try {
    const statuses = await Promise.all(["/files?limit=1", "/transcriptions?limit=1"].map(async (endpoint) => {
      const response = await readMetadata(env.SONIOX_BASE_URL, endpoint, env.SONIOX_API_KEY);
      await response.body?.cancel().catch(() => undefined);
      return response.status;
    }));
    const rejected = statuses.find((code) => code < 200 || code >= 300);
    if (rejected) return statusFromHttp(rejected, status.model, "Soniox");
    return { ...status, state: "reachable", detail: "Ключ принят. Права на запись и баланс проверяются при транскрибации." };
  } catch {
    return { ...status, state: "unavailable", detail: "Не удалось связаться с Soniox. Проверьте сеть и региональный URL." };
  }
}

async function checkOpenRouter(status: ConnectionStatus): Promise<ConnectionStatus> {
  if (status.state === "missing") return status;
  try {
    const response = await readMetadata(env.OPENROUTER_BASE_URL, "/key", env.OPENROUTER_API_KEY);
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return statusFromHttp(response.status, status.model, "OpenRouter");
    }
    const { data } = await response.json() as { data?: { limit_remaining?: number | null; is_management_key?: boolean } };
    if (!data) throw new Error("Unexpected provider response");
    if (data.is_management_key) return { ...status, state: "denied", detail: "Создайте ключ для вызовов моделей в OpenRouter." };
    if (typeof data.limit_remaining === "number" && data.limit_remaining <= 0) {
      return { ...status, state: "denied", detail: "Ключ принят, но его лимит исчерпан." };
    }
    return { ...status, state: "reachable", detail: "Ключ принят. Доступ к модели проверяется при анализе." };
  } catch {
    return { ...status, state: "unavailable", detail: "Не удалось связаться с OpenRouter. Проверьте сеть и URL." };
  }
}

type ConnectionReport = ReturnType<typeof connectionSettings> & { checkedAt: string };
let lastCheck: { timestamp: number; result: Promise<ConnectionReport> } | undefined;

export function checkConnections() {
  if (lastCheck && Date.now() - lastCheck.timestamp < 15_000) return lastCheck.result;
  const settings = connectionSettings();
  const result = Promise.all([checkLocal(settings.local), checkSoniox(settings.soniox), checkOpenRouter(settings.openRouter)])
    .then(([local, soniox, openRouter]) => ({ ...settings, local, soniox, openRouter, checkedAt: new Date().toISOString() }));
  lastCheck = { timestamp: Date.now(), result };
  return result;
}
