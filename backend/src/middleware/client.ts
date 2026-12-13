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
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(id)) {
    return res.status(400).json({ error: "Некорректный идентификатор рабочей области." });
  }
  try {
    await prisma.user.upsert({ where: { id }, update: {}, create: { id } });
    req.userId = id;
    next();
  } catch (error) {
    next(error);
  }
}
