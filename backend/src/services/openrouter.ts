import { setTimeout as sleep } from "node:timers/promises";
import { env } from "../env.js";

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
  reasoning_details?: unknown;
};

type OpenRouterOptions = {
  messages: ChatMessage[];
  reasoning?: boolean;
  responseFormat?: "json_object";
  temperature?: number;
  model?: string;
  maxTokens?: number;
  signal?: AbortSignal;
};

function headers() {
  return {
    Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "http://localhost:5173",
    "X-Title": "Audio Chat",
  };
}

const MAX_RETRIES = 3;
const RETRY_BASE_MS = 1200;

export class ModelProviderError extends Error {
  constructor(readonly status: number | null, message: string) {
    super(message);
    this.name = "ModelProviderError";
  }

  get setupIssue() {
    return this.status === null || [401, 402, 403, 404].includes(this.status);
  }
}

function providerError(status: number) {
  const descriptions: Record<number, string> = {
    401: "OpenRouter отклонил ключ. Проверьте OPENROUTER_API_KEY в настройках backend.",
    402: "Для анализа недостаточно средств или исчерпан лимит ключа OpenRouter.",
    403: "OpenRouter не разрешил вызов. Проверьте доступ ключа к выбранной модели.",
    404: "Модель OpenRouter недоступна. Проверьте OPENROUTER_MODEL в настройках backend.",
    429: "Достигнут лимит запросов OpenRouter. Попробуйте позже.",
  };
  return new ModelProviderError(status, descriptions[status] ?? `OpenRouter вернул ошибку HTTP ${status}.`);
}

function assertModelConfigured() {
  if (!env.OPENROUTER_API_KEY.trim()) {
    throw new ModelProviderError(null, "Добавьте OPENROUTER_API_KEY в настройки backend для анализа транскриптов.");
  }
}

function shouldRetry(status: number) {
  return status === 429 || status >= 500;
}

async function openRouterFetch(body: Record<string, unknown>, signal?: AbortSignal) {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const res = await fetch(`${env.OPENROUTER_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
      redirect: "error",
    });

    if (res.ok) return res;

    await res.body?.cancel().catch(() => undefined);
    if (!shouldRetry(res.status) || attempt === MAX_RETRIES) {
      throw providerError(res.status);
    }

    const delay = RETRY_BASE_MS * 2 ** attempt;
    console.warn(`OpenRouter ${res.status}, retry ${attempt + 1}/${MAX_RETRIES} in ${delay}ms`);
    await sleep(delay, undefined, { signal });
  }

  throw new Error("OpenRouter недоступен.");
}

export async function chatComplete(opts: OpenRouterOptions): Promise<{
  content: string;
  reasoning_details: unknown;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}> {
  assertModelConfigured();
  const body: Record<string, unknown> = {
    model: opts.model ?? env.OPENROUTER_MODEL,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.3,
  };
  if (opts.reasoning !== undefined) body.reasoning = { enabled: opts.reasoning };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (opts.responseFormat === "json_object") {
    body.response_format = { type: "json_object" };
  }
  const res = await openRouterFetch(body, opts.signal);
  const json = (await res.json()) as any;
  const msg = json.choices?.[0]?.message ?? {};
  return {
    content: msg.content ?? "",
    reasoning_details: msg.reasoning_details ?? null,
    usage: json.usage,
  };
}

export async function chatStream(
  opts: OpenRouterOptions,
  onChunk: (delta: { content?: string; reasoning?: string }) => void,
): Promise<{ content: string; reasoning_details: unknown; usage?: any }> {
  assertModelConfigured();
  const body: Record<string, unknown> = {
    model: opts.model ?? env.OPENROUTER_MODEL,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.5,
    stream: true,
    max_tokens: opts.maxTokens ?? 2000,
  };
  if (opts.reasoning) body.reasoning = { enabled: true };
  const res = await openRouterFetch(body, opts.signal);
  if (!res.body) {
    throw new Error("OpenRouter stream error: empty response body");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalContent = "";
  let reasoningDetails: unknown = null;
  let usage: any = undefined;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return { content: finalContent, reasoning_details: reasoningDetails, usage };
        let parsed;
        try { parsed = JSON.parse(data); } catch { continue; }
        if (parsed.error) throw new ModelProviderError(502, "OpenRouter прервал формирование ответа.");
        const choice = parsed.choices?.[0];
        if (choice?.finish_reason === "error") throw new ModelProviderError(502, "Модель прервала формирование ответа.");
        const delta = choice?.delta;
        if (delta?.content) {
          finalContent += delta.content;
          onChunk({ content: delta.content });
        }
        if (delta?.reasoning) {
          onChunk({ reasoning: delta.reasoning });
        }
        if (choice?.message?.reasoning_details) {
          reasoningDetails = choice.message.reasoning_details;
        }
        if (parsed.usage) usage = parsed.usage;
      }
    }
    throw new ModelProviderError(502, "Ответ оборвался. Попробуйте отправить вопрос ещё раз.");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
