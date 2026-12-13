import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import express from "express";
import { prisma } from "../src/db.js";
import { env } from "../src/env.js";
import { clientId } from "../src/middleware/client.js";
import { archiveRouter } from "../src/routes/archive.js";
import { chatsRouter } from "../src/routes/chats.js";
import { messagesRouter } from "../src/routes/messages.js";
import { miscRouter } from "../src/routes/misc.js";
import { selectChatContext } from "../src/services/chat-context.js";
import path from "node:path";
import { access, mkdir, writeFile } from "node:fs/promises";
import { coordinateAnalysis } from "../src/services/agents/manager.js";
import { startProcessingQueue } from "../src/services/processing-queue.js";
import { conversationSources } from "../src/services/archive.js";
import { inferSpeakerNames } from "../src/services/speakers.js";

const owner = "workflow-owner";
const stranger = "workflow-stranger";
const transport = globalThis.fetch;
const modelKey = env.OPENROUTER_API_KEY;
const app = express();
app.use(express.json(), clientId);
app.use("/chats", chatsRouter);
app.use("/archive", archiveRouter);
app.use("/messages", messagesRouter);
app.use(miscRouter);
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(500).json({ error: String(error) });
});
const server = app.listen(0, "127.0.0.1");
let url = "";

before(async () => {
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing server address");
  url = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  env.OPENROUTER_API_KEY = modelKey;
  globalThis.fetch = transport;
  const closed = once(server, "close");
  server.close();
  await closed;
  await prisma.$disconnect();
});

function request(path: string, method = "GET", body?: unknown, id = owner) {
  return transport(url + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Client-Id": id },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function createChat(id = owner) {
  const response = await request("/chats", "POST", {}, id);
  assert.equal(response.status, 200);
  return (await response.json()).id as string;
}

async function waitForSource(id: string) {
  for (let i = 0; i < 100; i++) {
    const response = await request(`/chats/${id}`);
    assert.equal(response.status, 200);
    const result = await response.json();
    if (result.processingJob?.status === "done") return result;
    assert.notEqual(result.processingJob?.status, "failed", result.processingJob?.error);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("Queued transcript did not complete");
}

test("orchestrator returns only disputed claims, verifies citations and rechecks the correction", async () => {
  env.OPENROUTER_API_KEY = "mock";
  const recordedCalls: string[] = [];
  globalThis.fetch = async (_url, init) => {
    const messages = JSON.parse(String(init?.body)).messages;
    const instruction: string = messages[0].content;
    let output;
    if (instruction.includes("агент проверки")) {
      const { claims } = JSON.parse(messages[1].content);
      recordedCalls.push("review");
      output = { decisions: claims.map((claim: { id: string; assignee?: string }) => ({
        id: claim.id,
        verdict: "supported",
        reason: "Найдена опора в тексте.",
        evidence: [{ segmentIndex: 0, quote: claim.assignee || claim.id === "fact-0" ? "Выдуманная цитата" : "Отчёт нужен к пятнице." }],
      })) };
    } else if (instruction.includes("вернул оркестратор")) {
      const { claims } = JSON.parse(messages[1].content);
      recordedCalls.push("revise");
      assert.deepEqual(claims.map((claim: { id: string }) => claim.id), ["task-0", "fact-0"]);
      output = { revisions: [{ id: "task-0", text: "Подготовить отчёт", due: "пятница", assignee: null }, { id: "fact-0", text: null }] };
    } else {
      recordedCalls.push("draft");
      output = {
        summary: "Отчёт нужен к пятнице.",
        tasks: [{ text: "Анна подготовит отчёт", assignee: "SPEAKER_01", due: "пятница" }],
        facts: [{ text: "Анна обещала подготовить отчёт" }],
      };
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
  };
  try {
    const output = await coordinateAnalysis([{ start: 63, end: 72, text: "Отчёт нужен к пятнице. Исполнителя пока нет.", speaker: "SPEAKER_00", words: [] }], "ru");
    assert.deepEqual(recordedCalls, ["draft", "review", "revise", "review"]);
    assert.equal(output.analysis.tasks[0].assignee, null);
    assert.equal(output.analysis.tasks[0].timestamp, "01:03");
    assert.deepEqual(output.analysis.tasks[0].evidence, [{ segmentIndex: 0, quote: "Отчёт нужен к пятнице." }]);
    assert.equal(output.analysis.facts.length, 0);
    assert.equal(output.audit.revised, 1);
    assert.equal(output.audit.omitted, 1);
    assert(output.audit.events.some(({ role, action }) => role === "manager" && action === "returned"));
  } finally {
    globalThis.fetch = transport;
    env.OPENROUTER_API_KEY = modelKey;
  }
});

test("queued imports are searchable across sources only by the owner and edits update the index", async () => {
  const first = await createChat();
  const second = await createChat();
  const privateChat = await createChat(stranger);
  const line = "Отчёт по запуску подготовят к пятнице.";
  assert.equal((await request(`/chats/${first}/transcript?background=1`, "POST", { title: "Подготовка", text: line })).status, 202);
  assert.equal((await request(`/chats/${second}/transcript?background=1`, "POST", { title: "Планёрка", text: "Отчет по запуску проверит команда." })).status, 202);
  assert.equal((await request(`/chats/${privateChat}/transcript`, "POST", { title: "Чужая запись", text: line }, stranger)).status, 201);
  const source = await waitForSource(first);
  await waitForSource(second);
  assert.equal(source.audio.hasAudio, false);
  assert.equal(source.audio.transcript.processingReport.audit.status, "unavailable");
  assert.equal((await request(`/chats/${first}`, "GET", undefined, stranger)).status, 404);
  const query = `/archive/search?q=${encodeURIComponent('Отчёты " OR - *')}`;
  const response = await request(query);
  const result = await response.json();
  assert.equal(response.status, 200, result.error);
  assert.equal(result.recordingCount, 2);
  assert.deepEqual(new Set(result.matches.map((match: { chatId: string }) => match.chatId)), new Set([first, second]));
  assert(result.matches.every((match: { segmentIndex: unknown; text: string }) => match.segmentIndex === 0 && match.text.includes("запуску")));
  const edit = `/chats/${first}/segments/0/text`;
  assert.equal((await request(edit, "PATCH", { previousText: line, text: "Открываем тестовый стенд." }, stranger)).status, 404);
  assert.equal((await request(edit, "PATCH", { previousText: line, text: "Открываем тестовый стенд." })).status, 200);
  assert.equal((await request(edit, "PATCH", { previousText: line, text: "Устаревшая правка" })).status, 409);
  assert.equal((await (await request(query)).json()).recordingCount, 1);
  assert.equal((await request(`/chats/${second}`, "DELETE")).status, 200);
  assert.equal((await (await request(query)).json()).recordingCount, 0);
});

test("archive answer links to existing source IDs only", async () => {
  env.OPENROUTER_API_KEY = "mock";
  globalThis.fetch = async (_url, init) => {
    const { sources } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    assert.equal(sources.length, 1);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ points: [
      { text: "Открывают тестовый стенд.", sourceIds: [0, 0] },
      { text: "Вывод с несуществующим источником.", sourceIds: [999] },
    ] }) } }] });
  };
  try {
    const response = await request("/archive/answer", "POST", { question: "Когда откроют стенд?" });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.points, [{ text: "Открывают тестовый стенд.", sourceIds: [0] }]);
    assert.match(result.matches[0].text, /стенд/);
  } finally {
    globalThis.fetch = transport;
    env.OPENROUTER_API_KEY = modelKey;
  }
});

