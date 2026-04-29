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

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldRetry(status: number) {
  return status === 429 || status >= 500;
}

async function openRouterFetch(body: Record<string, unknown>) {
  let lastErrorText = "";

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const res = await fetch(`${env.OPENROUTER_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
    });

    if (res.ok) return res;

    lastErrorText = await res.text().catch(() => "");
    if (!shouldRetry(res.status) || attempt === MAX_RETRIES) {
      throw new Error(`OpenRouter ${res.status}: ${lastErrorText}`);
    }

    const delay = RETRY_BASE_MS * 2 ** attempt;
    console.warn(`OpenRouter ${res.status}, retry ${attempt + 1}/${MAX_RETRIES} in ${delay}ms`);
    await sleep(delay);
  }

  throw new Error(`OpenRouter request failed: ${lastErrorText || "unknown error"}`);
}

export async function chatComplete(opts: OpenRouterOptions): Promise<{
  content: string;
  reasoning_details: unknown;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}> {
  if (!env.OPENROUTER_API_KEY) {
    throw new Error("OPENROUTER_API_KEY не задан в .env");
  }
  const body: Record<string, unknown> = {
    model: opts.model ?? env.OPENROUTER_MODEL,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.3,
  };
  if (opts.reasoning) body.reasoning = { enabled: true };
  if (opts.responseFormat === "json_object") {
    body.response_format = { type: "json_object" };
  }
  const res = await openRouterFetch(body);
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
  if (!env.OPENROUTER_API_KEY) {
    throw new Error("OPENROUTER_API_KEY не задан в .env");
  }
  const body: Record<string, unknown> = {
    model: opts.model ?? env.OPENROUTER_MODEL,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.5,
    stream: true,
  };
  if (opts.reasoning) body.reasoning = { enabled: true };
  const res = await openRouterFetch(body);
  if (!res.body) {
    throw new Error("OpenRouter stream error: empty response body");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalContent = "";
  let reasoningDetails: unknown = null;
  let usage: any = undefined;

  // eslint-disable-next-line no-constant-condition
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
      try {
        const parsed = JSON.parse(data);
        const choice = parsed.choices?.[0];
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
      } catch {
        // ignore
      }
    }
  }
  return { content: finalContent, reasoning_details: reasoningDetails, usage };
}
