import { Router } from "express";
import archiver from "archiver";
import { prisma } from "../db.js";

export const miscRouter = Router();

miscRouter.get("/me", async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  res.json(user);
});

miscRouter.patch("/me", async (req, res) => {
  const displayName = (req.body?.displayName ?? "").toString().slice(0, 60);
  const user = await prisma.user.update({
    where: { id: req.userId },
    data: { displayName: displayName || null },
  });
  res.json(user);
});

miscRouter.get("/stats", async (req, res) => {
  const audios = await prisma.audio.findMany({
    where: { userId: req.userId },
    include: { analysis: true },
  });
  const chats = await prisma.chat.count({ where: { userId: req.userId } });
  const messages = await prisma.message.count({ where: { chat: { userId: req.userId } } });
  const totalDuration = audios.reduce((s, a) => s + (a.durationSec || 0), 0);
  const sentimentCounts: Record<string, number> = { positive: 0, neutral: 0, negative: 0 };
  const keywordCounts = new Map<string, number>();
  const speakerTime = new Map<string, number>();

  for (const a of audios) {
    if (!a.analysis) continue;
    sentimentCounts[a.analysis.sentimentOverall ?? "neutral"] =
      (sentimentCounts[a.analysis.sentimentOverall ?? "neutral"] ?? 0) + 1;
    try {
      const kws: string[] = JSON.parse(a.analysis.keywords);
      for (const k of kws) keywordCounts.set(k, (keywordCounts.get(k) ?? 0) + 1);
    } catch { /* ignore */ }
    try {
      const sps: any[] = JSON.parse(a.analysis.speakers);
      for (const s of sps) speakerTime.set(s.id, (speakerTime.get(s.id) ?? 0) + (s.talkTimeSec ?? 0));
    } catch { /* ignore */ }
  }

  // активность по дням (последние 14)
  const since = new Date(Date.now() - 14 * 24 * 3600 * 1000);
  const activity = await prisma.chat.findMany({
    where: { userId: req.userId, updatedAt: { gte: since } },
    select: { updatedAt: true },
  });
  const activityByDay: Record<string, number> = {};
  for (const c of activity) {
    const k = c.updatedAt.toISOString().slice(0, 10);
    activityByDay[k] = (activityByDay[k] ?? 0) + 1;
  }

  res.json({
    chats,
    messages,
    audios: audios.length,
    totalDurationSec: Number(totalDuration.toFixed(1)),
    sentimentCounts,
    topKeywords: Array.from(keywordCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([k, v]) => ({ keyword: k, count: v })),
    topSpeakers: Array.from(speakerTime.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([id, t]) => ({ id, talkTimeSec: Number(t.toFixed(1)) })),
    activityByDay,
  });
});

miscRouter.get("/export", async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    include: {
      chats: { include: { messages: true, audio: { include: { transcript: true, analysis: true } } } },
    },
  });
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="export-${req.userId}.zip"`);
  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.pipe(res);
  archive.append(JSON.stringify(user, null, 2), { name: "data.json" });
  await archive.finalize();
});