test("sample imports are repeatable and mention scopes never include other recordings or owners", async () => {
  const importSet = async () => (await (await request("/chats/examples","POST",{},"sample-tester")).json()).ids as string[];
  const ids = await importSet();
  assert.equal(ids.length,4);
  assert.deepEqual(await importSet(),ids);
  const result=await request("/archive/dialogs/ask","POST",{
    question:"в какой записи обсуждали актеров дубляжа и в какой про фестивали",ids:[],dialogId:null,lastId:0
  },"sample-tester");
  assert.equal(result.status,200);
  const answer=await result.json();
  assert.deepEqual(answer.entry.points.map((p:any)=>p.sources[0].title),["Как узнают актёров дубляжа","За кулисами фестиваля"]);
  const hits = await conversationSources("sample-tester","голос актёра",[ids[1],ids[2]]);
  assert.deepEqual(new Set(hits.map(hit=>hit.chatId)),new Set([ids[1],ids[2]]));
  assert.deepEqual(await conversationSources(stranger,"голос актёра",[ids[2]]),[]);
  assert.deepEqual(await conversationSources("sample-tester","голос актёра",[ids[2],"missing"]),[]);
  assert.equal((await request("/chats","DELETE",undefined,"sample-tester")).status,200);
});

test("workspace audio mode is local by default and rejects unknown providers and unconfigured Soniox",async()=>{
  const mode=async(value:string)=>(await request("/me/audio-mode","PATCH",{mode:value})).status;
  assert.equal((await (await request("/me")).json()).audioMode,"local");
  assert.equal(await mode("invalid"),400);
  assert.equal(await mode("soniox"),409);
  assert.equal(await mode("local"),200);
  assert.equal((await (await request("/me")).json()).audioMode,"local");
});

