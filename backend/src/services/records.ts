import { prisma } from "../db.js";
import { inferSpeakerNames, renderTranscript } from "./speakers.js";
import type { AnalysisResult } from "./analysis.js";
import type { processAudio } from "./orchestrator.js";

export function audioMetadata<T extends { storagePath: string }>(audio: T) {
  const { storagePath, ...fields } = audio;
  return { ...fields, hasAudio: Boolean(storagePath) };
}

export function analysisData(analysis: AnalysisResult) {
  return {
    summary: analysis.summary,
    tasks: JSON.stringify(analysis.tasks),
    facts: JSON.stringify(analysis.facts),
    sentimentOverall: analysis.sentimentOverall,
    sentimentTimeline: JSON.stringify(analysis.sentimentTimeline),
    keywords: JSON.stringify(analysis.keywords),
    speakers: JSON.stringify(analysis.speakers),
  };
}

export async function attachTranscript(
  chatId: string,
  userId: string,
  originalName: string,
  storagePath: string,
  output: Awaited<ReturnType<typeof processAudio>>,
  fromQueue = false,
) {
  const { transcription, analysis, report } = output;
  const {audio,labels,fullText} = await prisma.$transaction(async (tx) => {
    const chat = await tx.chat.findFirst({ where: { id: chatId, userId } });
    if (!chat || chat.audioId) throw new Error("В этом чате уже есть запись или чат удалён.");
    const title = fromQueue && chat.title !== "Новый чат" ? chat.title : !storagePath ? originalName : originalName.replace(/\.[a-z0-9]{1,8}$/i,"").slice(0,80)||"Новый чат";
    const labels=inferSpeakerNames(transcription.segments,title);
    const fullText=Object.keys(labels).length?renderTranscript(transcription.segments,labels):output.fullText;
    if(Object.keys(labels).length)report.steps.push({agent:"names",status:"completed",durationMs:0,detail:"Имена определены по представлению участников, обращениям или подписям в названии. Их можно исправить в разделе «Участники»."});
    const created = await tx.audio.create({
      data: {
        userId, originalName, storagePath,
        speakerLabels: JSON.stringify(labels),
        durationSec: transcription.duration,
        language: transcription.language,
        diarized: transcription.diarized,
        transcript: { create: {
          fullText,
          segments: JSON.stringify(transcription.segments),
          processingReport: JSON.stringify(report),
        } },
        analysis: { create: analysisData(analysis) },
      },
      include: { transcript: true },
    });
    await tx.chat.update({ where: { id: chat.id }, data: { audioId: created.id, title } });
    if (fromQueue) {
      await tx.processingJob.update({ where: { chatId }, data: {
        status: "done", stage: "done", storagePath: null, text: null, transcription: null, error: null,
      } });
    }
    return {audio:created,labels,fullText};
  });
  return {
    ...audioMetadata(audio),
    speakerLabels: labels,
    transcript: { ...audio.transcript, fullText, segments: transcription.segments, processingReport: report },
    analysis,
  };
}
