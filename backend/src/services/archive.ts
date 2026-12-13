import { prisma } from "../db.js";
import { Prisma } from "@prisma/client";
import type { WhisperSegment } from "./ml.js";

const commonWords = new Set("что где когда кто как каких какой какая какие ли по на о об про для или был были была это еще меня мне мы вы мне найти найтись сказали говорили обсуждали что-то".split(" "));

function tokens(value: string) {
  return value.normalize("NFKC").toLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function searchExpression(query: string) {
  const all = tokens(query).filter((word) => word.length >= 2);
  const keywords = all.filter((word) => !commonWords.has(word));
  const terms = [...new Set(keywords.length ? keywords : all)].slice(0, 16);
  return terms.map((word) => {
    const prefix = /^[а-я]{5,}$/u.test(word) ? word.slice(0, Math.max(4, word.length - 2)) : word;
    return prefix === word ? `"${word}"` : `("${word}" OR "${prefix}"*)`;
  }).join(" OR ");
}

type ArchiveRow = {
  chatId: string;
  title: string;
  name: string;
  hasAudio: number;
  segmentIndex: number | bigint;
  start: number | bigint;
  end: number | bigint;
  text: string;
  speaker: string | null;
  labels: string | null;
};

export async function searchArchive(userId: string, query: string, limit = 32, ids: string[] = []) {
  const expression = searchExpression(query);
  if (!expression) return [];
  // Rank matches within each recording before applying the overall limit.
  // The owner predicates apply to both the recording and its parent chat.
  const rows = await prisma.$queryRaw<ArchiveRow[]>`
    WITH matches AS MATERIALIZED (
      SELECT a.id AS audioId, c.id AS chatId, c.title, a.originalName AS name,
        a.storagePath <> '' AS hasAudio, a.speakerLabels AS labels,
        CAST(s.segment_index AS INTEGER) AS segmentIndex, bm25("TranscriptSearch") AS score
      FROM "TranscriptSearch" s
      JOIN "Audio" a ON a.id = s.audio_id AND a.userId = ${userId}
      JOIN "Chat" c ON c.audioId = a.id AND c.userId = ${userId}
      WHERE "TranscriptSearch" MATCH ${expression}
      ${ids.length ? Prisma.sql`AND c.id IN (${Prisma.join(ids)})` : Prisma.empty}
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY audioId ORDER BY score, segmentIndex) AS position
      FROM matches
    )
    SELECT r.chatId, r.title, r.name, r.hasAudio, r.segmentIndex, r.labels,
      json_extract(t.segments, '$[' || r.segmentIndex || '].start') AS start,
      json_extract(t.segments, '$[' || r.segmentIndex || '].end') AS end,
      json_extract(t.segments, '$[' || r.segmentIndex || '].text') AS text,
      json_extract(t.segments, '$[' || r.segmentIndex || '].speaker') AS speaker
    FROM ranked r JOIN "Transcript" t ON t.audioId = r.audioId
    WHERE r.position <= 4
    ORDER BY r.position, r.score, r.chatId, r.segmentIndex
    LIMIT ${limit}
  `;
  return rows.map(({ labels, speaker, hasAudio, ...row }) => {
    const aliases: Record<string, string> = labels ? JSON.parse(labels) : {};
    return {
      ...row, segmentIndex: Number(row.segmentIndex), start: Number(row.start), end: Number(row.end),
      hasAudio: Boolean(hasAudio), speaker: speaker ? aliases[speaker] ?? speaker : null,
    };
  });
}

// Use full-text matches for specific details and sample the timeline for broad questions.
export async function conversationSources(userId: string, question: string, ids: string[]) {
  const hits = await searchArchive(userId, question, 24, ids);
  const where={userId,audio:{userId,transcript:{isNot:null}}};
  let selected=ids;
  if(!ids.length){
    // Rank lightweight titles before reading up to 16 full word timelines.
    const titles=await prisma.chat.findMany({where,select:{id:true,title:true},orderBy:{updatedAt:"desc"}});
    const terms=tokens(question).filter(w=>w.length>=4&&!commonWords.has(w)).slice(0,16)
      .map(w=>/^[а-я]{5,}$/.test(w)?w.slice(0,Math.max(4,w.length-2)):w);
    selected=titles.map(({id,title})=>{
      const words=tokens(title);
      return {id,score:terms.filter(t=>words.some(w=>w.startsWith(t))).length};
    }).sort((a,b)=>b.score-a.score).slice(0,16).map(row=>row.id);
  }
  const chats = await prisma.chat.findMany({
    where: { ...where,id:{in:selected} },
    select: { id: true, title: true, audio: { select: { originalName: true, storagePath: true, speakerLabels: true,
      transcript: { select: { segments: true } } } } },
    orderBy: { updatedAt: "desc" }, take: 16,
  });
  if (ids.length && chats.length !== ids.length) return [];
  const sources = [...hits];
  const seen = new Set(hits.map(hit => hit.chatId + ":" + hit.segmentIndex));
  const perChat = Math.max(2, Math.floor(52 / Math.max(1, chats.length)));
  for (const chat of chats) {
    const audio = chat.audio!;
    const labels = JSON.parse(audio.speakerLabels || "{}");
    const segments: WhisperSegment[] = JSON.parse(audio.transcript!.segments);
    const count = Math.min(segments.length, perChat);
    for (let i=0; i<count; i++) {
      const segmentIndex = Math.round(i*(segments.length-1)/Math.max(1,count-1));
      if (seen.has(chat.id + ":" + segmentIndex)) continue;
      const { text, speaker, start, end } = segments[segmentIndex];
      sources.push({ chatId: chat.id, title: chat.title, name: audio.originalName, hasAudio: Boolean(audio.storagePath),
        segmentIndex, start, end, text, speaker: speaker ? labels[speaker] ?? speaker : null });
    }
  }
  return sources;
}
