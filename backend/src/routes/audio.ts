import { Router } from "express";
import path from "node:path";
import fs from "node:fs";
import { prisma } from "../db.js";

export const audioRouter = Router();

// stream audio file
audioRouter.get("/:id/file", async (req, res) => {
  const audio = await prisma.audio.findFirst({
    where: { id: req.params.id, userId: req.userId },
  });
  if (!audio) return res.status(404).json({ error: "not found" });
  const abs = path.resolve(audio.storagePath);
  if (!fs.existsSync(abs)) return res.status(404).json({ error: "file missing" });
  res.sendFile(abs);
});
