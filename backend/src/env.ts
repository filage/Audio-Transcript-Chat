import "dotenv/config";

function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing env ${name}`);
  return v;
}

export const env = {
  PORT: Number(process.env.PORT ?? 3001),
  HOST: process.env.BACKEND_HOST ?? "127.0.0.1",
  FRONTEND_ORIGINS: (process.env.FRONTEND_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173")
    .split(",").map((origin) => origin.trim()).filter(Boolean),
  DATABASE_URL: req("DATABASE_URL", "file:./dev.db"),
  UPLOAD_DIR: process.env.UPLOAD_DIR ?? "./uploads",
  MAX_UPLOAD_MB: Number(process.env.MAX_UPLOAD_MB ?? 1024),
  TRANSCRIPTION_PROVIDER: process.env.TRANSCRIPTION_PROVIDER ?? "soniox",
  LOCAL_ML_URL: process.env.LOCAL_ML_URL ?? "http://127.0.0.1:8000",
  LOCAL_ML_TIMEOUT_MS: Number(process.env.LOCAL_ML_TIMEOUT_MS ?? 0),
  SONIOX_API_KEY: process.env.SONIOX_API_KEY ?? "",
  SONIOX_BASE_URL: process.env.SONIOX_BASE_URL ?? "https://api.soniox.com/v1",
  SONIOX_MODEL: process.env.SONIOX_MODEL ?? "stt-async-v5",
  SONIOX_TIMEOUT_MS: Number(process.env.SONIOX_TIMEOUT_MS ?? 21600000),
  GROQ_API_KEY: process.env.GROQ_API_KEY ?? "",
  GROQ_BASE_URL: process.env.GROQ_BASE_URL ?? "https://api.groq.com/openai/v1",
  GROQ_TRANSCRIPTION_MODEL: process.env.GROQ_TRANSCRIPTION_MODEL ?? "whisper-large-v3",
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY ?? "",
  OPENROUTER_MODEL: process.env.OPENROUTER_MODEL ?? "deepseek/deepseek-v4-flash",
  OPENROUTER_BASE_URL:
    process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1",
};
