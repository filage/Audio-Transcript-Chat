import express from "express";
import cors from "cors";
import { env } from "./env.js";
import { clientId } from "./middleware/client.js";
import { chatsRouter } from "./routes/chats.js";
import { messagesRouter } from "./routes/messages.js";
import { miscRouter } from "./routes/misc.js";
import { audioRouter } from "./routes/audio.js";
import { archiveRouter } from "./routes/archive.js";
import { startProcessingQueue } from "./services/processing-queue.js";

const app = express();

app.use(cors({ origin: env.FRONTEND_ORIGINS, exposedHeaders: ["Content-Disposition"] }));
app.use(express.json({ limit: "5mb" }));

app.get("/health", (_req, res) => res.json({ ok: true, model: env.OPENROUTER_MODEL }));

app.use("/api", clientId);
app.use("/api/chats", chatsRouter);
app.use("/api/messages", messagesRouter);
app.use("/api/audio", audioRouter);
app.use("/api/archive", archiveRouter);
app.use("/api", miscRouter);

app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  const error = (err ?? {}) as { name?: string; code?: string; status?: number };
  console.error("API request failed", error.name, error.code);
  if (error.code === "LIMIT_FILE_SIZE" || error.status === 413) {
    return res.status(413).json({ error: "Файл или запрос превышает допустимый размер." });
  }
  if (error.status === 400) return res.status(400).json({ error: "Некорректный запрос." });
  res.status(500).json({ error: "Сервер не смог обработать запрос." });
});

await startProcessingQueue();
const server = app.listen(env.PORT, env.HOST, () => {
  console.log(`Backend listening on http://${env.HOST}:${env.PORT}`);
});

server.requestTimeout = 2 * 60 * 60 * 1000;
