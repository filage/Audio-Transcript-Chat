import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import { chatStream, ModelProviderError, type ChatMessage } from "../services/openrouter.js";
import { QA_SYSTEM_PROMPT, buildTranscriptForLLM } from "../services/analysis.js";
import { selectChatContext } from "../services/chat-context.js";
import type { WhisperSegment } from "../services/ml.js";
import { asyncRoute } from "./async-route.js";

export const messagesRouter = Router();
const questionSchema = z.string().trim().min(1).max(2000);

messagesRouter.post("/:chatId", asyncRoute(async (req, res) => {
  const question = questionSchema.safeParse(req.body?.content);
  if (!question.success) return res.status(400).json({ error: "Вопрос должен содержать от 1 до 2000 символов." });
  const chat = await prisma.chat.findFirst({
    where: { id: req.params.chatId, userId: req.userId },
    include: {
      audio: { include: { transcript: true, analysis: true } },
      messages: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 16 },
    },
  });
  if (!chat) return res.status(404).json({ error: "Запись не найдена." });
  const audio = chat.audio;
  if (!audio?.transcript) return res.status(400).json({ error: "Сначала добавьте транскрипт." });

  const segments: WhisperSegment[] = JSON.parse(audio.transcript.segments || "[]");
  if (!segments.length) return res.status(422).json({ error: "В этой записи нет текста для ответа." });
  const labels: Record<string, string> = audio.speakerLabels ? JSON.parse(audio.speakerLabels) : {};
  const context = selectChatContext(segments.map((segment,index) => ({
    ...segment, text:audio.storagePath?segment.text:`[Фрагмент ${index+1}] ${segment.text}`, speaker: segment.speaker && (labels[segment.speaker] ?? segment.speaker),
  })), question.data);
  const transcript = audio.storagePath
    ? buildTranscriptForLLM(context.segments)
    : context.segments.map((segment) => segment.text).join("\n");
  const report = audio.transcript.processingReport ? JSON.parse(audio.transcript.processingReport) : null;
  const analysis = report?.analysisStale ? "" : (audio.analysis?.summary ?? "").slice(0, 3500);
  const system = [
    QA_SYSTEM_PROMPT,
    audio.storagePath ? "" : "У источника нет аудио. Не добавляй тайм-коды. После каждого вывода укажи источник в формате [Фрагмент 2], используя только реальные номера из текста.",
    context.complete ? "" : "Ты видишь только выбранные фрагменты. Если информации нет, скажи «В доступных фрагментах ответа нет».",
  ].filter(Boolean).join("\n");

  const history: ChatMessage[] = chat.messages.reverse().flatMap((message) =>
    message.role === "assistant" || message.role === "user"
      ? [{ role: message.role, content: message.content.slice(0, 1200) }] : []);
  const messages: ChatMessage[] = [
    { role: "system", content: system },
    ...history,
    { role: "user", content: JSON.stringify({ transcript, analysis, question: question.data }) },
  ];

  const controller = new AbortController();
  const disconnect = () => controller.abort();
  res.once("close", disconnect);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.flushHeaders();
  const send = (event: string, data: unknown) => {
    if (!controller.signal.aborted) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const heartbeat = setInterval(() => {
    if (!controller.signal.aborted) res.write(": keepalive\n\n");
  }, 15_000);

  try {
    const result = await chatStream({ messages, temperature: 0.3, signal: controller.signal }, ({ content }) => {
      if (content) send("delta", { content });
    });
    if (controller.signal.aborted) return;
    const content = result.content.trim();
    if (!content) throw new ModelProviderError(502, "Модель вернула пустой ответ. Попробуйте ещё раз.");
    const [, message] = await prisma.$transaction([
      prisma.message.create({ data: { chatId: chat.id, role: "user", content: question.data } }),
      prisma.message.create({ data: {
        chatId: chat.id, role: "assistant", content,
        tokensIn: result.usage?.prompt_tokens ?? null,
        tokensOut: result.usage?.completion_tokens ?? null,
      } }),
      prisma.chat.update({ where: { id: chat.id }, data: { updatedAt: new Date() } }),
    ]);
    send("done", { id: message.id, content: message.content });
  } catch (error) {
    const message = error instanceof ModelProviderError ? error.message : "Ответ недоступен. Попробуйте ещё раз.";
    send("error", { message });
  } finally {
    clearInterval(heartbeat);
    res.off("close", disconnect);
    res.end();
  }
}));
