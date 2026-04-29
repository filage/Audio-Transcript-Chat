import { Router } from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { TextDecoder } from "node:util";
import { prisma } from "../db.js";
import { env } from "../env.js";
import { transcribeFile } from "../services/ml.js";
import { analyzeTranscript, buildTranscriptDisplay, type AnalysisResult } from "../services/analysis.js";

export const chatsRouter = Router();

const cp1251Decoder = new TextDecoder("windows-1251", { fatal: false });

function scoreDecodedName(name: string): number {
  let score = 0;
  if (/[А-Яа-яЁё]/.test(name)) score += 10;
  if (/[A-Za-z]/.test(name)) score += 3;
  if (/\d/.test(name)) score += 1;
  if (/\uFFFD/.test(name)) score -= 10;
  if (/[ÐÑ]/.test(name)) score -= 6;
  score -= (name.match(/\?/g) ?? []).length * 3;
  score -= (name.match(/[^\p{L}\p{N}\s._()\-,'!&]/gu) ?? []).length;
  return score;
}

function decodeOriginalName(name: string): string {
  const candidates = new Set<string>([name]);
  try {
    candidates.add(Buffer.from(name, "latin1").toString("utf8"));
  } catch {
    // ignore
  }
  try {
    const bytes = Uint8Array.from(Buffer.from(name, "latin1"));
    candidates.add(cp1251Decoder.decode(bytes));
  } catch {
    // ignore
  }
  return Array.from(candidates)
    .map((value) => ({ value: value.normalize("NFC").replace(/\0/g, ""), score: scoreDecodedName(value) }))
    .sort((a, b) => b.score - a.score)[0]?.value ?? name;
}

function buildAnalysisFallback(error?: unknown): AnalysisResult {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const rateLimited = /OpenRouter 429|rate-limited|retry shortly/i.test(message);
  return {
    summary: rateLimited
      ? "Анализ временно недоступен из-за лимита LLM. Нажмите «Обновить анализ» позже."
      : "",
    tasks: [],
    facts: [],
    sentimentOverall: "neutral",
    sentimentTimeline: [],
    keywords: [],
    speakers: [],
  };
}

function parseLanguageOverride(value: unknown): string | undefined {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!normalized || normalized === "auto") return undefined;
  if (normalized === "ru" || normalized === "en") return normalized;
  return undefined;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const dir = path.resolve(env.UPLOAD_DIR, (req as any).userId);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || ".bin";
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
    },
  }),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024 },
});

// list
chatsRouter.get("/", async (req, res) => {
  const chats = await prisma.chat.findMany({
    where: { userId: req.userId },
    orderBy: { updatedAt: "desc" },
    include: { audio: true },
  });
  res.json(chats.map((chat) => ({
    ...chat,
    title: decodeOriginalName(chat.title),
    audio: chat.audio
      ? {
          ...chat.audio,
          originalName: decodeOriginalName(chat.audio.originalName),
        }
      : chat.audio,
  })));
});

// create
chatsRouter.post("/", async (req, res) => {
  const chat = await prisma.chat.create({
    data: { userId: req.userId, title: "Новый чат" },
  });
  res.json(chat);
});

