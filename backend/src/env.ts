import "dotenv/config";

function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing env ${name}`);
  return v;
}

export const env = {
  PORT: Number(process.env.PORT ?? 3001),
  DATABASE_URL: req("DATABASE_URL", "file:./dev.db"),
  UPLOAD_DIR: process.env.UPLOAD_DIR ?? "./uploads",
  MAX_UPLOAD_MB: Number(process.env.MAX_UPLOAD_MB ?? 100),
  GROQ_API_KEY: req("GROQ_API_KEY"),
  GROQ_BASE_URL: process.env.GROQ_BASE_URL ?? "https://api.groq.com/openai/v1",
  GROQ_TRANSCRIPTION_MODEL: process.env.GROQ_TRANSCRIPTION_MODEL ?? "whisper-large-v3",
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY ?? "",
  OPENROUTER_MODEL: process.env.OPENROUTER_MODEL ?? "deepseek/deepseek-v4-flash",
  OPENROUTER_BASE_URL:
    process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1",
};
