import { chatComplete } from "./openrouter.js";
import type { WhisperSegment } from "./ml.js";

export type AnalysisResult = {
  summary: string;
  tasks: Array<{ text: string; assignee?: string | null; due?: string | null; timestamp?: string | null }>;
  facts: Array<{ text: string; type?: string; timestamp?: string | null }>;
  sentimentOverall: "positive" | "neutral" | "negative";
  sentimentTimeline: Array<{ start: number; end: number; label: string; score?: number }>;
  keywords: string[];
  speakers: Array<{ id: string; talkTimeSec: number; share: number }>;
};

function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function buildTranscriptForLLM(segments: WhisperSegment[], maxChars = 24000): string {
  const lines = segments.map((s) => {
    const sp = s.speaker ? ` ${s.speaker}` : "";
    return `[${fmtTime(s.start)}${sp}] ${s.text}`;
  });
  let text = lines.join("\n");
  if (text.length > maxChars) {
    text = text.slice(0, maxChars) + "\n...[обрезано]";
  }
  return text;
}

function speakerStats(segments: WhisperSegment[]) {
  const map = new Map<string, number>();
  let total = 0;
  for (const s of segments) {
    const id = s.speaker?.trim();
    if (!id) continue;
    const dur = Math.max(0, s.end - s.start);
    map.set(id, (map.get(id) ?? 0) + dur);
    total += dur;
  }
  return Array.from(map.entries()).map(([id, t]) => ({
    id,
    talkTimeSec: Number(t.toFixed(2)),
    share: total > 0 ? Number((t / total).toFixed(3)) : 0,
  }));
}

function normalizeLanguage(language?: string): string {
  const normalized = (language ?? "unknown").trim().toLowerCase();
  if (!normalized) return "unknown";
  if (normalized === "russian") return "ru";
  if (normalized === "english") return "en";
  return normalized;
}

function displaySpeaker(id: string | null | undefined): string {
  if (!id) return "Спикер";
  const n = parseInt(id.replace(/\D/g, "") || "0", 10);
  return `Спикер ${n + 1}`;
}

function isLikelyLyrics(segments: WhisperSegment[]): boolean {
  if (segments.length < 3) return false;
  const shortSegments = segments.filter((segment) => segment.text.trim().length > 0 && segment.text.trim().length <= 90).length;
  return shortSegments / segments.length >= 0.6;
}

function buildPlainTranscriptText(segments: WhisperSegment[]): string {
  const cleaned = segments
    .map((segment) => ({
      ...segment,
      text: segment.text.replace(/\s+/g, " ").trim(),
    }))
    .filter((segment) => segment.text);

  if (!cleaned.length) return "";

  if (cleaned.some((segment) => segment.speaker)) {
    return cleaned.map((segment) => `${displaySpeaker(segment.speaker)}: ${segment.text}`).join("\n");
  }

  if (isLikelyLyrics(cleaned)) {
    return cleaned.map((segment) => segment.text).join("\n");
  }

  const paragraphs: string[] = [];
  let current = "";

  for (const segment of cleaned) {
    current = current ? `${current} ${segment.text}` : segment.text;
    const endsSentence = /[.!?…]$/.test(segment.text);
    const longPause = segment.end - segment.start > 6;
    if (endsSentence || longPause || current.length > 260) {
      paragraphs.push(current.trim());
      current = "";
    }
  }

  if (current.trim()) paragraphs.push(current.trim());
  return paragraphs.join("\n\n");
}

async function formatTranscriptForReading(text: string, language?: string, hasSpeakers = false): Promise<string> {
  if (!text.trim()) return "";

  const normalizedLanguage = normalizeLanguage(language);
  const { content } = await chatComplete({
    messages: [
      {
        role: "system",
        content: `Ты приводишь аудиотранскрипт к удобному для чтения виду.
Не добавляй новый смысл, не сокращай и не удаляй фразы.
Если это похоже на песню или учебные реплики, сохраняй построчную структуру.
Если это явный диалог и меток спикеров нет, можно аккуратно разбить текст на реплики с префиксами "Спикер 1:" и "Спикер 2:", но только когда разделение действительно очевидно по содержанию.
Если уверенности нет, не выдумывай спикеров.
Если метки спикеров уже есть, обязательно сохрани их.
Никаких пояснений сверху или снизу, верни только итоговый текст.`,
      },
      {
        role: "user",
        content: `Язык аудио: ${normalizedLanguage}. Метки спикеров уже есть: ${hasSpeakers ? "да" : "нет"}. Приведи этот текст к удобному читаемому виду:\n\n${text}`,
      },
    ],
    temperature: 0.1,
  });

  return content.trim();
}

