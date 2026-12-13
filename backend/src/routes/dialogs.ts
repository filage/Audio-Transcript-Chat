import { Router } from "express";
import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db.js";
import { answerFromArchive } from "../services/agents/archive.js";
import { ModelProviderError } from "../services/openrouter.js";
import { asyncRoute } from "./async-route.js";

export const dialogsRouter = Router();
const id = z.string().regex(/^[\w-]{1,128}$/);
const question = z.string().trim().min(2).max(1500);
const ids = z.array(id).max(8);
const source = z.object({
  chatId: id, title: z.string().max(512), segmentIndex: z.number().int().nonnegative(),
  start: z.number().finite().nonnegative(), hasAudio: z.boolean(), text: z.string().transform(s=>s.slice(0,1500)),
});
const entry = z.object({question, ids, points:z.array(z.object({
  text:z.string().min(1).max(600), sources:z.array(source).max(6)
})).max(8)});
const summary = {id:true,title:true,pinned:true,updatedAt:true,_count:{select:{entries:true}}} as const;
const missing = {error:"Диалог не найден."};
// Preserve mention order so references to "the second recording" remain stable.
const scopeKey = (values:string[]) => JSON.stringify([...new Set(values)]);
function encode(e:z.infer<typeof entry>){
  return {question:e.question,scope:scopeKey(e.ids),points:JSON.stringify(e.points)};
}
function decode(row:{id:number;question:string;scope:string;points:string;createdAt:Date}){
  return {id:row.id,createdAt:row.createdAt,question:row.question,ids:JSON.parse(row.scope),points:JSON.parse(row.points)};
}

dialogsRouter.get("/",asyncRoute(async(req,res)=>{
  const dialogs=await prisma.dialog.findMany({where:{userId:req.userId},select:summary,
    orderBy:[{pinned:"desc"},{updatedAt:"desc"}]});
  res.set("Cache-Control","no-store");
  const normalize=(text:string)=>text.toLowerCase().replaceAll("ё","е");
  const query=normalize(String(req.query.q??"").trim().slice(0,120));
  if(!query)return res.json(dialogs);
  const found=new Map<string,string>();
  const rows=await prisma.$queryRaw<{dialogId:string;question:string;answer:string|null}[]>`
    SELECT e.dialogId,e.question,json_extract(p.value,'$.text') AS answer
    FROM DialogEntry e JOIN Dialog d ON d.id=e.dialogId
    LEFT JOIN json_each(e.points) p ON true
    WHERE d.userId=${req.userId} ORDER BY e.id DESC`;
  for(const row of rows){
    if(found.has(row.dialogId))continue;
    for(const text of [row.question,row.answer]){
      if(!text)continue;
      const position=normalize(text).indexOf(query);
      if(position<0)continue;
      const start=Math.max(0,position-44);
      found.set(row.dialogId,(start?"…":"")+text.slice(start,position+query.length+64)+(text.length>position+query.length+64?"…":""));
      break;
    }
  }
  res.json(dialogs.filter(d=>found.has(d.id)||normalize(d.title).includes(query))
    .map(d=>({...d,excerpt:found.get(d.id)})));
}));

dialogsRouter.get("/:id",asyncRoute(async(req,res)=>{
  const dialog=await prisma.dialog.findFirst({where:{userId:req.userId,id:req.params.id},
    select:{...summary,entries:{orderBy:{id:"asc"}}}});
  if(!dialog)return res.status(404).json(missing);
  res.set("Cache-Control","no-store").json({...dialog,entries:dialog.entries.map(decode)});
}));

