import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import type { WhisperSegment } from "../services/ml.js";
import { inferSpeakerNames, renderTranscript, speakerName } from "../services/speakers.js";
import { subtitles } from "../services/subtitles.js";
import { asyncRoute } from "./async-route.js";

export const recordTools=Router();

recordTools.patch("/:id/pin",asyncRoute(async(req,res)=>{
  const input=z.object({pinned:z.boolean()}).safeParse(req.body);
  if(!input.success)return res.status(400).json({error:"Укажите состояние закрепления."});
  const result=await prisma.chat.updateMany({
    where:{id:req.params.id,userId:req.userId},data:{pinned:input.data.pinned}
  });
  if(!result.count)return res.status(404).json({error:"Запись не найдена."});
  res.json(input.data);
}));

recordTools.patch("/:id/title",asyncRoute(async(req,res)=>{
  const input=z.object({title:z.string().trim().min(1).max(120),previous:z.string()}).safeParse(req.body);
  if(!input.success)return res.status(400).json({error:"Укажите название до 120 символов."});
  const where={id:req.params.id,userId:req.userId,audio:{userId:req.userId}};
  const result=await prisma.$transaction(async tx=>{
    const renamed=await tx.chat.updateMany({where:{...where,title:input.data.previous},data:{title:input.data.title}});
    if(!renamed.count)return renamed;
    const chat=await tx.chat.findFirst({where,include:{audio:{include:{transcript:true}}}});
    const audio=chat?.audio;
    if(audio?.storagePath&&audio.transcript){
      const segments=JSON.parse(audio.transcript.segments);
      const old=JSON.parse(audio.speakerLabels||"{}");
      const labels={...inferSpeakerNames(segments,input.data.title),...old};
      if(Object.keys(labels).length>Object.keys(old).length){
        await tx.audio.update({where:{id:audio.id},data:{speakerLabels:JSON.stringify(labels)}});
        await tx.transcript.update({where:{audioId:audio.id},data:{fullText:renderTranscript(segments,labels)}});
      }
    }
    return renamed;
  });
  if(!result.count){
    const exists=await prisma.chat.findFirst({where,select:{id:true}});
    return res.status(exists?409:404).json({error:exists?"Название уже изменилось. Обновите страницу.":"Запись не найдена."});
  }
  res.json({title:input.data.title});
}));

recordTools.get("/bookmarks",asyncRoute(async(req,res)=>{
  const rows=await prisma.$queryRaw<Array<{
    chatId:string;title:string;segmentIndex:number|bigint;note:string;segment:string;labels:string|null;timed:number
  }>>`
    SELECT b.chatId,b.segmentIndex,b.note,c.title,a.speakerLabels AS labels,
      a.storagePath<>'' AS timed,json_extract(t.segments,'$['||b.segmentIndex||']') AS segment
    FROM Bookmark b JOIN Chat c ON c.id=b.chatId JOIN Audio a ON a.id=c.audioId
    JOIN Transcript t ON t.audioId=a.id
    WHERE c.userId=${req.userId} AND a.userId=${req.userId}
    ORDER BY b.updatedAt DESC, b.segmentIndex`;
  res.json(rows.flatMap(row=>{
    if(!row.segment)return [];
    const {text,start,end,speaker}:WhisperSegment=JSON.parse(row.segment);
    return [{chatId:row.chatId,title:row.title,segmentIndex:Number(row.segmentIndex),note:row.note,
      text,start,end,hasAudio:Boolean(row.timed),speaker:row.timed?speakerName(speaker,JSON.parse(row.labels||"{}")):null}];
  }));
}));

const payload=z.object({note:z.string().trim().max(1200).nullable(),previous:z.string().max(1200).nullable()});
recordTools.patch("/:id/bookmarks/:index",asyncRoute(async(req,res)=>{
  const parsed=payload.safeParse(req.body);
  const segmentIndex=Number(req.params.index);
  if(!parsed.success||!/^\d+$/.test(req.params.index)||!Number.isSafeInteger(segmentIndex)){
    return res.status(400).json({error:"Проверьте номер реплики и заметку."});
  }
  const chatId=req.params.id;
  const {note,previous}=parsed.data;
  const result=await prisma.$transaction(async tx=>{
    const chat=await tx.chat.findFirst({where:{id:chatId,userId:req.userId,audio:{userId:req.userId}},
      select:{audio:{select:{transcript:{select:{segments:true}}}}}});
    if(!chat?.audio?.transcript||!JSON.parse(chat.audio.transcript.segments)[segmentIndex])return 404;
    const where={chatId_segmentIndex:{chatId,segmentIndex}};
    const existing=await tx.bookmark.findUnique({where});
    if((existing?.note??null)!==previous)return 409;
    if(note===null){
      if(existing)await tx.bookmark.delete({where});
    }else await tx.bookmark.upsert({where,create:{chatId,segmentIndex,note},update:{note}});
    return 200;
  });
  if(result===409)return res.status(409).json({error:"Заметка изменилась в другой вкладке. Обновите запись."});
  if(result===404)return res.status(404).json({error:"Реплика не найдена."});
  res.json({ok:true});
}));

recordTools.get("/:id/export/:format",asyncRoute(async(req,res)=>{
  const format=req.params.format;
  if(!["txt","vtt","srt"].includes(format))return res.status(400).json({error:"Неизвестный формат."});
  const chat=await prisma.chat.findFirst({where:{id:req.params.id,userId:req.userId,audio:{userId:req.userId}},
    select:{audio:{select:{storagePath:true,speakerLabels:true,transcript:{select:{segments:true}}}}}});
  if(!chat?.audio?.transcript)return res.status(404).json({error:"Транскрипт не найден."});
  const segments:WhisperSegment[]=JSON.parse(chat.audio.transcript.segments);
  const labels=JSON.parse(chat.audio.speakerLabels||"{}");
  const timed=Boolean(chat.audio.storagePath);
  if(format!=="txt"&&(!timed||!segments.some(s=>s.end>s.start)))return res.status(422).json({error:"Нет таймкодов для субтитров."});
  const content=format==="txt"?renderTranscript(segments,labels,timed):subtitles(segments,labels,format==="vtt");
  res.set("Content-Disposition","attachment; filename=transcript."+format)
    .set("Content-Type",(format==="vtt"?"text/vtt":"text/plain")+"; charset=utf-8").send(content);
}));
