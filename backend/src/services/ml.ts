import fs from "node:fs";
import FormData from "form-data";
import axios from "axios";
import { env } from "../env.js";
import { transcribeLocal } from "./local-ml.js";
import { transcribeSoniox } from "./soniox.js";

export type WhisperWord = {
  start: number;
  end: number;
  word: string;
  speaker?: string | null;
  confidence?: number;
  language?: string;
};

export type WhisperSegment = {
  start: number;
  end: number;
  text: string;
  speaker?: string | null;
  words: WhisperWord[];
  confidence?: number;
  language?: string;
};

export type TranscriptionResult = {
  language: string;
  duration: number;
  segments: WhisperSegment[];
  fullText: string;
  diarized: boolean;
  provider?: string;
  warnings?: string[];
};

export const transcriptionProviders = ["local", "soniox", "groq"] as const;
export type TranscriptionProvider = typeof transcriptionProviders[number];

export type TranscriptionOptions = {
  jobId?: string;
  onAnalysis?: (completed:number,count:number)=>void;
  provider?: string;
  language?: string;
};

type GroqWord = {
  start?: number;
  end?: number;
  word?: string;
};

type GroqSegment = {
  start?: number;
  end?: number;
  text?: string;
  words?: GroqWord[];
};

type GroqTranscriptionResponse = {
  text?: string;
  language?: string;
  duration?: number;
  segments?: GroqSegment[];
  words?: GroqWord[];
};

function toNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeWord(word: GroqWord, fallbackStart = 0, fallbackEnd = 0): WhisperWord {
  return {
    start: toNumber(word.start, fallbackStart),
    end: toNumber(word.end, fallbackEnd),
    word: (word.word ?? "").trim(),
    speaker: null,
  };
}

function normalizeSegments(data: GroqTranscriptionResponse): WhisperSegment[] {
  if (Array.isArray(data.segments) && data.segments.length > 0) {
    return data.segments.map((segment) => {
      const start = toNumber(segment.start);
      const end = toNumber(segment.end, start);
      const words = Array.isArray(segment.words)
        ? segment.words.map((word) => normalizeWord(word, start, end)).filter((word) => word.word)
        : [];

      return {
        start,
        end,
        text: (segment.text ?? words.map((word) => word.word).join(" ")).trim(),
        speaker: null,
        words,
      };
    });
  }

  if (Array.isArray(data.words) && data.words.length > 0) {
    const words = data.words.map((word) => normalizeWord(word)).filter((word) => word.word);
    const start = words[0]?.start ?? 0;
    const end = words[words.length - 1]?.end ?? start;
    return [{
      start,
      end,
      text: words.map((word) => word.word).join(" ").trim(),
      speaker: null,
      words,
    }];
  }

  const text = (data.text ?? "").trim();
  return text
    ? [{ start: 0, end: toNumber(data.duration), text, speaker: null, words: [] }]
    : [];
}

export async function transcribeFile(filePath: string, originalName: string, options?: TranscriptionOptions): Promise<TranscriptionResult> {
  const provider = options?.provider ?? env.TRANSCRIPTION_PROVIDER;
  if (provider === "local") return transcribeLocal(filePath, options);
  if (provider === "soniox") return transcribeSoniox(filePath, originalName, options);
  if (provider !== "groq") throw new Error("Неизвестный TRANSCRIPTION_PROVIDER. Используйте local, soniox или groq.");
  if (!env.GROQ_API_KEY) throw new Error("Добавьте GROQ_API_KEY в backend/.env");
  const form = new FormData();
  form.append("file", fs.createReadStream(filePath), { filename: originalName });
  form.append("model", env.GROQ_TRANSCRIPTION_MODEL);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "segment");
  form.append("timestamp_granularities[]", "word");
  if (options?.language) form.append("language", options.language);

  try {
    const res = await axios.post<GroqTranscriptionResponse>(
      `${env.GROQ_BASE_URL}/audio/transcriptions`,
      form,
      {
        headers: {
          ...form.getHeaders(),
          Authorization: `Bearer ${env.GROQ_API_KEY}`,
        },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        timeout: 30 * 60 * 1000,
      },
    );

    const segments = normalizeSegments(res.data);
    const fullText = (res.data.text ?? segments.map((segment) => segment.text).join(" ")).trim();
    const duration = toNumber(
      res.data.duration,
      Math.max(0, ...segments.map((segment) => segment.end)),
    );

    return {
      language: (res.data.language ?? "unknown").toLowerCase(),
      duration,
      segments,
      fullText,
      diarized: false,
      provider: "groq",
    };
  } catch (error: any) {
    const status = error?.response?.status;
    const data = error?.response?.data;
    const details = typeof data === "string" ? data : JSON.stringify(data);
    throw new Error(
      `Groq transcription failed${status ? ` (${status})` : ""}${details ? `: ${details}` : error?.message ? `: ${error.message}` : ""}`,
    );
  }
}
