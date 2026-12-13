import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { MessageSquare, PenLine, Pin, PinOff, Plus, Search, Trash2, Check, X } from "lucide-react";
import { api, apiError } from "../lib/client";
import { endpoint, localDate, migrateHistory, type Dialog } from "../lib/dialogs";

export default function DialogsPage(){
  const [rows,setRows]=useState<Dialog[]>([]);
  const [filter,setFilter]=useState("");
  const [editing,setEditing]=useState("");
  const [title,setTitle]=useState("");
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState("");
  async function load(signal?:AbortSignal){
    setBusy(true);
    setError("");
    try {
      await migrateHistory().catch(()=>setError("Старые сообщения пока остались в браузере. Повторите перенос."));
      const {data}=await api.get<Dialog[]>(endpoint,{params:{q:filter.trim()},signal});
      setRows(data);
    } catch(e){if(!signal?.aborted)setError(apiError(e,"Не удалось получить историю."));}
    finally{if(!signal?.aborted)setBusy(false);}
  }
  useEffect(()=>{
    const controller=new AbortController();
    const refresh=()=>void load(controller.signal);
    window.addEventListener("audiochat:dialogs-changed",refresh);
    const timer=window.setTimeout(()=>void load(controller.signal),filter?200:0);
    return ()=>{window.removeEventListener("audiochat:dialogs-changed",refresh);window.clearTimeout(timer);controller.abort();};
  },[filter]);
  async function change(row:Dialog, patch?:Partial<Pick<Dialog,"title"|"pinned">>){
    if (!patch && !confirm("Удалить диалог «"+row.title+"» вместе с ответами? Аудиозаписи сохранятся.")) return;
    setBusy(true);
    try {
      if(patch) await api.patch(endpoint+"/"+row.id,patch);
      else await api.delete(endpoint+"/"+row.id);
      setEditing("");
      window.dispatchEvent(new Event("audiochat:dialogs-changed"));
    } catch(e){setError(apiError(e,"Изменение не сохранено."));setBusy(false);}
  }
  const visible=rows;
  return <div className="page-scroll"><div className="workspace-page dialog-library">
    <header className="section-line"><h1>История чатов</h1>
      <Link to="/" className="workspace-primary"><Plus size={16}/>Новый чат</Link>
    </header>
    <div className="relative mb-5">
      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"/>
      <input className="workspace-input pl-9 w-full" type="search" aria-label="Найти диалог" placeholder="Поиск по названиям, вопросам и ответам" maxLength={120} value={filter} onChange={e=>setFilter(e.target.value)}/>
    </div>
    {error && <p className="workspace-error" role="alert">{error} <button className="underline" onClick={()=>void load()}>Повторить</button></p>}
    {busy && !rows.length && <p role="status">Загружаем историю…</p>}
    {!busy && !visible.length && !error && <div className="empty-dialogs">
      <MessageSquare size={28}/><strong>{filter?"Ничего не найдено":"Здесь появятся ваши диалоги"}</strong>
      {filter?<button onClick={()=>setFilter("")}>Сбросить поиск</button>:<Link to="/">Задать первый вопрос</Link>}
    </div>}
    {visible.map(row=><article key={row.id} className="saved-dialog">
      <span className="dialog-symbol">{row.pinned?<Pin size={18}/>:<MessageSquare size={18}/>}</span>
      {editing===row.id?<form className="dialog-edit" onSubmit={e=>{e.preventDefault();void change(row,{title:title.trim()});}}>
        <input aria-label="Название диалога" className="workspace-input" autoFocus maxLength={100} value={title} onChange={e=>setTitle(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")setEditing("");}}/>
        <button className="workspace-icon-button" disabled={busy||!title.trim()} aria-label="Сохранить название"><Check size={17}/></button>
        <button className="workspace-icon-button" type="button" aria-label="Отменить" onClick={()=>setEditing("")}><X size={17}/></button>
      </form>:<>
        <Link to={"/dialogs/"+row.id}><strong>{row.title}</strong>{row.excerpt&&<p className="text-sm break-words my-1">{row.excerpt}</p>}<small>{localDate(row.updatedAt)} · Вопросов: {row._count.entries}</small></Link>
        <div className="dialog-actions">
          <button disabled={busy} className="workspace-icon-button" title={row.pinned?"Открепить":"Закрепить"} onClick={()=>void change(row,{pinned:!row.pinned})}>{row.pinned?<PinOff size={16}/>:<Pin size={16}/>}</button>
          <button disabled={busy} className="workspace-icon-button" title="Переименовать" onClick={()=>{setEditing(row.id);setTitle(row.title);}}><PenLine size={16}/></button>
          <button disabled={busy} className="workspace-icon-button danger-action" title="Удалить диалог" onClick={()=>void change(row)}><Trash2 size={16}/></button>
        </div>
      </>}
    </article>)}
  </div></div>;
}
