import express from "express";
import cors from "cors";
import { env } from "./env.js";
import { clientId } from "./middleware/client.js";
import { chatsRouter } from "./routes/chats.js";
import { messagesRouter } from "./routes/messages.js";
import { miscRouter } from "./routes/misc.js";
import { audioRouter } from "./routes/audio.js";

const app = express();

app.use(cors({ origin: true, credentials: true, exposedHeaders: ["Content-Disposition"] }));
app.use(express.json({ limit: "5mb" }));

app.get("/health", (_req, res) => res.json({ ok: true, model: env.OPENROUTER_MODEL }));

app.use("/api", clientId);
app.use("/api/chats", chatsRouter);
app.use("/api/messages", messagesRouter);
app.use("/api/audio", audioRouter);
app.use("/api", miscRouter);

app.use((err: any, _req: any, res: any, _next: any) => {
  console.error(err);
  res.status(500).json({ error: err?.message ?? "internal error" });
});

app.listen(env.PORT, () => {
  console.log(`Backend listening on http://localhost:${env.PORT}`);
});
