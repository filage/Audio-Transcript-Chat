import { Router } from "express";
import { z } from "zod";
import { searchArchive } from "../services/archive.js";
import { answerFromArchive } from "../services/agents/archive.js";
import { ModelProviderError } from "../services/openrouter.js";
import { dialogsRouter } from "./dialogs.js";

export const archiveRouter = Router();
archiveRouter.use("/dialogs",dialogsRouter);
const querySchema = z.string().trim().min(2).max(300);

archiveRouter.get("/search", async (req, res, next) => {
  const parsed = querySchema.safeParse(req.query.q);
  if (!parsed.success) return res.status(400).json({ error: "Введите запрос от 2 до 300 символов." });
  try {
    const matches = await searchArchive(req.userId, parsed.data);
    res.json({ matches, recordingCount: new Set(matches.map((match) => match.chatId)).size });
  } catch (error) {
    next(error);
  }
});

archiveRouter.post("/answer", async (req, res) => {
  const parsed = z.object({ question: z.string().trim().min(2).max(1500),
    chatIds: z.array(z.string().min(1).max(100)).max(8).optional(),
    history: z.array(z.string().max(1500)).max(4).optional() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте вопрос и выбранные записи." });
  try {
    const { question, chatIds, history } = parsed.data;
    res.json(await answerFromArchive(req.userId, question, chatIds && [...new Set(chatIds)], history));
  } catch (error) {
    res.status(503).json({ error: error instanceof ModelProviderError ? error.message : "Ответ по архиву сейчас недоступен. Поиск по словам можно использовать отдельно." });
  }
});