// get
chatsRouter.get("/:id", async (req, res) => {
  const chat = await prisma.chat.findFirst({
    where: { id: req.params.id, userId: req.userId },
    include: {
      audio: { include: { transcript: true, analysis: true } },
      messages: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!chat) return res.status(404).json({ error: "not found" });

  const dto: any = {
    ...chat,
    title: decodeOriginalName(chat.title),
  };
  if (dto.audio) {
    dto.audio = {
      ...dto.audio,
      originalName: decodeOriginalName(dto.audio.originalName),
    };
  }
  if (chat.audio?.transcript) {
    dto.audio.transcript = {
      ...chat.audio.transcript,
      segments: JSON.parse(chat.audio.transcript.segments || "[]"),
    };
  }
  if (chat.audio?.analysis) {
    dto.audio.analysis = {
      ...chat.audio.analysis,
      tasks: JSON.parse(chat.audio.analysis.tasks || "[]"),
      facts: JSON.parse(chat.audio.analysis.facts || "[]"),
      sentimentTimeline: JSON.parse(chat.audio.analysis.sentimentTimeline || "[]"),
      keywords: JSON.parse(chat.audio.analysis.keywords || "[]"),
      speakers: JSON.parse(chat.audio.analysis.speakers || "[]"),
    };
  }
  if (chat.audio?.speakerLabels) {
    dto.audio.speakerLabels = JSON.parse(chat.audio.speakerLabels);
  }
  dto.messages = chat.messages.map((m) => ({
    ...m,
    reasoningDetails: m.reasoningDetails ? JSON.parse(m.reasoningDetails) : null,
  }));
  res.json(dto);
});

// delete
chatsRouter.delete("/:id", async (req, res) => {
  const chat = await prisma.chat.findFirst({ where: { id: req.params.id, userId: req.userId } });
  if (!chat) return res.status(404).json({ error: "not found" });
  await prisma.chat.delete({ where: { id: chat.id } });
  if (chat.audioId) {
    await prisma.audio.delete({ where: { id: chat.audioId } }).catch(() => null);
  }
  res.json({ ok: true });
});

// upload audio
chatsRouter.post("/:id/audio", upload.single("file"), async (req, res) => {
  const chat = await prisma.chat.findFirst({ where: { id: req.params.id, userId: req.userId } });
  if (!chat) return res.status(404).json({ error: "not found" });
  if (!req.file) return res.status(400).json({ error: "no file" });

  if (chat.audioId) {
    return res.status(400).json({ error: "В этом чате уже есть аудио. Создайте новый чат." });
  }

  const file = req.file;
  const originalName = decodeOriginalName(file.originalname);
  try {
    // 1. транскрипция через Groq Whisper
    const languageOverride = parseLanguageOverride(req.body?.languageMode);
    const tr = await transcribeFile(file.path, originalName, { language: languageOverride });
    const fullText = await buildTranscriptDisplay(tr.segments, tr.language);

    // 2. создаём Audio + Transcript
    const audio = await prisma.audio.create({
      data: {
        userId: req.userId,
        originalName,
        storagePath: file.path,
        durationSec: tr.duration,
        language: tr.language,
        diarized: tr.diarized,
        transcript: {
          create: {
            fullText,
            segments: JSON.stringify(tr.segments),
          },
        },
      },
      include: { transcript: true },
    });

    // 3. анализ через LLM
    let analysisData;
    try {
      analysisData = await analyzeTranscript(tr.segments, tr.language);
    } catch (e: any) {
      console.error("Analysis failed:", e?.message);
      analysisData = buildAnalysisFallback(e);
    }

    const analysis = await prisma.analysis.create({
      data: {
        audioId: audio.id,
        summary: analysisData.summary,
        tasks: JSON.stringify(analysisData.tasks),
        facts: JSON.stringify(analysisData.facts),
        sentimentOverall: analysisData.sentimentOverall,
        sentimentTimeline: JSON.stringify(analysisData.sentimentTimeline),
        keywords: JSON.stringify(analysisData.keywords),
        speakers: JSON.stringify(analysisData.speakers),
      },
    });

    // 4. привязываем к чату
    await prisma.chat.update({
      where: { id: chat.id },
      data: {
        audioId: audio.id,
        title: originalName.replace(/\.[^.]+$/, "").slice(0, 80) || "Новый чат",
      },
    });

    res.json({
      audio: {
        ...audio,
        transcript: { ...audio.transcript, fullText, segments: tr.segments },
        analysis: analysisData,
      },
    });
  } catch (e: any) {
    console.error("Upload pipeline failed:", e?.message);
    try { fs.unlinkSync(file.path); } catch { /* ignore */ }
    res.status(500).json({ error: e?.message ?? "pipeline failed" });
  }
});

chatsRouter.post("/:id/analyze", async (req, res) => {
  const chat = await prisma.chat.findFirst({
    where: { id: req.params.id, userId: req.userId },
    include: { audio: { include: { transcript: true, analysis: true } } },
  });
  if (!chat?.audio?.transcript) return res.status(404).json({ error: "Транскрипт не найден" });

  try {
    const segments = JSON.parse(chat.audio.transcript.segments || "[]");
    const analysisData = await analyzeTranscript(segments, chat.audio.language ?? undefined);
    const fullText = await buildTranscriptDisplay(segments, chat.audio.language ?? undefined);

    await prisma.analysis.upsert({
      where: { audioId: chat.audio.id },
      update: {
        summary: analysisData.summary,
        tasks: JSON.stringify(analysisData.tasks),
        facts: JSON.stringify(analysisData.facts),
        sentimentOverall: analysisData.sentimentOverall,
        sentimentTimeline: JSON.stringify(analysisData.sentimentTimeline),
        keywords: JSON.stringify(analysisData.keywords),
        speakers: JSON.stringify(analysisData.speakers),
      },
      create: {
        audioId: chat.audio.id,
        summary: analysisData.summary,
        tasks: JSON.stringify(analysisData.tasks),
        facts: JSON.stringify(analysisData.facts),
        sentimentOverall: analysisData.sentimentOverall,
        sentimentTimeline: JSON.stringify(analysisData.sentimentTimeline),
        keywords: JSON.stringify(analysisData.keywords),
        speakers: JSON.stringify(analysisData.speakers),
      },
    });

    await prisma.transcript.update({
      where: { audioId: chat.audio.id },
      data: { fullText },
    });

    await prisma.chat.update({
      where: { id: chat.id },
      data: { updatedAt: new Date() },
    });

    res.json({ analysis: analysisData, transcript: { fullText } });
  } catch (e: any) {
    console.error("Analysis refresh failed:", e?.message);
    res.status(503).json({ error: e?.message ?? "analysis failed" });
  }
});

// rename speakers
chatsRouter.patch("/:id/speakers", async (req, res) => {
  const chat = await prisma.chat.findFirst({
    where: { id: req.params.id, userId: req.userId },
    include: { audio: true },
  });
  if (!chat?.audio) return res.status(404).json({ error: "not found" });
  const labels = req.body?.labels ?? {};
  await prisma.audio.update({
    where: { id: chat.audio.id },
    data: { speakerLabels: JSON.stringify(labels) },
  });
  res.json({ ok: true });
});
