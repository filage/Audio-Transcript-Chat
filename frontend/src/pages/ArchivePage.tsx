import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Clock3, FileText, Library, Loader2, Search, Sparkles } from "lucide-react";
import { api, apiError, type Chat, type ArchiveMatch } from "../lib/client";
import { Cover } from "../components/SoundArt";
import { formatTime, speakerLabel } from "../lib/format";

type AnswerPoint = { text: string; sourceIds: number[] };
type SearchResult = { matches: ArchiveMatch[]; points?: AnswerPoint[] };

function sourceLink(source: ArchiveMatch) {
  return `/chats/${encodeURIComponent(source.chatId)}?segment=${source.segmentIndex}`;
}

export default function ArchivePage() {
  const [records,setRecords] = useState<Chat[]>([]);
  useEffect(()=>{
    const refresh=()=>api.get<Chat[]>("/chats").then(({data})=>{
      const available=data.filter(c=>c.audioId).sort((a,b)=>Number(b.pinned)-Number(a.pinned));
      setRecords(available);
      setResult(prev=>prev?.matches.some(m=>!available.some(c=>c.id===m.chatId))?null:prev);
    }).catch(()=>setError("Не удалось получить записи."));
    void refresh();
    window.addEventListener("audiochat:records-changed",refresh);
    return ()=>window.removeEventListener("audiochat:records-changed",refresh);
  },[]);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"search" | "answer">("search");
  const [result, setResult] = useState<SearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => () => requestRef.current?.abort(), []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (query.trim().length < 2) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const response = mode === "search"
        ? await api.get<SearchResult>("/archive/search", { params: { q: query }, signal: controller.signal })
        : await api.post<SearchResult>("/archive/answer", { question: query }, { signal: controller.signal, timeout: 120_000 });
      if (!controller.signal.aborted) setResult(response.data);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(apiError(cause, "Не удалось обратиться к архиву. Попробуйте ещё раз."));
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const matchCount = new Set(result?.matches.map((match) => match.chatId)).size;
  return (
    <div className="page-scroll">
      <div className="workspace-page">
        <header className="workspace-heading">
          <h1>Архив записей</h1>
          <p>Ищите по своим транскриптам и переходите к нужной реплике.</p>
        </header>
        <form onSubmit={submit} className="workspace-panel archive-form">
          <div className="workspace-tabs" aria-label="Режим поиска">
            <button type="button" aria-pressed={mode === "search"} disabled={busy} onClick={() => { setMode("search"); setResult(null); setError(""); }}><Search size={16} /> По словам</button>
            <button type="button" aria-pressed={mode === "answer"} disabled={busy} onClick={() => { setMode("answer"); setResult(null); setError(""); }}><Sparkles size={16} /> Вопрос к архиву</button>
          </div>
          <div className="archive-form-row">
            <label className="sr-only" htmlFor="archive-query">Запрос по архиву</label>
            <input id="archive-query" className="workspace-input" value={query} onChange={(event) => {setQuery(event.target.value);if(!event.target.value)setResult(null);}}
              placeholder={mode === "answer" ? "О чём договорились по запуску?" : "Например, запуск проекта"} maxLength={300} />
            <button className="workspace-primary" disabled={query.trim().length < 2 || busy}>
              {busy ? <Loader2 size={16} className="animate-spin" /> : null}
              {mode === "answer" ? "Получить ответ" : "Найти"}
            </button>
          </div>
        </form>
        <div aria-live="polite">
          {busy ? <p className="workspace-muted mt-6">Ищем подходящие фрагменты…</p> : null}
          {error ? <p role="alert" className="workspace-error mt-5">{error}</p> : null}
          {!result && !busy && !error ? records.length ? <section className="library-list"><h2>Все записи · {records.length}</h2>{records.map((record,i)=><Link key={record.id} to={"/chats/"+record.id}><div className="library-art"><Cover index={i}/></div><div><strong>{record.title}</strong><small>{new Date(record.createdAt).toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric"})}</small></div><span>{record.audio?.hasAudio?formatTime(record.audio.durationSec):"Текст"}</span><ArrowUpRight size={17}/></Link>)}</section> : <div className="workspace-empty"><Library size={24} /><Link to="/new">Добавьте первую запись</Link></div> : null}
          {result && !result.matches.length ? <div className="workspace-empty"><Search size={24} /><p>Совпадений нет. Попробуйте другие слова из разговора.</p></div> : null}
          {result?.points && result.matches.length ? (
            <section className="workspace-panel archive-answer">
              <h2><Sparkles size={18} /> Ответ по архиву</h2>
              {result.points.length ? result.points.map((point, index) => (
                <p key={index}>{point.text}{" "}{point.sourceIds.map((id) => (
                  <a className="source-ref" key={id} href={`#archive-source-${id}`} aria-label={`К источнику ${id + 1}`}>[{id + 1}]</a>
                ))}</p>
              )) : <p>В найденных фрагментах недостаточно данных для ответа.</p>}
            </section>
          ) : null}
        </div>
        {result && result.matches.length > 0 ? (
          <section className="archive-results">
            <h2>Найденные фрагменты <span>{result.matches.length} фрагм. · {matchCount} зап.</span></h2>
            {result.matches.map((source, index) => (
              <article id={`archive-source-${index}`} className="workspace-panel archive-source" key={`${source.chatId}:${source.segmentIndex}`}>
                <div className="archive-source-header">
                  <span className="archive-source-number">{index + 1}</span>
                  <h3>{source.title || source.name}</h3>
                  <Link aria-label={`Открыть фрагмент ${index + 1}`} className="archive-source-open" to={sourceLink(source)}><ArrowUpRight size={16} /> <span>Открыть</span></Link>
                </div>
                <p>{source.text}</p>
                <div className="archive-source-meta">
                  {source.hasAudio ? <><Clock3 size={14} /> <span>{formatTime(source.start)} – {formatTime(source.end)}</span></> : <><FileText size={14} /> <span>Фрагмент {source.segmentIndex + 1}</span></>}
                  {source.speaker ? <span>· {speakerLabel(source.speaker)}</span> : null}
                </div>
              </article>
            ))}
          </section>
        ) : null}
      </div>
    </div>
  );
}
