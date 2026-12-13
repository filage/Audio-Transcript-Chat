import { useEffect, useState } from "react";
import { Link, NavLink, useLocation, useMatch, useNavigate } from "react-router-dom";
import { MessagesSquare, FileText, AudioLines, BarChart3, Settings2, Trash2, Search, Moon, Sun, Library } from "lucide-react";
import { formatTime } from "../lib/format";
import { endpoint, type Dialog } from "../lib/dialogs";
import { Bookmark, Pin, PinOff, MoreHorizontal, ChevronDown, MessageSquare } from "lucide-react";
import { api, apiError, type Chat } from "../lib/client";

type MenuItem={id:string;title:string;pinned?:boolean};

export default function Sidebar({ open, theme, onToggleTheme }: { open: boolean; theme: "dark" | "light"; onToggleTheme: () => void }) {
  const [dialogs,setDialogs]=useState<Dialog[]>([]);
  const [folded,setFolded]=useState({dialogs:false,records:false});
  const [saving,setSaving]=useState(false);
  const location=useLocation();
  const [chats, setChats] = useState<Chat[]>([]);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const chatId = useMatch("/chats/:chatId")?.params.chatId;
  const [error, setError] = useState("");
  const hasJobs = chats.some(({ processingJob }) => processingJob?.status === "queued" || processingJob?.status === "running");

  async function pin(item:{id:string;pinned?:boolean},record:boolean){
    setSaving(true);
    try{
      await api.patch(record?"/chats/"+item.id+"/pin":endpoint+"/"+item.id,{pinned:!item.pinned});
      window.dispatchEvent(new Event(record?"audiochat:records-changed":"audiochat:dialogs-changed"));
    }catch(cause){setError(apiError(cause,"Не удалось изменить закрепление."));}
    finally{setSaving(false);}
  }
  const [menu,setMenu]=useState<{item:MenuItem;record:boolean;top:number;left:number;trigger:HTMLButtonElement}|null>(null);
  useEffect(()=>{
    if(!menu)return;
    const close=()=>setMenu(null);
    const outside=(e:Event)=>{if(!(e.target as HTMLElement)?.closest?.(".side-actions,.more-trigger"))close();};
    const escape=(e:KeyboardEvent)=>{if(e.key==="Escape"){close();menu.trigger.focus();}};
    document.addEventListener("pointerdown",outside);
    document.addEventListener("focusin",outside);
    document.addEventListener("keydown",escape);
    window.addEventListener("resize",close);
    return ()=>{
      document.removeEventListener("pointerdown",outside);
      document.removeEventListener("focusin",outside);
      document.removeEventListener("keydown",escape);
      window.removeEventListener("resize",close);
    };
  },[menu]);
  useEffect(()=>setMenu(null),[location.key,open]);
  function actions(item:MenuItem,record:boolean){
    const expanded=menu?.item.id===item.id && menu.record===record;
    return <>
      {item.pinned&&<Pin className="pin-status" size={13} fill="currentColor" aria-label="Закреплено"/>}
      <button className="more-trigger" type="button" disabled={saving} aria-expanded={expanded}
        aria-label={(record?"Действия с записью ":"Действия с чатом ")+item.title} onClick={e=>{
          const trigger=e.currentTarget;
          const box=trigger.getBoundingClientRect();
          setMenu(expanded?null:{item,record,trigger,left:Math.max(6,box.right-182),top:box.bottom+112>innerHeight?box.top-108:box.bottom+3});
        }}><MoreHorizontal size={17}/></button>
    </>;
  }
  useEffect(()=>{
    let live=true;
    const refresh=()=>api.get<Dialog[]>(endpoint).then(r=>{if(live)setDialogs(r.data);}).catch(()=>{if(live)setError("История чатов недоступна.");});
    void refresh();
    window.addEventListener("audiochat:dialogs-changed",refresh);
    window.addEventListener("focus",refresh);
    return ()=>{live=false;window.removeEventListener("audiochat:dialogs-changed",refresh);window.removeEventListener("focus",refresh);};
  },[location.pathname]);

  async function load() {
    try {
      const { data } = await api.get<Chat[]>("/chats");
      setChats(data);
      setError("");
    } catch {
      setError("Записи недоступны.");
    }
  }

  useEffect(() => {
    void load();
    const refresh = () => void load();
    window.addEventListener("audiochat:records-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("audiochat:records-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  useEffect(() => {
    if (!hasJobs) return;
    const timer = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(timer);
  }, [hasJobs]);

  async function remove(item:MenuItem,record:boolean){
    const prompt=record?"Удалить запись «"+item.title+"» вместе с сообщениями и закладками?":"Удалить чат «"+item.title+"» и его историю? Записи сохранятся.";
    if(!confirm(prompt))return;
    setSaving(true);
    try{
      await api.delete((record?"/chats":endpoint)+"/"+item.id);
      if(record?chatId===item.id:location.pathname==="/dialogs/"+item.id)navigate("/",{replace:true});
      window.dispatchEvent(new Event(record?"audiochat:records-changed":"audiochat:dialogs-changed"));
    }catch(cause){setError(apiError(cause,"Не удалось удалить. Попробуйте ещё раз."));}
    finally{setSaving(false);}
  }

  const found=dialogs.filter(d=>d.title.toLowerCase().replaceAll("ё","е").includes(query.trim().toLowerCase().replaceAll("ё","е")));
  const filtered = chats.slice().sort((a,b)=>Number(b.pinned)-Number(a.pinned)).filter((c) =>
    (c.title + " " + (c.processingJob?.originalName ?? "")).toLowerCase().replaceAll("ё","е").includes(query.trim().toLowerCase().replaceAll("ё","е")),
  );

  return (
    <aside id="workspace-sidebar" className={`workspace-sidebar ${open ? "workspace-sidebar-open" : ""}`}>
      <div className="nav-head">
        <Link to="/" className="sidebar-brand">
          <div className="brand-mark"><AudioLines size={23} strokeWidth={2.6}/></div>
          <strong>Эхо</strong>
        </Link>
        <NavLink to="/" end className="sidebar-nav"><MessagesSquare size={18}/> Общий чат</NavLink>
        <NavLink to="/archive" className="sidebar-nav"><Library size={18} /> Архив записей</NavLink>
        <NavLink to="/bookmarks" className="sidebar-nav"><Bookmark size={18}/> Закладки</NavLink>

      </div>
      <div className="px-4 py-3">
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск записей и чатов"
            aria-label="Поиск записей и чатов"
            className="workspace-input w-full pl-9 py-2 text-sm"
          />
        </div>
      </div>

      {error && <p role="alert" className="workspace-error mx-1">{error}</p>}
      <div className="side-lists">
        <section className={folded.dialogs&&!query?"folded":""}>
          <div className="nav-label">
            <button type="button" aria-expanded={!folded.dialogs||!!query} onClick={()=>setFolded({...folded,dialogs:!folded.dialogs})}><ChevronDown size={14}/>Чаты <span>{found.length}</span></button>
            <Link to="/dialogs" title="Поиск и управление чатами">Все</Link>
          </div>
          <div className="side-scroll" onScroll={()=>{if(menu)setMenu(null);}}>
            {!found.length&&<p>{query?"Нет совпадений":"Здесь появятся ваши диалоги"}</p>}
            {found.map(d=><div key={d.id} className="sidebar-record side-dialog">
              <NavLink to={"/dialogs/"+d.id} title={d.title}><MessageSquare size={15}/><span>{d.title}</span></NavLink>
              {actions(d,false)}
            </div>)}
          </div>
        </section>
        <section className={folded.records&&!query?"folded":""}>
          <div className="nav-label"><button type="button" aria-expanded={!folded.records||!!query} onClick={()=>setFolded({...folded,records:!folded.records})}><ChevronDown size={14}/>Записи <span>{filtered.length}</span></button></div>
          <div className="side-scroll" onScroll={()=>{if(menu)setMenu(null);}}>
        {filtered.length === 0 && (
          <div className="text-ink-400 text-sm text-center mt-8 px-4">
            {query ? "Записей с таким названием нет." : "Здесь появятся ваши записи."}
          </div>
        )}
        {filtered.map((c) => (
          <div key={c.id} className="sidebar-record group">
          <NavLink
            to={`/chats/${c.id}`}
            className={({ isActive }) =>
              `flex flex-1 min-w-0 items-center gap-2 px-3 py-2.5 rounded-lg transition cursor-pointer ${
                isActive
                  ? "bg-accent/20 border border-accent/40"
                  : "hover:bg-ink-800/60 border border-transparent"
              }`
            }
          >
            {c.audio?.hasAudio === false ? <FileText className="w-4 h-4 text-ink-400 shrink-0" /> : <AudioLines className="w-4 h-4 text-ink-400 shrink-0" />}
            <div className="flex-1 min-w-0">
              <div className="truncate text-sm" title={c.title}>{c.audioId ? c.title : c.processingJob?.originalName ?? c.title}</div>
              {c.processingJob?.status === "queued" || c.processingJob?.status === "running" ? <div className="text-[10px] text-ink-400">Обработка…</div> : null}
              {c.processingJob?.status === "failed" ? <div className="text-[10px] workspace-warning">Обработка прервана</div> : null}
              {c.audio && (
                <div className="text-[10px] text-ink-400">
                  {c.audio.hasAudio === false ? "Транскрипт" : `${formatTime(c.audio.durationSec)}  ·  ${new Date(c.createdAt).toLocaleDateString("ru-RU",{day:"numeric",month:"short"})}`}
                </div>
              )}
            </div>
          </NavLink>
            {actions(c,true)}
          </div>
        ))}
          </div>
        </section>
      </div>

      {menu&&<div className="side-actions" style={{top:menu.top,left:menu.left}}>
        <button autoFocus onClick={()=>{setMenu(null);void pin(menu.item,menu.record);}}>
          {menu.item.pinned?<PinOff size={16}/>:<Pin size={16}/>}{menu.item.pinned?"Открепить":"Закрепить"}
        </button>
        <button className="danger-action" onClick={()=>{setMenu(null);void remove(menu.item,menu.record);}}><Trash2 size={16}/>Удалить</button>
      </div>}
      <nav className="border-t border-ink-700/60 p-2 space-y-1">
        <NavLink
          to="/dashboard"
          className="sidebar-nav"
        >
          <BarChart3 className="w-4 h-4" /> Статистика
        </NavLink>
        <NavLink
          to="/profile"
          className="sidebar-nav"
        >
          <Settings2 className="w-4 h-4" /> Настройки
        </NavLink>
        <button className="sidebar-nav w-full" onClick={onToggleTheme} type="button">
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          {theme === "dark" ? "Светлая тема" : "Тёмная тема"}
        </button>
      </nav>
    </aside>
  );
}
