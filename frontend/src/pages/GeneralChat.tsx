import { readableSpeakers } from "../lib/format";
import { useState, useRef, useEffect } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowUp, ArrowUpRight, AtSign, AudioLines, Check, ChevronRight, Clock3, Copy, FileText, GitCompare, ListChecks, Loader2, Play, Plus, History, Sparkles, Square, X } from "lucide-react";
import { api, apiError, notifyRecordsChanged, type Chat } from "../lib/client";
import { formatTime } from "../lib/format";
import { Cover, SoundArt } from "../components/SoundArt";

import { endpoint, localDate, migrateHistory, type Entry, type Dialog } from "../lib/dialogs";

const prompts=[
  [ListChecks,"Краткая сводка","Кратко перескажи основные темы каждой записи."],
  [GitCompare,"Сравнить записи","Сравни записи. Что в них общего и в чём различия?"],
  [Sparkles,"Главные мысли","Выдели главные мысли собеседников и приведи примеры."],
] as const;
export default function GeneralChat(){
  const {dialogId}=useParams();
  const location=useLocation();
  const threadKey=dialogId?(location.state?.threadKey??dialogId):location.key;
  return <Conversation key={threadKey} dialogId={dialogId} threadKey={threadKey}/>;
}
function Conversation({dialogId,threadKey}:{dialogId?:string;threadKey:string}){
  const navigate=useNavigate();
  const [dialog,setDialog]=useState<Dialog|null>(null);
  const [recent,setRecent]=useState<Dialog[]>([]);
  const [reading,setReading]=useState(true);
  const [historyError,setHistoryError]=useState("");
  useEffect(()=>{
    if(dialogId&&dialogId===dialog?.id)return;
    let live=true;
    async function init(){
      try{
        await migrateHistory().catch(()=>{if(live)setHistoryError("Не удалось перенести старые сообщения. Копия осталась в браузере.");});
        if(dialogId){
          const {data}=await api.get<Dialog & {entries:Entry[]}>(endpoint+"/"+dialogId);
          if(!live)return;
          setDialog(data);setHistory(data.entries);setSelected(data.entries.at(-1)?.ids??[]);
        }else{
          const {data}=await api.get<Dialog[]>(endpoint);
          if(live)setRecent(data.slice(0,3));
        }
      }catch(e){if(live)setHistoryError(apiError(e,"Не удалось открыть историю."));}
      finally{if(live)setReading(false);}
    }
    void init();
    return ()=>{live=false;};
  },[dialogId]);
  useEffect(()=>{
    if(dialogId)return;
    const refresh=()=>api.get<Dialog[]>(endpoint).then(r=>setRecent(r.data.slice(0,3))).catch(()=>{});
    window.addEventListener("audiochat:dialogs-changed",refresh);
    return ()=>window.removeEventListener("audiochat:dialogs-changed",refresh);
  },[dialogId]);
  const [chats,setChats]=useState<Chat[]>([]);
  const [loaded,setLoaded]=useState(false);
  const [refreshJobs,setRefreshJobs]=useState(false);
  const [history,setHistory]=useState<Entry[]>([]);
  const [selected,setSelected]=useState<string[]>([]);
  const [draft,setDraft]=useState("");
  const [pending,setPending]=useState("");
  const [error,setError]=useState("");
  const [adding,setAdding]=useState(false);
  const [cursor,setCursor]=useState(0);
  const [active,setActive]=useState(0);
  const [dismissed,setDismissed]=useState(false);
  const [copied,setCopied]=useState(-1);
  const input=useRef<HTMLTextAreaElement>(null);
  const abort=useRef<AbortController|null>(null);
  const bottom=useRef<HTMLDivElement>(null);
  const reduced=useReducedMotion();
  const transition={duration:reduced?0:.26};
  const match=dismissed?null:draft.slice(0,cursor).match(/(?:^|\s)@([^@\n]*)$/);
  const normalize=(s:string)=>s.toLowerCase().replaceAll("ё","е");
  const options=chats.filter(c=>!selected.includes(c.id) && normalize(c.title).includes(normalize(match?.[1]??"")));
  const started=!!(history.length||pending);
  const title=(id:string)=>chats.find(c=>c.id===id)?.title;
  async function load(){
    try{
      const {data}=await api.get<Chat[]>("/chats");
      setRefreshJobs(data.some(c=>["queued","running"].includes(c.processingJob?.status??"")));
      setError(e=>e==="Не удалось загрузить список записей."?"":e);
      const records=data.filter(c=>c.audioId);
      setChats(records);setLoaded(true);
    }catch{setError("Не удалось загрузить список записей.");}
  }
  useEffect(()=>{
    void load();
    window.addEventListener("audiochat:records-changed",load);
    window.addEventListener("focus",load);
    return ()=>{window.removeEventListener("audiochat:records-changed",load);window.removeEventListener("focus",load);abort.current?.abort();};
  },[]);
  useEffect(()=>{
    if(!refreshJobs)return;
    const timer=window.setInterval(load,3500);
    return ()=>window.clearInterval(timer);
  },[refreshJobs]);
  useEffect(()=>{
    bottom.current?.scrollIntoView({block:"end",behavior:reduced?"instant":"smooth"});
  },[history,pending,loaded]);
  async function examples(){
    setAdding(true);setError("");
    try{await api.post("/chats/examples");notifyRecordsChanged();}
    catch{setError("Не удалось добавить примеры. Проверьте подключение к серверу.");}
    finally{setAdding(false);}
  }
  function focus(value:string,pos=value.length){
    setDraft(value);setCursor(pos);setDismissed(false);setActive(0);
    requestAnimationFrame(()=>{input.current?.focus();input.current?.setSelectionRange(pos,pos);});
  }
  function choose(id:string){
    if(selected.length>=8){setError("Можно выбрать до восьми записей.");return;}
    setSelected([...selected,id]);setError("");
    if(match){const at=cursor-match[1].length-1;focus(draft.slice(0,at)+draft.slice(cursor),at);}
    else input.current?.focus();
  }
  async function send(){
    const question=draft.trim();
    if(question.length<2||pending)return;
    if(!chats.length){setError("Сначала добавьте запись или загрузите примеры.");return;}
    const controller=new AbortController();abort.current=controller;
    setError("");setDismissed(true);setPending(question);setDraft("");setCursor(0);
    try{
      const {data}=await api.post<{dialogId:string;entry:Entry}>(endpoint+"/ask",{
        question,ids:selected,dialogId:dialogId??null,lastId:history.at(-1)?.id??0
      },{signal:controller.signal,timeout:120000});
      if(!dialogId){
        setDialog({id:data.dialogId,title:question.slice(0,80),updatedAt:data.entry.createdAt,pinned:false,_count:{entries:1}});
        navigate("/dialogs/"+data.dialogId,{replace:true,state:{threadKey}});
      }
      setHistory(h=>[...h,data.entry]);
      window.dispatchEvent(new Event("audiochat:dialogs-changed"));
    }catch(e){if(!controller.signal.aborted)setError(apiError(e,"Не удалось получить ответ. Попробуйте ещё раз."));setDraft(question);}
    finally{setPending("");abort.current=null;}
  }
  if(dialogId&&reading)return <p className="workspace-page workspace-muted" role="status">Открываем диалог…</p>;
  if(dialogId&&!dialog)return <div className="workspace-page"><p role="alert">{historyError}</p><Link className="sample-button" to="/dialogs">К истории чатов</Link></div>;
  return <div className={"general page-scroll"+(started?" discussing":"")}>
    <div className="conversation">
      <AnimatePresence mode="popLayout">
      {!started && <motion.div key="intro" exit={{opacity:0,y:reduced?0:-20}} initial={{opacity:0,y:8}} animate={{opacity:1,y:0}} transition={transition} className="intro">
        <SoundArt/>
        <h1>Что найти в записях?</h1>
        <p>Спросите обо всех разговорах или выберите запись через <b>@</b></p>
      </motion.div>}
      </AnimatePresence>
      {started && <motion.section className="thread" initial={reduced?false:{opacity:0,y:24}} animate={{opacity:1,y:0}} transition={{duration:reduced?0:.38,delay:reduced?0:.1,ease:"easeOut"}}>
        <div className="dialog-toolbar">
          <Link to="/dialogs" aria-label="История чатов" title="История чатов"><History size={17}/></Link>
          <strong>{dialog?.title??"Новый чат"}</strong>
          {!pending&&<Link to="/"><Plus size={16}/>Новый чат</Link>}
        </div>
        {history.map((item,i)=><motion.article initial={{opacity:0,y:8}} animate={{opacity:1,y:0}} transition={transition} key={item.id}>
          <div className="question">{item.ids.map(id=><small key={id}>@{title(id)??"Запись недоступна"} </small>)}{item.question}</div>
          <div className="echo-response"><AudioLines size={18}/>Эхо <time>{localDate(item.createdAt)}</time>
            {!!item.points.length&&<button aria-label="Скопировать ответ" onClick={async()=>{try{await navigator.clipboard.writeText(item.points.map(p=>readableSpeakers(p.text)).join("\n"));setCopied(i);setTimeout(()=>setCopied(-1),1500);}catch{setError("Нет доступа к буферу обмена.");}}}>{copied===i?<Check size={16}/>:<Copy size={16}/>}</button>}
          </div>
          {!item.points.length&&<p>В найденных фрагментах нет подтверждённого ответа. Попробуйте уточнить вопрос или выбрать другую запись.</p>}
          {item.points.map((p,j)=><div className="answer-block" key={j}><p>{readableSpeakers(p.text)}</p>
            <References sources={p.sources} loaded={loaded} title={title} answer={p.text}/>
          </div>)}
        </motion.article>)}
        {pending&&<><div className="question">{pending}</div><div role="status" className="echo-response"><Loader2 className="animate-spin" size={17}/>Ищу подтверждения в записях…</div></>}
        <div ref={bottom}/>
      </motion.section>}
      <motion.div layout={reduced?false:"position"} layoutDependency={started} transition={{layout:{duration:.54,ease:[.35,.04,.22,1]}}} className="question-area">
        {historyError&&<p className="workspace-error">{historyError} <Link to="/dialogs">История чатов</Link></p>}
        {error&&<p role="alert" className="workspace-error mb-2">{error} {!loaded&&<button className="underline" onClick={()=>void load()}>Повторить</button>}</p>}
        <div className="ask-box" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setDismissed(true);}}>
          <AnimatePresence>{match&&<motion.div role="listbox" aria-label="Упомянуть запись" className="mentions" initial={{opacity:0,y:6}} animate={{opacity:1,y:0}} exit={{opacity:0,y:5}} transition={transition}>
            <strong>Выберите запись</strong>
            {options.map((c,i)=><button type="button" role="option" aria-selected={active===i} id={"mention-"+i} key={c.id} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(c.id)}><AudioLines size={16}/><span>{c.title}</span><small>{c.audio?.hasAudio?formatTime(c.audio.durationSec):"Текст"}</small></button>)}
            {!options.length&&<p>Нет подходящих записей</p>}
          </motion.div>}</AnimatePresence>
          {!!selected.length&&<div className="chosen">{selected.map(id=><button key={id} disabled={!!pending} onClick={()=>setSelected(selected.filter(x=>x!==id))}>@{title(id)??"Уберите удалённую запись"} <X size={14}/></button>)}</div>}
          <textarea ref={input} value={draft} maxLength={1500} rows={2} placeholder="Задайте вопрос по записям…" aria-label="Вопрос по записям" disabled={!!pending}
            onChange={e=>{setDraft(e.target.value);setCursor(e.target.selectionStart);setActive(0);setDismissed(false);}}
            onFocus={()=>setDismissed(false)} onSelect={e=>setCursor(e.currentTarget.selectionStart)}
            onKeyDown={e=>{
              if(e.nativeEvent.isComposing)return;
              if(match&&e.key==="Escape"){setDismissed(true);return;}
              if(match&&options.length&&["ArrowUp","ArrowDown"].includes(e.key)){e.preventDefault();const i=(active+(e.key==="ArrowUp"?-1:1)+options.length)%options.length;setActive(i);document.getElementById("mention-"+i)?.scrollIntoView({block:"nearest"});return;}
              if(match&&options[active]&&["Enter","Tab"].includes(e.key)){e.preventDefault();choose(options[active].id);return;}
              if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();if(match)setError("Выберите запись из списка или уберите @.");else void send();}
            }}/>
          <div className="ask-actions">
            <button disabled={!!pending} onClick={()=>{if(match){setDismissed(true);return;}const before=draft.slice(0,cursor);const prefix=before+(/\S$/.test(before)?" @":"@");focus(prefix+draft.slice(cursor),prefix.length);}}><AtSign size={17}/>{selected.length?"Ещё запись":"Выбрать запись"}</button>
            <button className="submit-ask" aria-label={pending?"Остановить":"Отправить"} disabled={!pending&&(draft.trim().length<2||!!match)} onClick={()=>pending?abort.current?.abort():void send()}>{pending?<Square size={15}/>:<ArrowUp size={21}/>}</button>
          </div>
        </div>
        {!started&&<div className="prompt-list">{prompts.map(([Icon,label,q])=><button key={label} onClick={()=>focus(q)}><Icon size={15}/>{label}</button>)}</div>}
      </motion.div>
      {!started&&recent.length>0&&<section className="resume">
        <div className="section-line"><h2>Продолжить разговор</h2><Link to="/dialogs">История <ChevronRight size={15}/></Link></div>
        {recent.map(row=><Link className="resume-link" key={row.id} to={"/dialogs/"+row.id}><History size={15}/><span>{row.title}</span><small>{localDate(row.updatedAt)}</small></Link>)}
      </section>}
      {!started&&loaded&&<section className="recent">
        <div className="section-line"><h2>{chats.length?"Последние записи":"Начните с примеров"}</h2>
          {!!chats.length&&<Link to="/archive">Все записи <ChevronRight size={15}/></Link>}</div>
        {chats.length?<div className="cover-grid">{chats.slice(0,3).map((chat,i)=><Link className="record-cover" key={chat.id} to={"/chats/"+chat.id}>
          <div className="cover-box"><Cover index={i}/><span>{chat.audio?.hasAudio?<AudioLines size={19}/>:<FileText size={18}/>}</span><ArrowUpRight size={17}/></div>
          <strong title={chat.title}>{chat.title}</strong><small><Clock3 size={12}/>{chat.audio?.hasAudio?formatTime(chat.audio.durationSec):"Текст"} · {new Date(chat.createdAt).toLocaleDateString("ru-RU",{day:"numeric",month:"short"})}</small>
        </Link>)}</div>:<p className="workspace-muted">Четыре фрагмента русских подкастов с аудио и расшифровкой.</p>}
        {!["Как узнают актёров дубляжа","Пробы на роль Человека-паука","За кулисами фестиваля","Числа и характер"].every(t=>chats.some(c=>c.title===t))&&<button className="sample-button" disabled={adding} onClick={examples}><Plus size={16}/>{adding?"Добавляем…":"Добавить примеры"}</button>}
      </section>}
    </div>
  </div>;
}


