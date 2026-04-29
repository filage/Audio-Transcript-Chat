import type { Request, Response, NextFunction } from "express";
import { prisma } from "../db.js";

declare global {
  namespace Express {
    interface Request {
      userId: string;
    }
  }
}

export async function clientId(req: Request, res: Response, next: NextFunction) {
  const id = (req.header("x-client-id") || "").trim();
  if (!id) {
    return res.status(400).json({ error: "Missing X-Client-Id header" });
  }
  await prisma.user.upsert({
    where: { id },
    update: {},
    create: { id },
  });
  req.userId = id;
  next();
}