test("names require unambiguous self-introductions", () => {
  const row = (speaker:string, text:string)=>({speaker,text,words:[],start:0,end:1});
  const pair=[row("SPEAKER_00","Анна, расскажите о работе."),row("SPEAKER_01","Конечно.")];
  assert.deepEqual(inferSpeakerNames(pair,"Максим и Анна"),{SPEAKER_01:"Анна"});
  assert.deepEqual(inferSpeakerNames(pair,"Новости"),{});
  assert.deepEqual(inferSpeakerNames(pair.slice().reverse(),"Максим и Анна"),{});
  assert.deepEqual(inferSpeakerNames(pair,"Спикер 1: Максим"),{SPEAKER_00:"Максим"});
  const a=row("SPEAKER_00","Всем привет, меня зовут Андрей.");
  assert.deepEqual(inferSpeakerNames([a,row("SPEAKER_01","Привет, Андрей!")]),{SPEAKER_00:"Андрей"});
  assert.deepEqual(inferSpeakerNames([a,row("SPEAKER_01","Меня зовут Андрей.")]),{});
  assert.deepEqual(inferSpeakerNames([a,row("SPEAKER_00","Меня зовут Антон.")]),{});
});

test("worker resumes queued work after restart and does not call interrupted paid jobs automatically", async () => {
  const interrupted = await createChat();
  const queued = await createChat();
  await prisma.processingJob.create({ data: {
    chatId: interrupted, kind: "audio", originalName: "test.wav", status: "running", stage: "analysis",
    transcription: JSON.stringify({ language: "ru", duration: 3, diarized: true, fullText: "Сохранённая реплика", provider: "soniox",
      segments: [{ start: 0, end: 2, text: "Сохранённая реплика", speaker: "SPEAKER_00", words: [] }] }),
    storagePath: "test.wav",
  } });
  await prisma.processingJob.create({ data: { chatId: queued, kind: "text", originalName: "После перезапуска", text: "Очередь восстановлена." } });
  await startProcessingQueue();
  await waitForSource(queued);
  assert.equal((await (await request(`/chats/${interrupted}`)).json()).processingJob.status, "failed");
  assert.equal((await request(`/chats/${interrupted}/processing/retry`, "POST", {}, stranger)).status, 404);
  assert.equal((await request(`/chats/${interrupted}/processing/retry`, "POST", {})).status, 202);
  const restored = await waitForSource(interrupted);
  assert.equal(restored.audio.transcript.segments[0].text, "Сохранённая реплика");
  assert.equal(restored.audio.transcript.processingReport.provider, "soniox");
});

test("chat stores the complete exchange and discards an interrupted provider stream", async () => {
  const id = await createChat();
  env.OPENROUTER_API_KEY = "";
  const imported = await request(`/chats/${id}/transcript`, "POST", { title: "Срок", text: "Сдать отчёт в пятницу." });
  assert.equal(imported.status, 201);
  env.OPENROUTER_API_KEY = "mock";
  globalThis.fetch = async (_url, init) => {
    const messages = JSON.parse(String(init?.body)).messages;
    const question = JSON.parse(messages.at(-1).content).question;
    const delta = 'data: {"choices":[{"delta":{"content":"В пятницу."}}]}\n\n';
    return new Response(question === "Оборванный вопрос" ? delta : delta + "data: [DONE]\n\n");
  };
  try {
    const denied = await request(`/messages/${id}`, "POST", { content: "Когда?" }, stranger);
    assert.equal(denied.status, 404);
    const success = await request(`/messages/${id}`, "POST", { content: "Когда?" });
    assert.match(await success.text(), /event: done/);
    const interrupted = await request(`/messages/${id}`, "POST", { content: "Оборванный вопрос" });
    assert.match(await interrupted.text(), /event: error\ndata: .*Ответ оборвался/);
    const messages = await prisma.message.findMany({ where: { chatId: id } });
    assert.deepEqual(messages.map(({ role, content }) => [role, content]).sort(),
      [["assistant", "В пятницу."], ["user", "Когда?"]]);
  } finally {
    globalThis.fetch = transport;
    env.OPENROUTER_API_KEY = modelKey;
  }
});

