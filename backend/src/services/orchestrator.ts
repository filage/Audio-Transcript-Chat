import { transcribeFile, type TranscriptionOptions, type TranscriptionResult } from "./ml.js";
import { coordinateAnalysis, type AgentAudit } from "./agents/manager.js";
import { checkTranscript, renderTranscript, speakerStats, type QualityIssue } from "./speakers.js";

export type AgentStep = { agent: string; status: "completed" | "warning"; detail: string; durationMs: number };
export type ProcessingReport = {
  monologue?: {
    speakers: (string|null)[];
    wordOverrides: [number,number,string|null][];
    labels: Record<string,string>|null;
    ids?: string[];
    diarized: boolean;
    detail?: string;
  };
  youtubeId?: string;
  version: 1; provider: string; steps: AgentStep[]; issues: QualityIssue[]; warnings: string[];
  analysisStale?: boolean;
  speakerIds?: string[];
  audit?: AgentAudit;
};

export async function processAudio(filePath: string, name: string, options?: TranscriptionOptions, onTranscribed?: (result: TranscriptionResult) => Promise<void>) {
  const started = Date.now();
  const transcription: TranscriptionResult = await transcribeFile(filePath, name, options);
  const durationMs = Date.now() - started;
  await onTranscribed?.(transcription);
  return processTranscribedAudio(transcription, durationMs, options?.onAnalysis);
}

export function processTranscribedAudio(transcription: TranscriptionResult, durationMs = 0, progress?:TranscriptionOptions["onAnalysis"]) {
  return processTranscript(transcription, [{
    agent: "transcription", status: "completed",
    detail: !durationMs ? "Восстановлена сохранённая транскрипция."
      : transcription.provider === "local" ? "faster-whisper распознал речь и поставил тайм-коды словам."
      : "Речь распознана с временными метками.",
    durationMs,
  }], progress);
}

export function processText(text: string) {
  const segments = text.split(/\r\n|[\r\n\u2028\u2029]/u).flatMap((line) => {
    const parts = line.trim().match(/.{1,600}(?:\s|$)|.{1,600}/gu) ?? [];
    return parts.map((part) => ({ start: 0, end: 0, text: part.trim(), words: [] }));
  }).filter((part) => part.text);
  return processTranscript({ language: "unknown", duration: 0, diarized: false, segments, fullText: text, provider: "text" }, []);
}

async function processTranscript(transcription: TranscriptionResult, steps: AgentStep[], progress?:TranscriptionOptions["onAnalysis"]) {
  const timed = transcription.provider !== "text";
  let started = Date.now();
  const review = coordinateAnalysis(transcription.segments, transcription.language, timed, undefined, progress);
  const speakers = speakerStats(transcription.segments);
  if (timed) steps.push({ agent: "speakers", status: transcription.diarized ? "completed" : "warning", detail: transcription.diarized ? `${transcription.provider === "local" ? "Голоса разделены с помощью ECAPA-TDNN и кластеризации." : "Голоса разделены акустически."} Участников: ${speakers.length}. Имена можно задать вручную.` : "Провайдер не предоставил разметку голосов.", durationMs: Date.now() - started });
  started = Date.now();
  const issues = timed ? checkTranscript(transcription.segments) : [];
  const warnings = [...(transcription.warnings ?? [])];
  if (!transcription.segments.length) warnings.push("Речь не обнаружена. Проверьте запись.");
  if (timed) steps.push({ agent: "quality", status: issues.length || warnings.length ? "warning" : "completed", detail: `Фрагментов для проверки: ${new Set(issues.map((issue) => issue.segmentIndex)).size}.`, durationMs: Date.now() - started });
  started = Date.now();
  const { analysis, audit } = await review;
  const analysisStale = audit.failures > 0;
  if (analysisStale) warnings.push(audit.error ?? "Некоторые этапы анализа недоступны. Транскрипт сохранён, анализ можно повторить.");
  steps.push({ agent: "analysis", status: analysisStale ? "warning" : "completed", detail: `Подтверждено выводов: ${audit.accepted}. Исключено: ${audit.omitted}.`, durationMs: Date.now() - started });
  analysis.speakers = speakers;
  const report: ProcessingReport = { version: 1, provider: transcription.provider ?? "unknown", steps, issues, warnings, audit, analysisStale, speakerIds: speakers.map((speaker) => speaker.id) };
  return { transcription, analysis, fullText: renderTranscript(transcription.segments, {}, timed), report };
}
