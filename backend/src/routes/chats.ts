import { analysisProgress, clearProgress, readProgress } from "../services/job-progress.js";
import { downloads, youtubeId } from "../services/youtube.js";
import { asyncRoute } from "./async-route.js";
import { Router } from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";
import { prisma } from "../db.js";
import { env } from "../env.js";
import { z } from "zod";
import { processAudio, processText, type ProcessingReport } from "../services/orchestrator.js";
import { inferSpeakerNames, checkTranscript, renderTranscript, speakerStats } from "../services/speakers.js";
import { transcriptionProviders, type WhisperSegment } from "../services/ml.js";
import { coordinateAnalysis } from "../services/agents/manager.js";
import { proofread } from "../services/agents/proofreader.js";
import { addExamples, sampleSummary } from "../services/samples.js";
import { recordTools } from "./record-tools.js";
import { analysisData, attachTranscript, audioMetadata } from "../services/records.js";
import { enqueueProcessing, jobView, wakeProcessingQueue } from "../services/processing-queue.js";

export const chatsRouter = Router();
chatsRouter.use(recordTools);
chatsRouter.post("/examples", asyncRoute(async (req, res) => {
  res.json({ ids: await addExamples(req.userId) });
}));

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


const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const ownerDirectory = createHash("sha256").update(req.userId).digest("hex");
      const dir = path.resolve(env.UPLOAD_DIR, ownerDirectory);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${randomUUID()}${/^\.[a-z0-9]{1,8}$/.test(ext) ? ext : ".bin"}`);
    },
  }),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024 },
});

function displayAudio<T extends { originalName: string; storagePath: string }>(audio: T) {
  return { ...audioMetadata(audio), originalName: decodeOriginalName(audio.originalName) };
}

// list
chatsRouter.get("/", asyncRoute(async (req, res) => {
  const chats = await prisma.chat.findMany({
    where: { userId: req.userId },
    orderBy: { updatedAt: "desc" },
    include: { audio: true, processingJob: { select: jobView } },
  });
  res.json(chats.map((chat) => ({
    ...chat,
    title: decodeOriginalName(chat.title),
    audio: chat.audio ? displayAudio(chat.audio) : null,
  })));
}));

// create
chatsRouter.post("/youtube", asyncRoute(async (req,res)=>{
  const parsed=z.object({url:z.string().trim().max(2048),provider:z.enum(transcriptionProviders)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите ссылку на один ролик YouTube."});
  const id=youtubeId(parsed.data.url);
  if(!id)return res.status(400).json({error:"Нужна ссылка на видео YouTube. Ссылки на каналы и плейлисты не подходят."});
  const user=await prisma.user.findUniqueOrThrow({where:{id:req.userId}});
  if(user.audioMode!==parsed.data.provider)return res.status(409).json({error:"Режим обработки изменился. Обновите страницу."});
  const owner=createHash("sha256").update(req.userId).digest("hex");
  const storagePath=path.resolve(env.UPLOAD_DIR,owner,randomUUID()+".m4a");
  const chat=await prisma.chat.create({data:{
    userId:req.userId,title:"YouTube · "+id,
    processingJob:{create:{kind:"youtube",text:id,storagePath,originalName:"YouTube-"+id+".m4a",provider:user.audioMode}}
  }});
  wakeProcessingQueue();
  res.status(202).json({id:chat.id});
}));

chatsRouter.post("/", asyncRoute(async (req, res) => {
  const chat = await prisma.chat.create({
    data: { userId: req.userId, title: "Новый чат" },
  });
  res.json(chat);
}));

// get
chatsRouter.get("/:id", asyncRoute(async (req, res) => {
  const chat = await prisma.$transaction((tx) => tx.chat.findFirst({
    where: { id: req.params.id, userId: req.userId },
    include: {
      audio: { include: { transcript: true, analysis: true } },
      processingJob: { select: jobView },
      messages: { orderBy: { createdAt: "asc" } },
      bookmarks: { orderBy: { segmentIndex: "asc" } },
    },
  }));
  if (!chat) return res.status(404).json({ error: "not found" });

  const dto: any = {
    ...chat,
    title: decodeOriginalName(chat.title),
  };
  if (chat.processingJob && chat.processingJob.status !== "done") {
    dto.processingJob.analysis = analysisProgress.get(chat.id);
    dto.processingJob.download = downloads.get(chat.id);
    if (chat.processingJob.provider==="local") dto.processingJob.progress = await readProgress(chat.id);
  }
  if (dto.audio) {
    dto.audio = displayAudio(dto.audio);
  }
  if (chat.audio?.transcript) {
    dto.audio.transcript = {
      ...chat.audio.transcript,
      processingReport: chat.audio.transcript.processingReport ? JSON.parse(chat.audio.transcript.processingReport) : null,
      segments: JSON.parse(chat.audio.transcript.segments || "[]"),
    };
  }
  if (chat.audio?.analysis) {
    dto.audio.analysis = {
      ...chat.audio.analysis,
      summary:dto.audio.transcript?.processingReport?.analysisStale?chat.audio.analysis.summary:sampleSummary(chat.audio.storagePath,chat.audio.analysis.summary),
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
}));

async function removeManagedFiles(paths: Array<string | null | undefined>) {
  const root = await fs.promises.realpath(path.resolve(env.UPLOAD_DIR)).catch(() => undefined);
  if (!root) return;
  await Promise.all([...new Set(paths.filter((file): file is string => Boolean(file)))].map(async (file) => {
    try {
      const resolved = await fs.promises.realpath(file);
      const relative = path.relative(root, resolved);
      if (relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)) {
        await fs.promises.unlink(file);
        await fs.promises.unlink(file+".audio.m4a").catch(()=>undefined);
        await fs.promises.unlink(file+".audio.m4a.tmp.m4a").catch(()=>undefined);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") console.warn("Could not remove a stored audio file", code);
    }
  }));
}

chatsRouter.delete("/", asyncRoute(async (req, res) => {
  const userId = req.userId;
  const result = await prisma.$transaction(async (tx) => {
    const jobs = await tx.processingJob.findMany({ where: { chat: { userId } }, select: { status: true, storagePath: true, chatId:true } });
    if (jobs.some((job) => job.status === "running")) return null;
    await tx.dialog.deleteMany({ where: { userId } });
    const audios = await tx.audio.findMany({ where: { userId }, select: { storagePath: true } });
    await tx.chat.deleteMany({ where: { userId } });
    await tx.audio.deleteMany({ where: { userId } });
    return {paths:[...jobs, ...audios].map((record) => record.storagePath),ids:jobs.map(job=>job.chatId)};
  });
  if (!result) return res.status(409).json({ error: "Дождитесь завершения обработки перед удалением." });
  await removeManagedFiles(result.paths);
  await Promise.all(result.ids.map(clearProgress));
  res.json({ ok: true });
}));

chatsRouter.delete("/:id", asyncRoute(async (req, res) => {
  const result = await prisma.$transaction(async (tx) => {
    const chat = await tx.chat.findFirst({
      where: { id: req.params.id, userId: req.userId },
      include: { processingJob: true, audio: { select: { storagePath: true, userId: true } } },
    });
    if (!chat) return { status: 404, error: "Запись не найдена." };
    if (chat.processingJob?.status === "running") return { status: 409, error: "Дождитесь завершения обработки перед удалением." };
    await tx.chat.delete({ where: { id: chat.id } });
    const ownedAudio = chat.audio?.userId === req.userId;
    if (ownedAudio && chat.audioId) await tx.audio.delete({ where: { id: chat.audioId } });
    return { status: 200, paths: [chat.processingJob?.storagePath, ownedAudio ? chat.audio?.storagePath : null] };
  });
  if (result.paths) { await removeManagedFiles(result.paths); await clearProgress(req.params.id); }
  res.status(result.status).json(result.error ? { error: result.error } : { ok: true });
}));

// upload audio
chatsRouter.post("/:id/audio", upload.single("file"), asyncRoute(async (req, res) => {
  const chat = await prisma.chat.findFirst({ where: { id: req.params.id, userId: req.userId }, include: { user:{select:{audioMode:true}}, processingJob: { select: { status: true } } } });
  if (!chat) {
    if (req.file) await fs.promises.unlink(req.file.path).catch(() => undefined);
    return res.status(404).json({ error: "not found" });
  }
  if (!req.file) return res.status(400).json({ error: "no file" });

  if (chat.audioId || chat.processingJob) {
    await fs.promises.unlink(req.file.path).catch(() => undefined);
    return res.status(409).json({ error: "Для этого чата уже добавлена запись." });
  }

  const file = req.file;
  const originalName = decodeOriginalName(file.originalname);
  const title=z.string().trim().min(1).max(120).optional().safeParse(req.body?.title);
  if(!title.success){
    await fs.promises.unlink(file.path).catch(()=>undefined);
    return res.status(400).json({error:"Укажите название до 120 символов."});
  }
  const mode = z.enum(transcriptionProviders).safeParse(chat.user.audioMode);
  if(req.body?.transcriptionProvider && req.body.transcriptionProvider!==chat.user.audioMode){
    await fs.promises.unlink(file.path).catch(()=>undefined);
    return res.status(409).json({error:"Режим обработки изменился. Обновите страницу перед загрузкой."});
  }
  if (!mode.success) {
    await fs.promises.unlink(file.path).catch(() => undefined);
    return res.status(400).json({ error: "Выберите доступный режим распознавания." });
  }
  try {
    if (req.query.background === "1") {
      const queued = await enqueueProcessing(chat.id, req.userId, {
        kind: "audio", originalName, storagePath: file.path, provider: mode.data,
      },title.data);
      if (!queued) {
        await fs.promises.unlink(file.path).catch(() => undefined);
        return res.status(409).json({ error: "Для этого чата уже добавлена запись." });
      }
      return res.status(202).json({ status: "queued" });
    }
    const output = await processAudio(file.path, originalName, { provider: mode.data });
    const audio = await attachTranscript(chat.id, req.userId, originalName, file.path, output);
    res.json({ audio });
  } catch (e: any) {
    console.error("Upload pipeline failed:", e?.message);
    try { fs.unlinkSync(file.path); } catch { /* ignore */ }
    res.status(500).json({ error: e?.message ?? "pipeline failed" });
  }
}));

const textImportSchema = z.object({
  title: z.string().trim().min(1).max(120),
  text: z.string().trim().min(1).max(120_000).refine((value) => !value.includes("\0")),
});

chatsRouter.post("/:id/transcript", async (req, res, next) => {
  const payload = textImportSchema.safeParse(req.body);
  if (!payload.success) return res.status(400).json({ error: "Укажите название и текст длиной до 120 000 символов." });
  try {
    const chat = await prisma.chat.findFirst({ where: { id: req.params.id, userId: req.userId }, include: { processingJob: { select: { status: true } } } });
    if (!chat) return res.status(404).json({ error: "Чат не найден." });
    if (chat.audioId || chat.processingJob) return res.status(409).json({ error: "Для этого чата уже добавлена запись." });
    if (req.query.background === "1") {
      const queued = await enqueueProcessing(chat.id, req.userId, {
        kind: "text", originalName: payload.data.title, text: payload.data.text,
      });
      return queued ? res.status(202).json({ status: "queued" })
        : res.status(409).json({ error: "Для этого чата уже добавлена запись." });
    }
    const output = await processText(payload.data.text);
    const audio = await attachTranscript(chat.id, req.userId, payload.data.title, "", output);
    res.status(201).json({ audio });
  } catch (error) {
    next(error);
  }
});

chatsRouter.post("/:id/recognize", asyncRoute(async (req,res)=>{
  const language=z.enum(["ru","en"]).optional().safeParse(req.body?.language);
  if(!language.success)return res.status(400).json({error:"Неизвестный язык записи."});
  const source = await prisma.chat.findFirst({
    where: {id:req.params.id,userId:req.userId},
    select: {
      id:true, title:true, user:{select:{audioMode:true}},
      audio:{select:{userId:true, storagePath:true, originalName:true, transcript:{select:{processingReport:true}}}},
    },
  });
  const audio=source?.audio;
  if (!source || !audio || audio.userId!==req.userId)
    return res.status(404).json({error:"Запись не найдена."});
  if (!audio.storagePath)
    return res.status(400).json({error:"В этой записи есть только текст."});
  const provider=source.user.audioMode;
  if (!["local","soniox"].includes(provider) || req.body?.provider!==provider)
    return res.status(409).json({error:"Режим обработки изменился. Откройте меню заново."});
  if (provider==="soniox" && !env.SONIOX_API_KEY.trim())
    return res.status(400).json({error:"Подключите Soniox в настройках или выберите локальное распознавание."});

  const file=path.resolve(audio.storagePath);
  const owner=createHash("sha256").update(req.userId).digest("hex");
  const dir=path.resolve(env.UPLOAD_DIR,owner);
  const extension=path.extname(file);
  const storagePath=path.join(dir,randomUUID()+(/^\.[a-z0-9]{1,8}$/i.test(extension)?extension:".bin"));
  const kind="repeat-"+source.id+"-"+provider+"-"+(language.data??"auto");
  const report:ProcessingReport|undefined=audio.transcript?.processingReport
    ? JSON.parse(audio.transcript.processingReport) : undefined;
  const youtubeId=report?.youtubeId && /^[a-zA-Z0-9_-]{11}$/.test(report.youtubeId) ? report.youtubeId : null;
  try {
    const stat=await fs.promises.lstat(file);
    if(!stat.isFile() || !stat.size) return res.status(409).json({error:"Исходный файл недоступен."});
    await fs.promises.mkdir(dir,{recursive:true});
    // Immutable media can be shared. Removing one version only unlinks its own name.
    try { await fs.promises.link(file,storagePath); }
    catch (error) {
      if(!["EXDEV","EPERM","ENOTSUP","EMLINK","EACCES"].includes((error as NodeJS.ErrnoException).code??"")) throw error;
      await fs.promises.copyFile(file,storagePath,fs.constants.COPYFILE_EXCL);
    }
  } catch (error) {
    return res.status(409).json({error:(error as NodeJS.ErrnoException).code==="ENOENT"
      ?"Исходный файл не найден на диске.":"Не удалось подготовить аудио. Проверьте доступ к файлу и свободное место."});
  }

  let linked=false;
  try {
    const result=await prisma.$transaction(async tx=>{
      const active=await tx.processingJob.findFirst({
        where:{kind,status:{in:["queued","running"]},chat:{userId:req.userId}},select:{chatId:true},
      });
      if(active)return {id:active.chatId,created:false};
      const suffix=" · Повторное распознавание";
      const title=source.title.replace(/ · Повторное распознавание$/u,"").slice(0,120-suffix.length)+suffix;
      const chat=await tx.chat.create({data:{
        userId:req.userId,title,
        processingJob:{create:{kind,provider,language:language.data,originalName:audio.originalName,storagePath,text:youtubeId}},
      }});
      return {id:chat.id,created:true};
    });
    linked=result.created;
    wakeProcessingQueue();
    res.status(202).json({id:result.id});
  } finally {
    if(!linked)await fs.promises.unlink(storagePath).catch(()=>undefined);
  }
}));

chatsRouter.post("/:id/processing/retry", async (req, res, next) => {
  try {
    const job = await prisma.processingJob.updateMany({
      where: { chatId: req.params.id, chat: { userId: req.userId, audioId: null }, status: "failed" },
      data: { status: "queued", stage: "queued", error: null },
    });
    if (!job.count) return res.status(404).json({ error: "Задание для повтора не найдено." });
    wakeProcessingQueue();
    return res.status(202).json({ status: "queued" });
  } catch (error) {
    next(error);
  }
});

chatsRouter.post("/:id/segments/:index/proofread", asyncRoute(async (req, res) => {
  const index = Number(req.params.index);
  if (!/^\d+$/.test(req.params.index) || !Number.isSafeInteger(index)) {
    return res.status(400).json({ error: "Некорректный номер реплики." });
  }
  const chat = await prisma.chat.findFirst({
    where: { id: req.params.id, userId: req.userId },
    select: { audio: { select: { transcript: { select: { segments: true } } } } },
  });
  const segments: WhisperSegment[] = JSON.parse(chat?.audio?.transcript?.segments ?? "[]");
  if (!segments[index]) return res.status(404).json({ error: "Реплика не найдена." });
  if (segments[index].text !== req.body?.previousText) return res.status(409).json({ error: "Обновите запись, текст изменился." });
  res.json(await proofread(segments, index));
}));

chatsRouter.post("/:id/analyze", asyncRoute(async (req, res) => {
  const chat = await prisma.chat.findFirst({
    where: { id: req.params.id, userId: req.userId },
    include: { audio: { include: { transcript: true, analysis: true } } },
  });
  if (!chat?.audio?.transcript) return res.status(404).json({ error: "Транскрипт не найден" });

  try {
    const segments = JSON.parse(chat.audio.transcript.segments || "[]");
    const timed = Boolean(chat.audio.storagePath);
    const { analysis, audit } = await coordinateAnalysis(segments, chat.audio.language ?? undefined, timed);
    if (audit.status === "unavailable") return res.status(503).json({ error: audit.error ?? "Проверенный анализ недоступен. Попробуйте ещё раз." });
    const labels = chat.audio.speakerLabels ? JSON.parse(chat.audio.speakerLabels) : {};
    const fullText = renderTranscript(segments, labels, timed);

    await prisma.$transaction(async (tx) => {
      const current = await tx.transcript.findUnique({ where: { audioId: chat.audio!.id } });
      if (!current || current.segments !== chat.audio!.transcript!.segments) throw new Error("Во время анализа разметка изменилась. Запустите анализ ещё раз.");
      const report: ProcessingReport = current.processingReport ? JSON.parse(current.processingReport)
        : { version: 1, provider: timed ? "unknown" : "text", steps: [], warnings: [], issues: [] };
      report.analysisStale = false;
      report.warnings = report.warnings.filter((warning) => warning !== report.audit?.error
        && !/этапы анализа недоступны|^Анализ недоступен/.test(warning));
      if (audit.failures) report.warnings.push(audit.error ?? "Некоторые части анализа недоступны. Можно запустить его повторно.");
      report.audit = audit;
      report.steps = [...report.steps.filter((step) => step.agent !== "analysis"), {
        agent: "analysis", status: audit.failures ? "warning" : "completed",
        detail: `Подтверждено выводов: ${audit.accepted}. Исключено: ${audit.omitted}.`, durationMs: 0,
      }];
      const data = analysisData(analysis);
      await tx.analysis.upsert({ where: { audioId: chat.audio!.id }, update: data, create: { audioId: chat.audio!.id, ...data } });
      // Re-read aliases in case the user renamed a participant while analysis ran.
      const audio = await tx.audio.findUniqueOrThrow({ where: { id: chat.audio!.id } });
      const saved = audio.speakerLabels ? JSON.parse(audio.speakerLabels) : {};
      const currentTitle=await tx.chat.findUniqueOrThrow({where:{id:chat.id},select:{title:true}});
      const currentLabels=timed?{...inferSpeakerNames(segments,currentTitle.title),...saved}:saved;
      if(Object.keys(currentLabels).length>Object.keys(saved).length){
        await tx.audio.update({where:{id:audio.id},data:{speakerLabels:JSON.stringify(currentLabels)}});
      }
      await tx.transcript.update({ where: { audioId: audio.id }, data: { fullText: renderTranscript(segments, currentLabels, timed), processingReport: JSON.stringify(report) } });
      await tx.chat.update({ where: { id: chat.id }, data: { updatedAt: new Date() } });
    });

    res.json({ analysis, transcript: { fullText } });
  } catch (e: any) {
    console.error("Analysis refresh failed:", e?.message);
    res.status(503).json({ error: e?.message ?? "analysis failed" });
  }
}));

chatsRouter.patch("/:id/monologue", asyncRoute(async (req,res)=>{
  const parsed=z.object({enabled:z.boolean()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите режим разметки."});
  const result=await prisma.$transaction(async tx=>{
    const chat=await tx.chat.findFirst({where:{id:req.params.id,userId:req.userId},
      include:{audio:{include:{transcript:true}}}});
    const audio=chat?.audio;
    if(!audio?.storagePath||!audio.transcript||audio.userId!==req.userId)
      return {status:404,error:"Аудиозапись не найдена."};
    const segments:WhisperSegment[]=JSON.parse(audio.transcript.segments);
    const report:ProcessingReport=JSON.parse(audio.transcript.processingReport||"null")??
      {version:1,provider:"unknown",steps:[],issues:[],warnings:[]};
    const saved=report.monologue;
    if(Boolean(saved)===parsed.data.enabled)return {status:200};
    const step=report.steps.find(s=>s.agent==="speakers");
    let labels:Record<string,string>=JSON.parse(audio.speakerLabels||"{}");
    if(saved){
      if(saved.speakers.length!==segments.length)return {status:409,error:"Структура текста изменилась."};
      segments.forEach((s,i)=>{
        s.speaker=saved.speakers[i];
        for(const word of s.words??[])word.speaker=s.speaker;
      });
      for(const [i,j,voice] of saved.wordOverrides){
        const word=segments[i]?.words?.[j];
        if(word)word.speaker=voice;
      }
      labels=saved.labels??{};
      report.speakerIds=saved.ids;
      if(step&&saved.detail)step.detail=saved.detail;
      delete report.monologue;
    }else{
      const wordOverrides:[number,number,string|null][]=[];
      report.monologue={speakers:segments.map(s=>s.speaker??null),wordOverrides,labels:audio.speakerLabels?labels:null,
        ids:report.speakerIds,diarized:audio.diarized,detail:step?.detail};
      const primary=speakerStats(segments).sort((a,b)=>b.talkTimeSec-a.talkTimeSec)[0]?.id;
      labels=primary&&labels[primary]?{SPEAKER_00:labels[primary]}:{};
      segments.forEach((s,i)=>{
        s.words?.forEach((word,j)=>{
          if(word.speaker!==s.speaker)wordOverrides.push([i,j,word.speaker??null]);
          word.speaker="SPEAKER_00";
        });
        s.speaker="SPEAKER_00";
      });
      report.speakerIds=["SPEAKER_00"];
      if(step)step.detail="Все реплики объединены вручную. Исходная разметка сохранена.";
    }
    report.issues=checkTranscript(segments);
    await tx.audio.update({where:{id:audio.id},data:{diarized:saved?.diarized??true,speakerLabels:saved?.labels===null?null:JSON.stringify(labels)}});
    await tx.transcript.update({where:{audioId:audio.id},data:{segments:JSON.stringify(segments),
      fullText:renderTranscript(segments,labels),processingReport:JSON.stringify(report)}});
    await tx.analysis.updateMany({where:{audioId:audio.id},data:{speakers:JSON.stringify(speakerStats(segments))}});
    return {status:200};
  });
  res.status(result.status).json(result.error?{error:result.error}:{ok:true});
}));

// Speaker names are display aliases. Stable acoustic IDs remain in segments and analysis.
chatsRouter.patch("/:id/speakers", async (req, res, next) => {
  const parsed = z.object({ labels: z.record(z.string().trim().max(80)).refine((labels) => Object.keys(labels).length <= 100) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Передайте labels: идентификаторы голосов и имена до 80 символов." });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const chat = await tx.chat.findFirst({ where: { id: req.params.id, userId: req.userId }, include: { audio: { include: { transcript: true } } } });
      if (!chat?.audio?.transcript) return { status: 404, error: "Транскрипт не найден" };
      const segments: WhisperSegment[] = JSON.parse(chat.audio.transcript.segments);
      const report: ProcessingReport | null = JSON.parse(chat.audio.transcript.processingReport || "null");
      const known = new Set([...(report?.speakerIds ?? []), ...segments.map((segment) => segment.speaker).filter(Boolean)]);
      if (Object.keys(parsed.data.labels).some((id) => !known.has(id))) return { status: 400, error: "Неизвестный голос." };
      await tx.audio.update({ where: { id: chat.audio.id }, data: { speakerLabels: JSON.stringify(parsed.data.labels) } });
      await tx.transcript.update({ where: { audioId: chat.audio.id }, data: { fullText: renderTranscript(segments, parsed.data.labels) } });
      return { status: 200, error: null };
    });
    res.status(result.status).json(result.error ? { error: result.error } : { ok: true });
  } catch (error) { next(error); }
});

// Correct one turn without sending audio to a provider again.
chatsRouter.patch("/:id/segments/:index/speaker", async (req, res, next) => {
  const parsed = z.object({ speaker: z.string().regex(/^SPEAKER_\d{2,}$/).nullable() }).safeParse(req.body);
  const index = Number(req.params.index);
  if (!parsed.success || !/^\d+$/.test(req.params.index) || !Number.isSafeInteger(index)) return res.status(400).json({ error: "Некорректный номер реплики или голос." });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const chat = await tx.chat.findFirst({
        where: { id: req.params.id, userId: req.userId },
        include: { audio: { include: { transcript: true, analysis: true } } },
      });
      if (!chat?.audio?.transcript) return { status: 404, error: "Транскрипт не найден" };
      const segments: WhisperSegment[] = JSON.parse(chat.audio.transcript.segments);
      if (!segments[index]) return { status: 404, error: "Реплика не найдена" };
      const known = new Set(segments.map((segment) => segment.speaker).filter(Boolean));
      const labels = chat.audio.speakerLabels ? JSON.parse(chat.audio.speakerLabels) : {};
      const report = chat.audio.transcript.processingReport ? JSON.parse(chat.audio.transcript.processingReport) : { version: 1, provider: "unknown", steps: [], warnings: [] };
      // Retire IDs instead of reusing an old participant's name for a new voice.
      const registered = new Set<string>([...(report.speakerIds ?? []), ...known, ...Object.keys(labels)]);
      const nextId = `SPEAKER_${String(Math.max(-1, ...[...registered].filter((id) => /^SPEAKER_\d+$/.test(id)).map((id) => Number(id.slice(8)))) + 1).padStart(2, "0")}`;
      if (parsed.data.speaker === segments[index].speaker) return { status: 200, error: null };
      if (parsed.data.speaker && !registered.has(parsed.data.speaker) && parsed.data.speaker !== nextId) return { status: 400, error: "Неизвестный голос. Можно выбрать существующий или следующий новый голос." };
      const previous = segments[index];
      segments[index] = { ...previous, speaker: parsed.data.speaker, words: (previous.words ?? []).map((word) => ({ ...word, speaker: parsed.data.speaker })) };
      if (parsed.data.speaker) registered.add(parsed.data.speaker);
      report.speakerIds = [...registered];
      report.issues = checkTranscript(segments);
      report.analysisStale = true;
      const qualityStep = report.steps.find((step: any) => step.agent === "quality");
      if (qualityStep) { qualityStep.status = report.issues.length ? "warning" : "completed"; qualityStep.detail = `После ручной коррекции фрагментов для проверки: ${new Set(report.issues.map((issue: any) => issue.segmentIndex)).size}.`; }
      report.corrections = [...(report.corrections ?? []), { segmentIndex: index, from: previous.speaker ?? null, to: parsed.data.speaker, at: new Date().toISOString() }];
      await tx.transcript.update({ where: { audioId: chat.audio.id }, data: { segments: JSON.stringify(segments), fullText: renderTranscript(segments, labels), processingReport: JSON.stringify(report) } });
      if (chat.audio.analysis) await tx.analysis.update({ where: { audioId: chat.audio.id }, data: { speakers: JSON.stringify(speakerStats(segments)) } });
      await tx.chat.update({ where: { id: chat.id }, data: { updatedAt: new Date() } });
      return { status: 200, error: null };
    });
    res.status(result.status).json(result.error ? { error: result.error } : { ok: true });
  } catch (error) { next(error); }
});

const transcriptEditSchema = z.object({
  text: z.string().trim().min(1).max(12_000).refine((value) => !value.includes("\0")),
  previousText: z.string().max(12_000),
});

chatsRouter.patch("/:id/segments/:index/text", async (req, res, next) => {
  const parsed = transcriptEditSchema.safeParse(req.body);
  const index = Number(req.params.index);
  if (!parsed.success || !/^\d+$/.test(req.params.index) || !Number.isSafeInteger(index)) {
    return res.status(400).json({ error: "Укажите текст реплики длиной от 1 до 12 000 символов." });
  }
  try {
    const result = await prisma.$transaction(async (tx) => {
      const chat = await tx.chat.findFirst({
        where: { id: req.params.id, userId: req.userId },
        include: { audio: { include: { transcript: true } } },
      });
      const audio = chat?.audio;
      if (!chat || !audio?.transcript) return { status: 404, error: "Транскрипт не найден." };
      const segments: WhisperSegment[] = JSON.parse(audio.transcript.segments);
      const previous = segments[index];
      if (!previous) return { status: 404, error: "Реплика не найдена." };
      if (previous.text !== parsed.data.previousText) return { status: 409, error: "Реплика уже изменилась. Обновите страницу перед редактированием." };
      if (previous.text === parsed.data.text) return { status: 200, error: null };

      segments[index] = { ...previous, text: parsed.data.text, words: [], confidence: undefined };
      const report: ProcessingReport = audio.transcript.processingReport ? JSON.parse(audio.transcript.processingReport)
        : { version: 1, provider: audio.storagePath ? "unknown" : "text", steps: [], warnings: [], issues: [] };
      report.analysisStale = true;
      report.issues = audio.storagePath ? checkTranscript(segments) : [];
      const labels = audio.speakerLabels ? JSON.parse(audio.speakerLabels) : {};
      await tx.transcript.update({ where: { audioId: audio.id }, data: {
        segments: JSON.stringify(segments),
        fullText: renderTranscript(segments, labels, Boolean(audio.storagePath)),
        processingReport: JSON.stringify(report),
      } });
      await tx.chat.update({ where: { id: chat.id }, data: { updatedAt: new Date() } });
      return { status: 200, error: null };
    });
    res.status(result.status).json(result.error ? { error: result.error } : { ok: true });
  } catch (error) {
    next(error);
  }
});
