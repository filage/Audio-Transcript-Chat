import { Router } from "express";
import { prisma } from "../db.js";
import { chatStream, type ChatMessage } from "../services/openrouter.js";
import { QA_SYSTEM_PROMPT, buildTranscriptForLLM } from "../services/analysis.js";

export const messagesRouter = Router();

// SSE endpoint
messagesRouter.post("/:chatId", async (req, res) => {
  const { chatId } = req.params;
  const userText: string = (req.body?.content ?? "").toString().trim();
  if (!userText) return res.status(400).json({ error: "empty content" });

  const chat = await prisma.chat.findFirst({
    where: { id: chatId, userId: req.userId },
    include: {
      audio: { include: { transcript: true, analysis: true } },
      messages: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!chat) return res.status(404).json({ error: "not found" });
  if (!chat.audio?.transcript) {
    return res.status(400).json({ error: "В чате ещё нет аудио" });
  }

  // SSE headers
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // сохраняем пользовательское сообщение
  const userMsg = await prisma.message.create({
    data: { chatId: chat.id, role: "user", content: userText },
  });
  send("user_saved", { id: userMsg.id });

  // строим контекст
  const segments = JSON.parse(chat.audio.transcript.segments || "[]");
  const labels = chat.audio.speakerLabels ? JSON.parse(chat.audio.speakerLabels) : {};
  const renamedSegments = segments.map((s: any) => ({
    ...s,
    speaker: s.speaker && labels[s.speaker] ? labels[s.speaker] : s.speaker,
  }));
  const transcriptText = buildTranscriptForLLM(renamedSegments);
  const a = chat.audio.analysis;
  const analysisBrief = a
    ? `СВОДКА: ${a.summary}\nЗАДАЧИ: ${a.tasks}\nФАКТЫ: ${a.facts}`
    : "";

  const sysContent = `${QA_SYSTEM_PROMPT}\n\nТРАНСКРИПТ (исходный язык: ${chat.audio.language ?? "?"}):\n${transcriptText}\n\n${analysisBrief}`;

  const history: ChatMessage[] = chat.messages.map((m) => ({
    role: m.role as ChatMessage["role"],
    content: m.content,
    ...(m.reasoningDetails ? { reasoning_details: JSON.parse(m.reasoningDetails) } : {}),
  }));

  const messages: ChatMessage[] = [
    { role: "system", content: sysContent },
    ...history,
    { role: "user", content: userText },
  ];

  try {
    const result = await chatStream(
      { messages, reasoning: false, temperature: 0.5 },
      (delta) => {
        if (delta.content) send("delta", { content: delta.content });
        if (delta.reasoning) send("reasoning", { content: delta.reasoning });
      },
    );

    const assistantMsg = await prisma.message.create({
      data: {
        chatId: chat.id,
        role: "assistant",
        content: result.content,
        reasoningDetails: result.reasoning_details
          ? JSON.stringify(result.reasoning_details)
          : null,
        tokensIn: result.usage?.prompt_tokens ?? null,
        tokensOut: result.usage?.completion_tokens ?? null,
      },
    });
    await prisma.chat.update({
      where: { id: chat.id },
      data: { updatedAt: new Date() },
    });
    send("done", {
      id: assistantMsg.id,
      content: assistantMsg.content,
      reasoningDetails: result.reasoning_details ?? null,
    });
  } catch (e: any) {
    console.error("LLM stream failed:", e?.message);
    send("error", { message: e?.message ?? "LLM error" });
  } finally {
    res.end();
  }
});
