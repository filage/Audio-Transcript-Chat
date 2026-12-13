CREATE TABLE "Bookmark" (
  "chatId" TEXT NOT NULL,
  "segmentIndex" INTEGER NOT NULL,
  "note" TEXT NOT NULL DEFAULT '',
  "updatedAt" DATETIME NOT NULL,
  PRIMARY KEY ("chatId","segmentIndex"),
  CONSTRAINT "Bookmark_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "Chat" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
