import { asyncRoute } from "./async-route.js";
import { Router } from "express";
import archiver from "archiver";
import { prisma } from "../db.js";
import { audioMetadata } from "../services/records.js";
import { checkLocal, checkConnections, connectionSettings } from "../services/connections.js";

export const miscRouter = Router();

miscRouter.post("/workspace/verify", asyncRoute(async(req,res)=>{
  const id=req.body?.id;
  if(typeof id!=="string"||!/^[-_a-zA-Z0-9]{8,128}$/.test(id))return res.status(400).json({error:"Проверьте идентификатор."});
  const exists=await prisma.user.findUnique({where:{id},select:{id:true}});
  if(!exists)return res.status(404).json({error:"Рабочая область не найдена в этой базе."});
  res.json({ok:true});
}));

miscRouter.get("/connections", async (req, res, next) => {
  try {
    const settings = connectionSettings();
    const {audioMode}=await prisma.user.findUniqueOrThrow({where:{id:req.userId}});
    res.set("Cache-Control","no-store").json({...settings,transcriptionProvider:audioMode,local:await checkLocal(settings.local)});
  } catch(error){ next(error); }
});

miscRouter.patch("/me/audio-mode",asyncRoute(async(req,res)=>{
  const mode=req.body?.mode;
  if(mode!=="local"&&mode!=="soniox")return res.status(400).json({error:"Неизвестный режим обработки."});
  if(mode==="soniox"&&connectionSettings().soniox.state==="missing")
    return res.status(409).json({error:"Добавьте ключ Soniox в настройках сервера."});
  const result=await prisma.user.update({where:{id:req.userId},data:{audioMode:mode},select:{audioMode:true}});
  res.json(result);
}));

miscRouter.post("/connections/check", async (req, res, next) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const {audioMode}=await prisma.user.findUniqueOrThrow({where:{id:req.userId}});
    res.json({...await checkConnections(),transcriptionProvider:audioMode});
  } catch (error) {
    next(error);
  }
});
miscRouter.get("/me", asyncRoute(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  res.json(user);
}));

miscRouter.patch("/me", asyncRoute(async (req, res) => {
  if (typeof req.body?.displayName !== "string" || req.body.displayName.length > 60) {
    return res.status(400).json({ error: "Имя должно содержать не более 60 символов." });
  }
  const displayName = req.body.displayName.trim();
  const user = await prisma.user.update({
    where: { id: req.userId },
    data: { displayName: displayName || null },
  });
  res.json(user);
}));

miscRouter.get("/stats", asyncRoute(async (req, res) => {
  const userId = req.userId;
  const [records, chats, messages, generalTurns] = await Promise.all([
    prisma.audio.findMany({
      where: { userId, chat: { is: { userId } } },
      select: {
        storagePath: true, createdAt: true, durationSec: true, speakerLabels:true,
        chat:{select:{id:true,title:true,_count:{select:{bookmarks:true}}}},
        analysis: { select: { summary: true, sentimentOverall: true, keywords: true, speakers:true } },
        transcript: { select: { processingReport: true } },
      },
    }),
    prisma.chat.count({ where: { userId, audioId: { not: null } } }),
    prisma.message.count({ where: { chat: { userId } } }),
    prisma.dialogEntry.count({ where: { dialog: { userId } } }),
  ]);
  const audios = records.filter((record) => Boolean(record.storagePath));
  const totalDuration = audios.reduce((total, audio) => total + (audio.durationSec || 0), 0);
  const sentimentCounts = { positive: 0, neutral: 0, negative: 0 };
  const keywordCounts = new Map<string, number>();
  const activityByDay: Record<string, number> = {};
  const oldest = new Date();
  oldest.setUTCHours(0, 0, 0, 0);
  oldest.setUTCDate(oldest.getUTCDate() - 13);

  for (const record of records) {
    if (record.createdAt >= oldest) {
      const day = record.createdAt.toISOString().slice(0, 10);
      activityByDay[day] = (activityByDay[day] ?? 0) + 1;
    }
    const analysis = record.analysis;
    if (!analysis?.summary || !record.transcript) continue;
    try {
      const report = JSON.parse(record.transcript.processingReport || "{}");
      if (report.analysisStale || report.audit?.status === "unavailable") continue;
      const sentiment = analysis.sentimentOverall;
      if (sentiment === "positive" || sentiment === "neutral" || sentiment === "negative") sentimentCounts[sentiment]++;
      const keywords: unknown = JSON.parse(analysis.keywords);
      if (!Array.isArray(keywords)) continue;
      const unique = new Set(keywords.filter((keyword): keyword is string => typeof keyword === "string")
        .map((keyword) => keyword.trim().toLocaleLowerCase("ru")).filter(Boolean));
      for (const keyword of unique) keywordCounts.set(keyword, (keywordCounts.get(keyword) ?? 0) + 1);
    } catch {
      // Old or incomplete analyses need not prevent statistics from loading.
    }
  }

  const conversations=audios.flatMap(record=>{
    if(!record.chat)return [];
    try{
      const labels=JSON.parse(record.speakerLabels||"{}");
      const speakers=JSON.parse(record.analysis?.speakers||"[]")
        .filter((row:{id:string;talkTimeSec:number})=>typeof row.id==="string"&&Number.isFinite(row.talkTimeSec)&&row.talkTimeSec>0)
        .map((row:{id:string;talkTimeSec:number})=>({id:row.id,seconds:row.talkTimeSec,name:labels[row.id]||null}));
      return [{id:record.chat.id,title:record.chat.title,duration:record.durationSec,bookmarks:record.chat._count.bookmarks,speakers,createdAt:record.createdAt}];
    }catch{return [];}
  }).sort((a,b)=>b.createdAt.getTime()-a.createdAt.getTime());
  res.json({
    conversations,
    chats,
    messages: messages + 2 * generalTurns,
    audios: audios.length,
    transcripts: records.filter((record) => record.transcript).length,
    totalDurationSec: Number(totalDuration.toFixed(1)),
    sentimentCounts,
    topKeywords: Array.from(keywordCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([k, v]) => ({ keyword: k, count: v })),
    activityByDay,
  });
}));

miscRouter.get("/export", asyncRoute(async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    include: {
      chats: { include: { messages: true, bookmarks: true, audio: { include: { transcript: true, analysis: true } } } },
      dialogs: { include: { entries: { orderBy: { id: "asc" } } } },
    },
  });
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="audiochat-export.zip"');
  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("error", (error) => res.destroy(error));
  res.once("close", () => { if (!res.writableFinished) archive.abort(); });
  archive.pipe(res);
  const exported = user && {
    displayName: user.displayName,
    createdAt: user.createdAt,
    dialogs: user.dialogs.map(({title,pinned,createdAt,updatedAt,entries})=>({
      title,pinned,createdAt,updatedAt,entries:entries.map(({question,scope,points,createdAt})=>({
        question,ids:JSON.parse(scope),points:JSON.parse(points),createdAt,
      })),
    })),
    chats: user.chats.map(({ userId: _owner, audio, ...chat }) => {
      if (!audio) return { ...chat, audio: null };
      const { userId: _audioOwner, ...record } = audioMetadata(audio);
      return { ...chat, audio: record };
    }),
  };
  archive.append(JSON.stringify(exported, null, 2), { name: "data.json" });
  await archive.finalize();
}));
