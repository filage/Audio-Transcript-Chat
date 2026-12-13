import { analysisProgress, clearProgress, soundtrack } from "./job-progress.js";
import { fetchSound, YoutubeError } from "./youtube.js";
import { prisma } from "../db.js";
import { processAudio, processText, processTranscribedAudio } from "./orchestrator.js";
import { LocalTranscriptionError } from "./local-ml.js";
import type { TranscriptionProvider } from "./ml.js";
import { attachTranscript } from "./records.js";

export const jobView = { status: true, stage: true, originalName: true, provider: true, error: true } as const;

type Input = { kind: "audio"; originalName: string; storagePath: string; language?: string; provider?: TranscriptionProvider }
  | { kind: "text"; originalName: string; text: string };

export async function enqueueProcessing(chatId: string, userId: string, input: Input, title?: string) {
  const queued = await prisma.$transaction(async (tx) => {
    const chat = await tx.chat.findFirst({ where: { id: chatId, userId }, include: { processingJob: true } });
    if (!chat || chat.audioId || chat.processingJob) return false;
    if (title) await tx.chat.update({where:{id:chatId}, data:{title}});
    await tx.processingJob.create({ data: { chatId, ...input } });
    return true;
  });
  if (queued) wakeProcessingQueue();
  return queued;
}

let draining = false;
let wakeAgain = false;

export function wakeProcessingQueue() {
  if (draining) {
    wakeAgain = true;
    return;
  }
  draining = true;
  void drain().catch((error: unknown) => {
    console.error("Processing queue:", error instanceof Error ? error.name : "unknown");
  }).finally(() => {
    draining = false;
    if (wakeAgain) {
      wakeAgain = false;
      wakeProcessingQueue();
    }
  });
}

async function drain() {
  for (;;) {
    const job = await prisma.processingJob.findFirst({
      where: { status: "queued" },
      orderBy: { createdAt: "asc" },
      include: { chat: { select: { userId: true } } },
    });
    if (!job) return;
    const claimed = await prisma.processingJob.updateMany({
      where: { chatId: job.chatId, status: "queued" },
      data: { status: "running", stage: job.kind === "text" || job.transcription ? "analysis" : job.kind==="youtube" ? "download" : "transcription", error: null },
    });
    if (!claimed.count) continue;
    try {
      if(job.kind==="youtube" && !job.transcription){
        const title=await fetchSound(job.chatId,job.text!,job.storagePath!);
        if(title) await prisma.chat.update({where:{id:job.chatId},data:{title}});
        await prisma.processingJob.update({where:{chatId:job.chatId},data:{stage:"transcription"}});
      }
      const onAnalysis=(completed:number,count:number)=>{analysisProgress.set(job.chatId,{completed,count});};
      const output = await (job.kind === "text"
        ? processText(job.text!)
        : job.transcription
          ? processTranscribedAudio(JSON.parse(job.transcription),0,onAnalysis)
          : processAudio(job.provider==="local"?await soundtrack(job.storagePath!):job.storagePath!, job.originalName, { jobId: job.chatId, onAnalysis, language: job.language ?? undefined, provider: job.provider ?? undefined }, async (transcription) => {
              await prisma.processingJob.updateMany({
                where: { chatId: job.chatId, status: "running" },
                data: { stage: "analysis", transcription: JSON.stringify(transcription) },
              });
              if(job.provider==="local") await clearProgress(job.chatId);
            }));
      if((job.kind==="youtube" || job.kind.startsWith("repeat-")) && job.text) output.report.youtubeId=job.text;
      await attachTranscript(job.chatId, job.chat.userId, job.originalName, job.storagePath ?? "", output, true);
    } catch (error) {
      const message = error instanceof YoutubeError || error instanceof LocalTranscriptionError || (error instanceof Error && /^Soniox|SONIOX_API_KEY|Добавьте SONIOX/.test(error.message))
        ? error.message : "Не удалось обработать запись. Проверьте файл и попробуйте ещё раз.";
      await prisma.processingJob.updateMany({
        where: { chatId: job.chatId, status: "running" },
        data: { status: "failed", stage: "failed", error: message.slice(0, 300) },
      });
    } finally { analysisProgress.delete(job.chatId); }
  }
}

// One worker per local app. A queued task has not called the provider yet.
// A running task may already have incurred costs, so retry it only on request.
export async function startProcessingQueue() {
  await prisma.processingJob.updateMany({
    where: { status: "running" },
    data: { status: "failed", stage: "failed", error: "Обработка прервалась из-за перезапуска сервера. Можно продолжить без повторной загрузки файла." },
  });
  wakeProcessingQueue();
}
