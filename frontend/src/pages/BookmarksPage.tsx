import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { Bookmark, FileText, Play, Search } from "lucide-react";
import { api, type ArchiveMatch } from "../lib/client";
import { formatTime } from "../lib/format";

type Mark = ArchiveMatch & {note:string};
export default function BookmarksPage(){
  const [marks,setMarks]=useState<Mark[]>([]);
  const [query,setQuery]=useState("");
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState(false);
  async function load(){
    setBusy(true);
    try{
      const {data}=await api.get<Mark[]>("/chats/bookmarks");
      setMarks(data);setError(false);
    }catch{setError(true);}
    finally{setBusy(false);}
  }
  useEffect(()=>{
    void load();
    window.addEventListener("audiochat:records-changed",load);
    return ()=>window.removeEventListener("audiochat:records-changed",load);
  },[]);
  const normalize=(text:string)=>text.toLowerCase().replaceAll("ё","е").trim();
  const results=marks.filter(m=>normalize([m.title,m.speaker,m.text,m.note].join(" ")).includes(normalize(query)));
  return <div className="page-scroll"><div className="workspace-page dialog-library">
    <header className="section-line"><h1>Закладки</h1><Link to="/archive">К записям</Link></header>
    <div className="relative mb-5">
      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"/>
      <input type="search" className="workspace-input pl-9 w-full" aria-label="Поиск по закладкам" placeholder="Поиск по заметкам, репликам и участникам" value={query} onChange={e=>setQuery(e.target.value)}/>
    </div>
    {busy?<p role="status">Загружаем закладки…</p>:error?<button className="workspace-secondary" onClick={load}>Повторить загрузку</button>:
      !results.length?<div className="empty-dialogs"><Bookmark size={26}/><strong>{query?"Ничего не найдено":"Сохраняйте важные реплики"}</strong>
        {query?<button onClick={()=>setQuery("")}>Сбросить поиск</button>:<p className="workspace-muted text-sm">В транскрипте нажмите значок закладки рядом с таймкодом и добавьте заметку.</p>}
      </div>:results.map(mark=><Link className="saved-mark" key={mark.chatId+":"+mark.segmentIndex} to={"/chats/"+mark.chatId+"?segment="+mark.segmentIndex}>
        <div><strong>{mark.title}</strong><span>{mark.hasAudio?<><Play size={12}/>{formatTime(mark.start)}</>:<><FileText size={13}/>№ {mark.segmentIndex+1}</>}</span></div>
        <p>{mark.speaker&&<b>{mark.speaker} · </b>}{mark.text}</p>
        {mark.note&&<div className="note-preview"><Bookmark size={14}/>{mark.note}</div>}
      </Link>)}
  </div></div>;
}
