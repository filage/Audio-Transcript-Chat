CREATE TABLE "Dialog" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "importHash" TEXT,
  "pinned" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "Dialog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Dialog_userId_importHash_key" ON "Dialog"("userId","importHash");
CREATE INDEX "Dialog_userId_pinned_updatedAt_idx" ON "Dialog"("userId","pinned","updatedAt");
CREATE TABLE "DialogEntry" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "dialogId" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "points" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DialogEntry_dialogId_fkey" FOREIGN KEY ("dialogId") REFERENCES "Dialog" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "DialogEntry_dialogId_id_idx" ON "DialogEntry"("dialogId","id");