test("bounded chat context retains relevant late timecodes", () => {
  const segments = Array.from({ length: 90 }, (_, index) => ({
    start: index * 22, end: index * 22 + 8, text: "Разговор о погоде. ".repeat(40), words: [],
  }));
  segments[74].text = "Маяк включат в девять часов.";
  const context = selectChatContext(segments, "Когда включат маяк?");
  assert.equal(context.complete, false);
  assert(context.segments.some((segment) => segment.start === 1628 && segment.text === "Маяк включат в девять часов."));
  assert(context.segments.reduce((size, segment) => size + segment.text.length + 20, 0) <= 24_000);
});

test("dialog migration is idempotent and only its owner can read and modify it", async () => {
  const account="dialog-migration-owner";
  const root="/archive/dialogs";
  const payload=[{question:"Кто говорил?",ids:[],points:[]}];
  const send=()=>request(root+"/import","POST",payload,account);
  const {id}=await (await send()).json();
  assert.ok(id);
  assert.equal((await (await send()).json()).id,id);
  const path=root+"/"+id;
  for(const method of ["GET","DELETE","PATCH"]) {
    assert.equal((await request(path,method,method==="PATCH"?{title:"Чужой"}:undefined,stranger)).status,404);
  }
  assert.equal((await request(path,"PATCH",{title:"План",pinned:true},account)).status,200);
  const saved=await (await request(path,"GET",undefined,account)).json();
  assert.equal(saved.title,"План");
  assert.equal(saved.pinned,true);
  assert.equal(saved.entries.length,1);
  assert.equal((await request(path,"DELETE",undefined,account)).status,200);
  assert.equal(await prisma.dialogEntry.count({where:{dialogId:id}}),0);
});

test("dialog answers retain sources, isolate history and reject stale tabs without calling the model", async () => {
  const account="dialog-answer-owner";
  const root="/archive/dialogs";
  const {ids}=await (await request("/chats/examples","POST",{},account)).json();
  const scope=[ids[3],ids[2]];
  const ask=(dialogId:string|null,lastId:number,selected=scope)=>request(root+"/ask","POST",{
    question:"Что говорят о пробах?",dialogId,lastId,ids:selected
  },account);
  const contexts:string[][]=[];
  let attempts=0;
  env.OPENROUTER_API_KEY="mock";
  globalThis.fetch=async (_url, init)=>{
    const body=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    if(!attempts++)return Response.json({choices:[{message:{content:'{"points":['}}]});
    contexts.push(body.previousConversationForContextOnly);
    return Response.json({choices:[{message:{content:JSON.stringify({points:[{text:"Обсуждали пробы.",sourceIds:[0]}]})}}]});
  };
  try{
    const first=await (await ask(null,0)).json();
    assert.equal(attempts,2);
    assert.deepEqual(first.entry.ids,scope);
    assert.ok(scope.includes(first.entry.points[0].sources[0].chatId));
    const second=await (await ask(first.dialogId,first.entry.id)).json();
    assert.equal((await ask(first.dialogId,first.entry.id)).status,409);
    assert.equal((await ask(first.dialogId,second.entry.id,[ids[0]])).status,200);
    assert.deepEqual(contexts.map(h=>h.length),[0,1,0]);
    const search=root+"?q="+encodeURIComponent("ОБСУЖДАЛИ");
    const hits=await (await request(search,"GET",undefined,account)).json();
    assert.equal(hits[0].excerpt,"Обсуждали пробы.");
    assert.deepEqual(await (await request(search,"GET",undefined,stranger)).json(),[]);
    assert.equal((await request("/workspace/verify","POST",{id:account},account)).status,200);
    assert.equal((await request("/workspace/verify","POST",{id:"missing-workspace-407"},account)).status,404);
    assert.equal((await request("/chats","DELETE",undefined,account)).status,200);
    assert.equal(await prisma.dialog.count({where:{userId:account}}),0);
    assert.equal(await prisma.dialogEntry.count({where:{dialogId:first.dialogId}}),0);
  }finally{globalThis.fetch=transport;env.OPENROUTER_API_KEY=modelKey;}
});

