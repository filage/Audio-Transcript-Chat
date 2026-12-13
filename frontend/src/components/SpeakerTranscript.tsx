import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Bookmark, Check, Edit3, Play, X, ListVideo, AlignLeft } from "lucide-react";
import { api, apiError, type ProcessingReport, type Segment } from "../lib/client";
import { formatTime, speakerTone, speakerLabel } from "../lib/format";

const normalize=(text:string)=>text.toLowerCase().replaceAll("ё","е");

function Highlight({text,query}:{text:string;query:string}){
  if(!query)return <>{text}</>;
  const source=normalize(text);
  let from=0;
  const nodes=[];
  for(let i=source.indexOf(query);i>=0;i=source.indexOf(query,from)){
    nodes.push(text.slice(from,i),<mark className="search-hit" key={i}>{text.slice(i,i+query.length)}</mark>);
    from=i+query.length;
  }
  return <>{nodes}{text.slice(from)}</>;
}

const EMPTY_LABELS: Record<string, string> = {};

// Keep source indexes intact for timing, edits, citations and bookmarks.
function paragraphs(indices:number[], segments:Segment[]) {
  const result:number[][]=[];
  let length=0;
  for(const index of indices){
    const current=segments[index];
    const prev=segments[index-1];
    const complete=prev && /[.!?…][»”"')]*$/u.test(prev.text.trimEnd());
    const transition=/^(?:например|таким образом|итак|поэтому|в итоге|с другой стороны|во-первых|дальше|теперь|однако|а вот|for example|however|finally)(?=[\s,.:!?])/iu;
    const newIdea=transition.test(current.text.trimStart()+" ") || /[?][»”"')]*$/u.test(prev?.text.trimEnd()??"");
    if(!result.length || (complete && (length>=340 || current.start-prev.end>=2 ||
        (length>=100 && newIdea) || length+current.text.length>540))){
      result.push([]);
      length=0;
    }
    result[result.length-1].push(index);
    length+=current.text.length+1;
  }
  return result;
}

function timeRange(start: number, end: number) {
  if (end <= start) return formatTime(start);
  if (formatTime(start) !== formatTime(end)) return `${formatTime(start)}–${formatTime(end)}`;
  const precise = (t: number) => `${formatTime(t)}.${String(Math.floor(t * 100 + 1e-7) % 100).padStart(2, "0")}`;
  return precise(start) === precise(end) ? precise(start) : `${precise(start)}–${precise(end)}`;
}

export default function SpeakerTranscript({ chatId, bookmarks, durations, jump, follow, segments, labels = EMPTY_LABELS, report, currentTime, onSeek, onUpdate, hasAudio = true, focusIndex }: {
  durations?:Array<{id:string;talkTimeSec:number}>;
  bookmarks?: Array<{segmentIndex:number;note:string}>; follow:boolean; jump:number;
  chatId: string; segments: Segment[]; labels?: Record<string, string>; report?: ProcessingReport | null;
  currentTime: number; onSeek: (start: number, stopAt?: number) => void; onUpdate: () => void | Promise<void>;
  hasAudio?: boolean; focusIndex?: number;
}) {
  const [search,setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editIndex, setEditIndex] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [proofNote, setProofNote] = useState("");
  async function requestProofreading(index: number) {
    setBusy(true);
    setProofNote("Корректор проверяет реплику…");
    try {
      const { data } = await api.post(`/chats/${chatId}/segments/${index}/proofread`, { previousText: editOriginal.current });
      setEditText(data.text);
      setProofNote([data.mode === "local" ? "Локальная проверка пробелов и регистра." : "Предложение ИИ.",
        data.warning, data.text === editOriginal.current ? "Правок нет." : "Сверьте с оригиналом перед сохранением."].filter(Boolean).join(" "));
    } catch (error) {
      setProofNote(apiError(error, "Не удалось проверить реплику."));
    } finally { setBusy(false); }
  }
  const editOriginal = useRef("");
  const focused = useRef<HTMLElement|null>(null);
  const activeTurn=useRef<HTMLElement|null>(null);
  const [detailGroup,setDetailGroup]=useState<number|null>(null);
  const [noteEdit,setNoteEdit]=useState<{index:number;previous:string|null;text:string}|null>(null);
  const marks=useMemo(()=>new Map(bookmarks?.map(b=>[b.segmentIndex,b.note])),[bookmarks]);
  const [onlyBookmarks,setOnlyBookmarks]=useState(false);
  const query=normalize(search.trim());
  const playingIndex=follow&&!query&&!onlyBookmarks&&filter==="all"?segments.findIndex(s=>currentTime>=s.start&&currentTime<s.end):-1;
  useEffect(()=>{
    if(playingIndex>=0 && !noteEdit && editIndex===null && !editing)
      activeTurn.current?.scrollIntoView({block:"center",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
  },[playingIndex,editIndex,noteEdit,editing]);

  async function saveNote(remove=false){
    if(!noteEdit)return;
    setBusy(true);setError("");
    try{
      await api.patch(`/chats/${chatId}/bookmarks/${noteEdit.index}`,{
        previous:noteEdit.previous,note:remove?null:noteEdit.text.trim()
      });
      await onUpdate();
      setNoteEdit(null);
    }catch(cause){setError(apiError(cause,"Не удалось сохранить закладку."));}
    finally{setBusy(false);}
  }

  useEffect(() => {
    setFilter("all");
    setOnlyBookmarks(false);
    setSearch("");
    if(focusIndex===undefined)return;
    const frame=requestAnimationFrame(()=>focused.current?.scrollIntoView({block:"center"}));
    return ()=>cancelAnimationFrame(frame);
  }, [focusIndex,jump]);
  const speakers = useMemo(() => {
    const entries = new Map<string, { id: string; start: number; end: number; count: number; duration: number }>();
    for (const segment of segments) {
      if (!segment.speaker) continue;
      const entry = entries.get(segment.speaker) ?? { id: segment.speaker, start: segment.start, end: segment.end, count: 0, duration: 0 };
      entry.count++;
      entry.duration += Math.max(0, segment.end - segment.start);
      // Prefer a longer sample to very short interjections.
      if (Math.min(segment.end - segment.start, 8) > Math.min(entry.end - entry.start, 8)) { entry.start = segment.start; entry.end = segment.end; }
      entries.set(segment.speaker, entry);
    }
    return [...entries.values()];
  }, [segments]);
  const issues = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const issue of report?.issues ?? []) if(issue.code!=="unassigned") map.set(issue.segmentIndex, [...(map.get(issue.segmentIndex) ?? []), issue.message]);
    return map;
  }, [report?.issues]);
  // Only interpret speaker prefixes when every paragraph follows the dialogue format.
  const written=useMemo(()=>{
    if(hasAudio||segments.length<2)return null;
    const rows=segments.map(s=>/^([А-ЯЁA-Z][а-яёa-z-]+(?: [А-ЯЁA-Z][а-яёa-z-]+)?|Спикер \d+):\s+(.+)$/u.exec(s.text));
    if(rows.some(row=>!row))return null;
    const names=[...new Set(rows.map(row=>row![1]))];
    if(names.length<2)return null;
    return rows.map(row=>({name:row![1],text:row![2],position:names.indexOf(row![1]),count:names.length}));
  },[segments,hasAudio]);
  const filtered=useMemo(()=>segments.flatMap((segment,index)=>{
    if(onlyBookmarks&&!marks.has(index))return [];
    if(filter==="review"?!issues.has(index):filter!=="all"&&segment.speaker!==filter)return [];
    if(query&&![segment.text,marks.get(index)??"",speakerLabel(segment.speaker,labels)].some(t=>normalize(t).includes(query)))return [];
    return [index];
  }),[segments,filter,query,marks,onlyBookmarks,issues,labels]);
  // Group only consecutive, visible source segments. All actions keep their original index.
  const groups=useMemo(()=>{
    const result:number[][]=[];
    for(const index of filtered){
      const group=result.at(-1);
      const previous=group?.at(-1);
      const current=segments[index];
      const sameVoice=previous!==undefined&&previous+1===index&&(
        hasAudio?current.speaker&&current.speaker===segments[previous].speaker
          && !(group && current.start-segments[group[0]].start>=120 && /[.!?…][»”"]?$/.test(segments[previous].text.trimEnd()))
        :written&&written[index].name===written[previous].name
      );
      if(group&&sameVoice)group.push(index);
      else result.push([index]);
    }
    return result.map(indices=>({indices,blocks:paragraphs(indices,segments)}));
  },[filtered,segments,written,hasAudio]);
  const count=written?.[0]?.count??speakers.length;
  async function mutate(url: string, body: unknown) {
    setBusy(true); setError("");
    try { await api.patch(url, body); await onUpdate(); setEditing(null); setEditIndex(null); }
    catch (error) { setError(apiError(error, "Не удалось сохранить изменение. Попробуйте ещё раз.")); }
    finally { setBusy(false); }
  }

  function saveName(id: string) {
    const next = { ...labels };
    if (name.trim()) next[id] = name.trim(); else delete next[id];
    void mutate(`/chats/${chatId}/speakers`, { labels: next });
  }

  return (
    <div className="space-y-4">
      {error ? <p role="alert" className="workspace-error">{error}</p> : null}
      {hasAudio && speakers.length>0 && <details className="voice-details">
        <summary>{speakers.map(sp=><span key={sp.id} style={{"--speaker":speakerTone(sp.id)} as CSSProperties}>
          {speakerLabel(sp.id,labels)} <small>{formatTime(Math.round(durations?.find(row=>row.id===sp.id)?.talkTimeSec??sp.duration))}</small>
        </span>)}<span className="voice-more">Участники</span></summary>
      <div className="voice-list">
        {speakers.map((speaker) => (
          <div key={speaker.id} className="speaker-card rounded-xl border p-3" style={{ "--speaker": speakerTone(speaker.id) } as CSSProperties}>
            {editing === speaker.id ? (
              <form onSubmit={(event) => { event.preventDefault(); saveName(speaker.id); }} className="flex items-center gap-2">
                <input aria-label="Имя участника" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} autoFocus className="workspace-input compact-input w-full" />
                <button type="submit" disabled={busy} aria-label="Сохранить имя"><Check className="w-4 h-4" /></button>
                <button type="button" disabled={busy} onClick={() => setEditing(null)} aria-label="Отменить"><X className="w-4 h-4" /></button>
              </form>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium truncate">{speakerLabel(speaker.id, labels)}</span>
                <button type="button" disabled={busy} aria-label={`Переименовать ${speakerLabel(speaker.id, labels)}`} onClick={() => { setEditing(speaker.id); setName(labels[speaker.id] ?? ""); }}><Edit3 className="w-3.5 h-3.5" /></button>
              </div>
            )}
            <div className="mt-2 flex items-center justify-between gap-2 text-xs">
              <span className="workspace-muted">Фрагментов · {speaker.count}</span>
              <button type="button" className="inline-flex items-center gap-1 hover:underline" onClick={() => onSeek(speaker.start, Math.min(speaker.end, speaker.start + 8))} aria-label={`Прослушать голос: ${speakerLabel(speaker.id, labels)}`}><Play className="w-3 h-3" /> Образец голоса</button>
            </div>
          </div>
        ))}
      </div>
      </details>}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button type="button" className="mark-filter" aria-pressed={onlyBookmarks} onClick={()=>setOnlyBookmarks(!onlyBookmarks)}><Bookmark size={14}/>Закладки · {marks.size}</button>
        {hasAudio&&<>
        <label htmlFor={`speaker-filter-${chatId}`} className="text-ink-400">Показать:</label>
        <select id={`speaker-filter-${chatId}`} value={filter} onChange={(event) => setFilter(event.target.value)} className="workspace-input compact-input">
          <option value="all">Все реплики</option>
          <option value="review">Для проверки · {issues.size}</option>
          {speakers.map((speaker) => <option value={speaker.id} key={speaker.id}>{speakerLabel(speaker.id, labels)}</option>)}
        </select>
        </>}
        <input type="search" aria-label="Найти в транскрипте" placeholder="Найти в транскрипте" className="workspace-input compact-input flex-1" value={search} onChange={e=>setSearch(e.target.value)}/>
      </div>
      {(query||filter!=="all"||onlyBookmarks)&&<div className="filter-result">
        <span role="status">Найдено фрагментов · {filtered.length} из {segments.length}</span>
        <button type="button" onClick={()=>{setFilter("all");setOnlyBookmarks(false);setSearch("");}}>Сбросить фильтры</button>
      </div>}
      <div className={hasAudio||written?`dialogue ${count>2?"roundtable":""}`:"space-y-2"}>
        {onlyBookmarks&&!marks.size&&<p className="workspace-muted text-sm">Нажмите на значок закладки в нужной реплике, чтобы сохранить её здесь.</p>}
        {groups.map(({indices:group,blocks})=>{
          const first=group[0];
          const speaker=segments[first].speaker;
          const name=written?.[first]?.name??speakerLabel(speaker,labels);
          const position=written?.[first]?.position??speakers.findIndex(s=>s.id===speaker);
          const tone=speakerTone(written?"SPEAKER_"+position:speaker);
          const side=count===2&&position>=0?(position===1?"reply":"lead"):"";
          const last=group[group.length-1];
          const start=segments[first].start, end=segments[last].end;
          const grouped=hasAudio&&group.length>1&&!onlyBookmarks&&filter!=="review"&&!query;
          const detailed=detailGroup===first || (editIndex!==null&&group.includes(editIndex)) ||
            (noteEdit!==null&&group.includes(noteEdit.index));
          const playing=currentTime>=start&&currentTime<end;
          const marked=group.filter(i=>marks.has(i));
          const warnings=group.filter(i=>issues.has(i));
          return <section key={first} className={"speech-block "+side} style={{"--speaker":tone} as CSSProperties}>
            {count>2&&<span className="voice-avatar" aria-hidden="true">{position<0?"?":/^Спикер \d+$/.test(name)?position+1:name.slice(0,1)}</span>}
            {grouped&&detailed&&<button type="button" className="read-toggle" disabled={!!noteEdit||editIndex!==null} onClick={()=>setDetailGroup(null)}><AlignLeft size={14}/>Связный текст</button>}
            {grouped&&!detailed?<div className="reading-turn">
              <div className="reading-heading">
                <span className="voice-name">{name}</span>
                <button type="button" className="reading-clock" onClick={()=>onSeek(start)} title="Слушать с начала реплики">{timeRange(start,end)}</button>
                <button type="button" className="read-toggle" title="Таймкоды, закладки и редактирование" onClick={()=>setDetailGroup(first)}><ListVideo size={15}/>Фрагменты</button>
              </div>
              {blocks.map(block=><p className="reading-paragraph" key={block[0]}>
                {block.map((index,pos)=>{
                  const s=segments[index];
                  const active=currentTime>=s.start&&currentTime<s.end;
                  return <span key={index} ref={el=>{if(index===focusIndex)focused.current=el;if(index===playingIndex)activeTurn.current=el;}}
                    className={active?"reading-piece active":"reading-piece"}>
                    {pos>0&&!/^[,.;:!?…)]/u.test(s.text)?" ":""}
                    <SpokenText segment={s} time={active?currentTime:-1} onSeek={onSeek} query={query}/>
                  </span>;
                })}
              </p>)}
              {marked.map(i=><button type="button" key={i} className="note-preview" onClick={()=>onSeek(segments[i].start)}>
                <Bookmark size={14}/>{formatTime(segments[i].start)} · {marks.get(i)||"Закладка"}
              </button>)}
              {warnings.length>0&&<button type="button" className="workspace-warning text-xs mt-2" onClick={()=>setDetailGroup(first)}>Проверить распознавание · {warnings.length}</button>}
              {playing&&<div className="turn-progress" aria-hidden="true" style={{transform:"scaleX("+((currentTime-start)/(end-start))+")"}}/>}
            </div>:group.map((index,part)=>{
          const segment=segments[index];
          const line=written?.[index];
          const active = (hasAudio && currentTime >= segment.start && currentTime < segment.end);
          const notes = issues.get(index);
          return (
            <div ref={el=>{if(index===focusIndex)focused.current=el;if(index===playingIndex)activeTurn.current=el;}} key={index} className={`turn rounded-xl border p-3 ${active||(!hasAudio&&index===focusIndex) ? "active" : ""}`} style={{contentVisibility:"auto",containIntrinsicSize:"auto 110px"}}>
              <div className="flex flex-wrap items-center gap-2 mb-2">
                {hasAudio ? <button type="button" onClick={() => onSeek(segment.start)} className="font-mono text-xs text-accent-light hover:underline" aria-label={`Слушать с ${formatTime(segment.start)}`}>{timeRange(segment.start, segment.end)}</button> : <span className="text-xs text-ink-400">Фрагмент {index + 1}</span>}
                {part===0&&(hasAudio||line) && <span className="voice-name order-first">{line?.name??speakerLabel(segment.speaker,labels)}</span>}
                <button className="workspace-icon-button ml-auto mark-action" type="button" disabled={busy||!!noteEdit} aria-pressed={marks.has(index)}
                  title={marks.has(index)?"Изменить закладку":"Добавить закладку"} aria-label={`Закладка фрагмента ${index+1}`}
                  onClick={()=>setNoteEdit({index,previous:marks.get(index)??null,text:marks.get(index)??""})}>
                  <Bookmark size={16} fill={marks.has(index)?"currentColor":"none"}/>
                </button>
                <button className="workspace-icon-button" type="button" disabled={busy} title="Редактировать текст" aria-label={`Редактировать фрагмент ${index + 1}`} onClick={() => {
                  setEditText(segment.text);
                  setProofNote("");
                  editOriginal.current = segment.text;
                  setEditIndex(index);
                }}><Edit3 size={15} /></button>
              </div>
              {editIndex === index ? (
                <form className="space-y-2" onSubmit={(event) => {
                  event.preventDefault();
                  void mutate(`/chats/${chatId}/segments/${index}/text`, { text: editText, previousText: editOriginal.current });
                }}>
                  <p className="text-xs text-ink-400">Корректор отправит эту реплику и контекст соседних реплик в OpenRouter при наличии ключа.</p>
                  {proofNote && <p role="status" className="text-sm">{proofNote}</p>}
                  {editText !== editOriginal.current && <p className="text-sm break-words">Оригинал · {editOriginal.current}</p>}
                  <textarea disabled={busy} className="workspace-input w-full" aria-label="Текст фрагмента" value={editText} onChange={(event) => setEditText(event.target.value)} maxLength={12000} rows={3} autoFocus />
                  <div className="flex flex-wrap gap-2">
                    <button className="workspace-secondary" type="button" disabled={busy || editText !== editOriginal.current} onClick={() => void requestProofreading(index)}>Проверить текст</button>
                    {editText !== editOriginal.current && <button className="workspace-secondary" type="button" disabled={busy} onClick={() => {setEditText(editOriginal.current); setProofNote("");}}>Вернуть оригинал</button>}
                    <button className="workspace-primary" disabled={busy || !editText.trim()}>Сохранить</button>
                    <button className="workspace-secondary" type="button" disabled={busy} onClick={() => setEditIndex(null)}>Отмена</button>
                  </div>
                </form>
              ) : <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">{hasAudio&&segment.words?.length ? <SpokenText segment={segment} time={active?currentTime:-1} onSeek={onSeek} query={query}/> : <Highlight text={line?.text??segment.text} query={query}/>}</p>}
              {active&&<div className="turn-progress" aria-hidden="true" style={{transform:"scaleX("+((currentTime-segment.start)/(segment.end-segment.start))+")"}}/>}
              {noteEdit?.index===index?<form className="note-form" onSubmit={e=>{e.preventDefault();void saveNote();}}>
                <textarea autoFocus value={noteEdit.text} disabled={busy} maxLength={1200} className="workspace-input w-full" aria-label="Заметка к закладке"
                  placeholder="Заметка к реплике (необязательно)" onChange={e=>setNoteEdit({...noteEdit,text:e.target.value})}/>
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  <button disabled={busy} className="workspace-primary">Сохранить закладку</button>
                  <button disabled={busy} type="button" className="workspace-secondary" onClick={()=>setNoteEdit(null)}>Отмена</button>
                  {marks.has(index)&&<button disabled={busy} type="button" className="danger-action ml-auto" onClick={()=>{if(!noteEdit.previous||confirm("Удалить закладку вместе с заметкой?"))void saveNote(true);}}>Удалить закладку</button>}
                </div>
              </form>:marks.get(index)&&<div className="note-preview"><Bookmark size={14}/><span><Highlight text={marks.get(index)!} query={query}/></span></div>}
              {notes?.length ? <div className="mt-2 text-xs workspace-warning space-y-1">{notes.map((note) => <p key={note}>{note}</p>)}</div> : null}
            </div>
          );
            })}
          </section>;
        })}
        {!filtered.length&&segments.length>0&&(!onlyBookmarks||marks.size>0)&&<p className="no-turns text-sm workspace-muted">Нет совпадений. Попробуйте изменить фильтры.</p>}
        {!segments.length ? <p className="text-sm text-ink-400">Речь не обнаружена.</p> : null}
      </div>
    </div>
  );
}


const SpokenText=memo(function SpokenText({segment,time,onSeek,query}:{segment:Segment;time:number;onSeek:(t:number)=>void;query:string}){
  // Keep the original punctuation and spacing. Edits invalidate word offsets.
  const ranges=useMemo(()=>{
    const words=segment.words??[];
    let offset=0;
    const result=[];
    for(const word of words){
      const token=word.word.trim();
      if(!token)continue;
      if(!Number.isFinite(word.start)||word.start<0||word.end<word.start)return [];
      const start=segment.text.indexOf(token,offset);
      if(start<0 || segment.text.slice(offset,start).trim())return [];
      offset=start+token.length;
      result.push({start,end:offset,from:word.start,to:word.end});
    }
    return segment.text.slice(offset).trim()?[]:result;
  },[segment]);
  if(!ranges.length)return <Highlight text={segment.text} query={query}/>;
  const source=normalize(segment.text);
  const hits:number[]=[];
  if(query)for(let i=source.indexOf(query);i>=0;i=source.indexOf(query,i+query.length))hits.push(i);
  return <>{ranges.map((word,i)=>{
    const active=time>=word.from&&time<word.to;
    const match=hits.some(start=>word.end>start&&word.start<start+query.length);
    const token=segment.text.slice(word.start,word.end);
    return <span key={i}>{segment.text.slice(i?ranges[i-1].end:0,word.start)}
      <button type="button" className={"word-seek"+(active?" spoken":"")+(match?" search-hit":"")}
        title={"Слушать с "+formatTime(word.from)} tabIndex={i===0?0:-1}
        onKeyDown={e=>{
          if(e.key!=="ArrowRight"&&e.key!=="ArrowLeft")return;
          const el=e.currentTarget.parentElement;
          const target=e.key==="ArrowRight"?el?.nextElementSibling:el?.previousElementSibling;
          target?.querySelector("button")?.focus();
          e.preventDefault();
        }}
        onClick={()=>{if(!window.getSelection()?.toString())onSeek(word.from);}}>{token}</button></span>;
  })}{segment.text.slice(ranges[ranges.length-1].end)}</>;
});
