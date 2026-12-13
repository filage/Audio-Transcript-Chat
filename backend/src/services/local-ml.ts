import fs from "node:fs";
import axios from "axios";
import FormData from "form-data";
import { z } from "zod";
import { env } from "../env.js";
import type { TranscriptionOptions, TranscriptionResult } from "./ml.js";

export class LocalTranscriptionError extends Error {}

const timestamps = z.object({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().nonnegative(),
  speaker: z.string().regex(/^SPEAKER_\d+$/).nullable(),
});
const wordSchema = timestamps.extend({ word: z.string(), confidence: z.number().min(0).max(1).optional() });
const responseSchema = z.object({
  language: z.string(),
  duration: z.number().finite().nonnegative(),
  segments: z.array(timestamps.extend({ text: z.string(), words: z.array(wordSchema) })),
  fullText: z.string(),
  diarized: z.boolean(),
});

export function localMlEndpoint(endpoint: "/health" | "/transcribe") {
  const base = new URL(env.LOCAL_ML_URL);
  if (!["http:", "https:"].includes(base.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) {
    throw new LocalTranscriptionError("LOCAL_ML_URL должен указывать на локальный ML-сервис.");
  }
  return new URL(endpoint, base).toString();
}

export async function transcribeLocal(filePath: string, options?: TranscriptionOptions): Promise<TranscriptionResult> {
  const endpoint = localMlEndpoint("/transcribe");
  const stream = fs.createReadStream(filePath);
  const form = new FormData();
  form.append("file", stream);
  if (options?.jobId) form.append("job_id", options.jobId);
  if (options?.language) form.append("language", options.language);
  try {
    const { data } = await axios.post(endpoint, form, {
      headers: form.getHeaders(),
      maxBodyLength: Infinity,
      maxContentLength: 50 * 1024 * 1024,
      maxRedirects: 0,
      proxy: false,
      timeout: env.LOCAL_ML_TIMEOUT_MS,
    });
    const parsed = responseSchema.safeParse(data);
    if (!parsed.success) throw new LocalTranscriptionError("Локальный ML-сервис вернул некорректный результат.");
    return { ...parsed.data, provider: "local" };
  } catch (error) {
    if (error instanceof LocalTranscriptionError) throw error;
    if (axios.isAxiosError(error)) {
      if (error.response?.status === 422) {
        throw new LocalTranscriptionError("Локальный ML-сервис не смог прочитать аудиодорожку.");
      }
      if (error.code === "ECONNABORTED") {
        throw new LocalTranscriptionError("Локальная обработка превысила лимит времени.");
      }
      if (!error.response) {
        throw new LocalTranscriptionError("Локальный ML-сервис недоступен. Запустите его и повторите обработку.");
      }
    }
    throw new LocalTranscriptionError("Локальный ML-сервис завершил обработку с ошибкой. Проверьте его журнал.");
  } finally {
    stream.destroy();
  }
}