dialogsRouter.post("/import",asyncRoute(async(req,res)=>{
  const parsed=z.array(entry).min(1).max(30).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Не удалось перенести старые сообщения. Копия осталась в браузере."});
  const entries=parsed.data.map(encode);
  const userId=req.userId;
  const importHash=createHash("sha256").update(JSON.stringify(entries)).digest("hex");
  const dialog=await prisma.$transaction(async tx=>{
    const existing=await tx.dialog.findUnique({where:{userId_importHash:{userId,importHash}},select:summary});
    if(existing)return existing;
    return tx.dialog.create({data:{userId,importHash,title:entries[0].question.slice(0,80),
      entries:{create:entries}},select:summary});
  });
  res.json(dialog);
}));

dialogsRouter.patch("/:id",asyncRoute(async(req,res)=>{
  const parsed=z.object({title:z.string().trim().min(1).max(100).optional(),pinned:z.boolean().optional()})
    .strict().refine(v=>Object.keys(v).length>0).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте название диалога."});
  const result=await prisma.dialog.updateMany({where:{id:req.params.id,userId:req.userId},data:parsed.data});
  if(!result.count)return res.status(404).json(missing);
  res.json({ok:true});
}));

dialogsRouter.delete("/:id",asyncRoute(async(req,res)=>{
  const result=await prisma.dialog.deleteMany({where:{id:req.params.id,userId:req.userId}});
  if(!result.count)return res.status(404).json(missing);
  res.json({ok:true});
}));

dialogsRouter.post("/ask",asyncRoute(async(req,res)=>{
  const parsed=z.object({question,ids,dialogId:id.nullable(),lastId:z.number().int().nonnegative()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте вопрос и список записей."});
  const {dialogId,lastId,question:q,ids:scope}=parsed.data;
  const userId=req.userId;
  const where={id:dialogId??"",userId};
  const conflict={error:"Диалог изменился в другой вкладке. Откройте его заново."};
  const dialog=dialogId?await prisma.dialog.findFirst({where,select:{entries:{orderBy:{id:"desc"},take:1,select:{id:true}}}}):null;
  if(dialogId&&!dialog)return res.status(404).json(missing);
  if((dialog?.entries[0]?.id??0)!==lastId)return res.status(409).json(conflict);
  const previous=dialogId?await prisma.dialogEntry.findMany({
    where:{dialogId,scope:scopeKey(scope),dialog:{userId}},orderBy:{id:"desc"},take:4,
  }):[];
  const context=previous.reverse().map(row=>{
    const points:z.infer<typeof entry>["points"]=JSON.parse(row.points);
    return (row.question+"\n"+points.map(p=>p.text).join(" ")).slice(0,1500);
  });
  const controller=new AbortController();
  res.once("close",()=>{if(!res.writableEnded)controller.abort();});
  let answer;
  try {
    answer=await answerFromArchive(userId,q,[...new Set(scope)],context,controller.signal);
  } catch(error) {
    if(controller.signal.aborted)return;
    return res.status(503).json({error:error instanceof ModelProviderError?error.message:"Не удалось получить ответ. Повторите вопрос."});
  }
  if(controller.signal.aborted)return;
  if(!answer.matches.length)return res.status(409).json({error:"Нет доступных фрагментов. Проверьте выбранные записи."});
  const points=answer.points.map(p=>({text:p.text,sources:p.sourceIds.map(i=>source.parse(answer.matches[i]))}));
  const data=encode({question:q,ids:scope,points});
  const saved=await prisma.$transaction(async tx=>{
    if(dialogId){
      const current=await tx.dialog.findFirst({where,select:{entries:{orderBy:{id:"desc"},take:1,select:{id:true}}}});
      if(!current||current.entries[0]?.id!==lastId)return null;
    }
    const parent=dialogId?await tx.dialog.update({where:{id:dialogId},data:{updatedAt:new Date()}})
      :await tx.dialog.create({data:{title:q.slice(0,80),userId}});
    const row=await tx.dialogEntry.create({data:{dialogId:parent.id,...data}});
    return {dialogId:parent.id,entry:decode(row)};
  });
  if(!saved)return res.status(409).json(conflict);
  res.json(saved);
}));