function buildAnalysisSystemPrompt(language?: string): string {
  const normalizedLanguage = normalizeLanguage(language);

  return `Ты — ассистент для анализа аудиотранскриптов. На вход — транскрипт с тайм-кодами и, если доступны, метками спикеров.
Верни СТРОГО валидный JSON без пояснений со следующей схемой:
{
  "summary": "краткое резюме 3-5 предложений",
  "tasks": [{"text":"...", "assignee":"Спикер 1|null", "due":"...|null", "timestamp":"mm:ss|null"}],
  "facts": [{"text":"...", "type":"person|org|date|number|location|event", "timestamp":"mm:ss|null"}],
  "sentimentOverall": "positive|neutral|negative",
  "sentimentTimeline": [{"start": 0, "end": 30, "label":"positive|neutral|negative", "score": 0.5}],
  "keywords": ["..."],
  "speakers": [{"id":"SPEAKER_00","talkTimeSec":12.5,"share":0.5}]
}
Исходный язык записи: ${normalizedLanguage}.
Все текстовые поля summary, tasks.text, facts.text и keywords заполняй на русском языке.
Если в записи важна исходная иностранная формулировка, можешь после русского описания кратко привести оригинал в кавычках или в скобках.
Значения facts.type оставляй только из схемы person|org|date|number|location|event.
В поле summary описывай именно аудиозапись или её содержание, а не \"транскрипт\". Предпочитай формулировки вроде \"В аудио звучит...\", \"На записи обсуждается...\", \"В песне говорится...\".
Задачи добавляй только если в записи есть явные поручения, договорённости, обещания что-то сделать или дедлайны.
Факты добавляй только если они действительно опираются на содержание записи.
Эмоции определяй по смыслу и формулировкам реплик/текста, не выдумывай их без основания.
Только JSON, ничего больше.`;
}

async function translateTranscriptToRussian(text: string, language?: string): Promise<string> {
  if (!text.trim()) return "";
  const normalizedLanguage = normalizeLanguage(language);
  if (normalizedLanguage === "ru") return text;

  const { content } = await chatComplete({
    messages: [
      {
        role: "system",
        content: `Ты переводишь аудиотранскрипт на русский язык.
Сохраняй структуру текста: абзацы, пустые строки, строки песни и префиксы вида \"Спикер 1:\".
Ничего не добавляй от себя и не сокращай.`,
      },
      {
        role: "user",
        content: `Исходный язык: ${normalizedLanguage}. Переведи на русский этот текст:\n\n${text}`,
      },
    ],
    temperature: 0.1,
  });

  return content.trim();
}

export async function buildTranscriptDisplay(segments: WhisperSegment[], language?: string): Promise<string> {
  const plainText = buildPlainTranscriptText(segments);
  if (!plainText) return "";

  const hasSpeakers = segments.some((segment) => !!segment.speaker);
  let formattedText = plainText;

  try {
    const polished = await formatTranscriptForReading(plainText, language, hasSpeakers);
    if (polished) formattedText = polished;
  } catch {
    formattedText = plainText;
  }

  const normalizedLanguage = normalizeLanguage(language);
  if (normalizedLanguage === "ru") return formattedText;

  try {
    const translated = await translateTranscriptToRussian(formattedText, normalizedLanguage);
    if (translated && translated !== formattedText) {
      return `Оригинальный текст:\n${formattedText}\n\nРусская версия:\n${translated}`;
    }
  } catch {
    return formattedText;
  }

  return formattedText;
}

export async function analyzeTranscript(segments: WhisperSegment[], language?: string): Promise<AnalysisResult> {
  const transcript = buildTranscriptForLLM(segments);
  const speakers = speakerStats(segments);
  const speakersBlock = speakers.length
    ? `\n\nСТАТИСТИКА СПИКЕРОВ:\n${JSON.stringify(speakers)}`
    : "";
  const userMsg = `РАСШИФРОВКА АУДИО:\n${transcript}${speakersBlock}`;

  const { content } = await chatComplete({
    messages: [
      { role: "system", content: buildAnalysisSystemPrompt(language) },
      { role: "user", content: userMsg },
    ],
    responseFormat: "json_object",
    temperature: 0.2,
  });

  const parsed = safeParseJson(content);
  return {
    summary: parsed.summary ?? "",
    tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    facts: Array.isArray(parsed.facts) ? parsed.facts : [],
    sentimentOverall: parsed.sentimentOverall ?? "neutral",
    sentimentTimeline: Array.isArray(parsed.sentimentTimeline) ? parsed.sentimentTimeline : [],
    keywords: Array.isArray(parsed.keywords) ? parsed.keywords : [],
    speakers: Array.isArray(parsed.speakers) ? parsed.speakers : speakers,
  };
}

function safeParseJson(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    // попытка извлечь { ... }
    const m = s.match(/\{[\s\S]*\}/);
    if (m) {
      try { return JSON.parse(m[0]); } catch { /* ignore */ }
    }
    return {};
  }
}

export const QA_SYSTEM_PROMPT = `Ты — интеллектуальный ассистент по аудиозаписи.
Отвечай ТОЛЬКО по содержимому транскрипта. Если данных нет — честно скажи "В записи об этом не говорится".
Отвечай на том же языке, на котором задан последний вопрос пользователя. Если пользователь явно просит перевод — переводи. Если цитируешь фразу из записи на другом языке, сохраняй оригинал и при необходимости давай перевод в скобках.
При ссылке на момент аудио указывай тайм-код в формате [mm:ss] и имя/идентификатор спикера, если он известен.
Формат ответа — markdown, кратко и структурированно.`;