test("repeat uses saved audio, keeps YouTube time links and does not replace the original", async () => {
  const id = await createChat();
  const oldUpload = env.UPLOAD_DIR, oldUrl = env.LOCAL_ML_URL;
  const root = path.resolve("prisma",path.dirname(env.DATABASE_URL.replace(/^file:/,"")),"repeat");
  const input = path.join(root,"test.m4a");
  let calls=0;
  let release!:()=>void;
  const wait = new Promise<void>(resolve=>{release=resolve;});
  const local=express();
  local.post("/transcribe",express.raw({type:()=>true}),async(req,res)=>{
    calls++;
    await wait;
    if(!req.body.includes("source-sound"))return res.sendStatus(400);
    res.json({language:"ru",duration:4,diarized:true,fullText:"Новая версия",segments:[
      {text:"Новая версия",start:0,end:4,speaker:"SPEAKER_00",words:[]}
    ]});
  });
  const mock=local.listen(0,"127.0.0.1");
  try {
    await once(mock,"listening");
    const address=mock.address();
    if(!address||typeof address==="string")throw new Error("Missing test server address");
    env.LOCAL_ML_URL="http://127.0.0.1:"+address.port;
    env.UPLOAD_DIR=root;
    await mkdir(root,{recursive:true});
    const audio=await prisma.audio.create({data:{
      userId:owner,originalName:"test.m4a",storagePath:input,durationSec:4,
      transcript:{create:{fullText:"Старый текст",segments:"[]",processingReport:JSON.stringify({youtubeId:"ac7KhViaVqc"})}}
    }});
    await prisma.chat.update({where:{id},data:{audioId:audio.id,title:"Беседа"}});
    const repeat=(provider="local",user=owner)=>request("/chats/"+id+"/recognize","POST",{provider},user);
    assert.equal((await repeat("local",stranger)).status,404);
    assert.equal((await repeat("soniox")).status,409);
    assert.equal((await request("/chats/"+id+"/recognize","POST",{provider:"local",language:"invalid"})).status,400);
    assert.equal((await repeat()).status,409);
    await writeFile(input,"source-sound");
    const first=await repeat();
    assert.equal(first.status,202);
    const copy=(await first.json()).id;
    assert.notEqual(copy,id);
    assert.equal((await (await repeat()).json()).id,copy);
    release();
    const result=await waitForSource(copy);
    assert.equal(calls,1);
    assert.equal(result.audio.transcript.segments[0].text,"Новая версия");
    assert.equal(result.audio.transcript.processingReport.youtubeId,"ac7KhViaVqc");
    assert.equal((await request("/chats/"+copy,"DELETE")).status,200);
    await access(input);
    assert.equal((await prisma.transcript.findUniqueOrThrow({where:{audioId:audio.id}})).fullText,"Старый текст");
  } finally {
    release();
    mock.close();
    env.LOCAL_ML_URL=oldUrl;
    env.UPLOAD_DIR=oldUpload;
  }
});

test("monologue combines voices and restores segment and word labels without touching timings",async()=>{
  const account="test-monologue";
  const {ids}=await (await request("/chats/examples","POST",{},account)).json();
  const endpoint="/chats/"+ids[0];
  const read=async()=> (await (await request(endpoint,"GET",undefined,account)).json()).audio;
  const set=(enabled:boolean,user=account)=>request(endpoint+"/monologue","PATCH",{enabled},user);
  const original=await read();
  assert.equal((await set(true,stranger)).status,404);
  assert.equal((await set(true)).status,200);
  assert.equal((await set(true)).status,200);
  const merged=await read();
  assert.equal(merged.analysis.speakers.length,1);
  assert.ok(merged.transcript.segments.every((s:any)=>s.speaker==="SPEAKER_00"&&s.words.every((w:any)=>w.speaker===s.speaker)));
  assert.equal((await set(false)).status,200);
  const restored=await read();
  assert.deepEqual(restored.transcript.segments,original.transcript.segments);
  assert.deepEqual(restored.speakerLabels,original.speakerLabels);
});

test("bulk removal clears only the current workspace and removes managed audio", async () => {
  const account = "workflow-removal-owner";
  const id = await createChat(account);
  const otherId = await createChat(stranger);
  const oldUploadDir = env.UPLOAD_DIR;
  const dbFile = env.DATABASE_URL.replace(/^file:/, "");
  const root = path.resolve("prisma", path.dirname(dbFile), "uploads");
  env.UPLOAD_DIR = root;
  try {
    await mkdir(root, { recursive: true });
    const audioPath = path.join(root, "sample.wav");
    await writeFile(audioPath, "audio");
    const audio = await prisma.audio.create({
      data: { userId: account, originalName: "sample.wav", storagePath: audioPath, durationSec: 1 },
    });
    await prisma.chat.update({ where: { id }, data: { audioId: audio.id } });
    const response = await request("/chats", "DELETE", undefined, account);
    assert.equal(response.status, 200);
    assert.equal((await request(`/chats/${id}`, "GET", undefined, account)).status, 404);
    assert.equal((await request(`/chats/${otherId}`, "GET", undefined, stranger)).status, 200);
    await assert.rejects(access(audioPath), { code: "ENOENT" });
  } finally {
    env.UPLOAD_DIR = oldUploadDir;
  }
});