function References({sources,loaded,title,answer}:{
  sources:Entry["points"][number]["sources"];loaded:boolean;title:(id:string)=>string|undefined;answer:string;
}){
  const [expandedId,setExpandedId]=useState("");
  const groups=new Map<string,typeof sources>();
  for(const source of sources){
    const rows=groups.get(source.chatId)??[];
    if(!rows.some(r=>r.segmentIndex===source.segmentIndex))rows.push(source);
    groups.set(source.chatId,rows);
  }
  return <div className="sources">
    {[...groups].map(([id,rows])=>{
      const name=title(id)??rows[0].title;
      if(loaded&&!title(id))return <small key={id} className="workspace-muted">Источник удалён</small>;
      const expanded=expandedId===id;
      const visible=[...(expanded?rows:rows.slice(0,2))].sort((a,b)=>a.segmentIndex-b.segmentIndex);
      return <div key={id} className="references">
        {rows[0].hasAudio?<Play size={11}/>:<FileText size={13}/>}
        {(groups.size>1||!answer.includes(name))&&<span title={name}>{name}</span>}
        {visible.map(r=>{
          const label=r.hasAudio?formatTime(r.start):"№"+(r.segmentIndex+1);
          return <Link key={r.segmentIndex} aria-label={name+" · "+label} title={r.text} to={"/chats/"+id+"?segment="+r.segmentIndex}>{label}</Link>;
        })}
        {rows.length>2&&<button aria-expanded={expanded} onClick={()=>setExpandedId(expanded?"":id)}>{expanded?"Свернуть":"Ещё "+(rows.length-2)}</button>}
      </div>;
    })}
  </div>;
}
