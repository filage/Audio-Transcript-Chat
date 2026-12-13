import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { prisma } from "../src/db.js";
import { clientId } from "../src/middleware/client.js";
import { chatsRouter } from "../src/routes/chats.js";

let server: Server;
let base: string;
let chatId: string;
const segments = [
  { start: 0, end: 2, text: "Сделаю отчёт.", speaker: "SPEAKER_00", words: [{ start: 0, end: 2, word: "Сделаю отчёт.", speaker: "SPEAKER_00" }] },
  { start: 3, end: 4, text: "Хорошо.", speaker: "SPEAKER_01", words: [{ start: 3, end: 4, word: "Хорошо.", speaker: "SPEAKER_01" }] },
];

before(async () => {
  const app = express();
  app.use(express.json()); app.use("/api", clientId); app.use("/api/chats", chatsRouter);
  app.use((error: Error, _req: unknown, res: any, _next: unknown) => res.status(500).json({ error: error.message }));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}/api/chats`;
  await prisma.user.create({ data: { id: "speaker-test-owner" } });
  const audio = await prisma.audio.create({ data: {
    userId: "speaker-test-owner", originalName: "test.wav", storagePath: "test.wav", diarized: true,
    transcript: { create: { fullText: "Исходный текст", segments: JSON.stringify(segments), processingReport: JSON.stringify({ version: 1, provider: "soniox", steps: [], issues: [], warnings: [] }) } },
    analysis: { create: { summary: "Старый анализ", tasks: "[]", facts: "[]", sentimentOverall: "neutral", sentimentTimeline: "[]", keywords: "[]", speakers: "[]" } },
  } });
  const chat = await prisma.chat.create({ data: { userId: "speaker-test-owner", audioId: audio.id } });
  chatId = chat.id;
});

after(async () => { if (server) await new Promise<void>((resolve) => server.close(() => resolve())); await prisma.$disconnect(); });

async function request(suffix = "", method = "GET", body?: unknown, owner = "speaker-test-owner") {
  return fetch(`${base}/${chatId}${suffix}`, { method, headers: { "Content-Type": "application/json", "X-Client-Id": owner }, ...(body ? { body: JSON.stringify(body) } : {}) });
}

test("record pins persist and belong to this workspace",async()=>{
  assert.equal((await request("/pin","PATCH",{pinned:true},"another-owner")).status,404);
  assert.equal((await request("/pin","PATCH",{pinned:true})).status,200);
  assert.equal((await (await request()).json()).pinned,true);
  assert.equal((await request("/pin","PATCH",{pinned:false})).status,200);
  assert.equal((await (await request()).json()).pinned,false);
});

test("renaming preserves the source and rejects stale or foreign edits",async()=>{
  const before=await (await request()).json();
  const data={title:"Пробы на роль",previous:before.title};
  assert.equal((await request("/title","PATCH",data,"another-owner")).status,404);
  assert.equal((await request("/title","PATCH",data)).status,200);
  assert.equal((await request("/title","PATCH",data)).status,409);
  const after=await (await request()).json();
  assert.equal(after.title,data.title);
  assert.equal(after.audio.originalName,before.audio.originalName);
});

test("bookmarks persist, reject concurrent edits and export subtitles",async()=>{
  const path="/bookmarks/0";
  const mark={previous:null,note:"Важное"};
  assert.equal((await request(path,"PATCH",mark,"another-owner")).status,404);
  assert.equal((await request(path,"PATCH",mark)).status,200);
  assert.equal((await request(path,"PATCH",mark)).status,409);
  assert.equal((await (await request()).json()).bookmarks[0].note,mark.note);
  assert.match(await (await request("/export/vtt")).text(),/WEBVTT[\s\S]*00:00:02\.000[\s\S]*отчёт/);
  assert.match(await (await request("/export/srt")).text(),/00:00:00,000 --> 00:00:02,000/);
  assert.equal((await request(path,"PATCH",{previous:mark.note,note:null})).status,200);
  assert.deepEqual((await (await request()).json()).bookmarks,[]);
});

test("proofreading checks ownership, rejects stale input and preserves original words", async () => {
  const url = "/segments/0/proofread";
  const payload = { previousText: segments[0].text };
  assert.equal((await request(url, "POST", payload, "another-owner")).status, 404);
  assert.equal((await request(url, "POST", { previousText: "старый текст" })).status, 409);
  const response = await request(url, "POST", payload);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).mode, "local");
  assert.deepEqual((await (await request()).json()).audio.transcript.segments, segments);
});

test("speaker aliases persist and regenerate readable transcript", async () => {
  assert.equal((await request("/speakers", "PATCH", { labels: { SPEAKER_00: "Максим" } })).status, 200);
  const chat = await (await request()).json();
  assert.equal(chat.audio.speakerLabels.SPEAKER_00, "Максим");
  assert.match(chat.audio.transcript.fullText, /Максим: Сделаю отчёт/);
  assert.equal(chat.audio.transcript.segments[0].speaker, "SPEAKER_00");
});

test("reassignment updates turn, word IDs, readable text, stats, quality and analysis validity", async () => {
  assert.equal((await request("/segments/0/speaker", "PATCH", { speaker: "SPEAKER_01" })).status, 200);
  const chat = await (await request()).json();
  assert.equal(chat.audio.transcript.segments[0].speaker, "SPEAKER_01");
  assert.equal(chat.audio.transcript.segments[0].words[0].speaker, "SPEAKER_01");
  assert.match(chat.audio.transcript.fullText, /Спикер 2: Сделаю отчёт/);
  assert.equal(chat.audio.analysis.speakers[0].talkTimeSec, 3);
  assert.equal(chat.audio.transcript.processingReport.analysisStale, true);
  assert.equal(chat.audio.transcript.processingReport.corrections[0].from, "SPEAKER_00");
});

test("user can introduce a missed participant and leave a turn unassigned", async () => {
  assert.equal((await request("/segments/0/speaker", "PATCH", { speaker: "SPEAKER_02" })).status, 200);
  assert.equal((await request("/segments/1/speaker", "PATCH", { speaker: null })).status, 200);
  const chat = await (await request()).json();
  assert(chat.audio.transcript.processingReport.issues.some((issue: any) => issue.code === "unassigned"));
});

test("reassigning a known voice restores its name and a new voice gets a distinct ID", async () => {
  assert.equal((await request("/speakers", "PATCH", { labels: { SPEAKER_02: "Прежний участник" } })).status, 200);
  assert.equal((await request("/segments/0/speaker", "PATCH", { speaker: null })).status, 200);
  assert.equal((await request("/segments/0/speaker", "PATCH", { speaker: "SPEAKER_02" })).status, 200);
  assert.match((await (await request()).json()).audio.transcript.fullText, /Прежний участник: Сделаю отчёт/);
  assert.equal((await request("/segments/0/speaker", "PATCH", { speaker: "SPEAKER_03" })).status, 200);
  const chat = await (await request()).json();
  assert.equal(chat.audio.transcript.segments[0].speaker, "SPEAKER_03");
  assert(!chat.audio.speakerLabels.SPEAKER_03);
  assert(chat.audio.transcript.processingReport.speakerIds.includes("SPEAKER_02"));
});

test("validation rejects unknown voices, invalid index, oversized names and another user's access", async () => {
  assert.equal((await request("/segments/0/speaker", "PATCH", { speaker: "SPEAKER_99" })).status, 400);
  assert.equal((await request("/segments/-1/speaker", "PATCH", { speaker: null })).status, 400);
  assert.equal((await request("/speakers", "PATCH", { labels: { SPEAKER_02: "a".repeat(81) } })).status, 400);
  assert.equal((await request("/segments/0/speaker", "PATCH", { speaker: null }, "another-owner")).status, 404);
  assert.equal((await request("/speakers", "PATCH", { labels: {} }, "another-owner")).status, 404);
});
