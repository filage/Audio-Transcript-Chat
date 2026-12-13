import { waveStyle } from "./RecordingWave";
import RecordingActions from "./RecordingActions";
import { AudioLines, Volume1, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import { Pencil, Check, X, Play, Pause, ChevronDown, ChevronUp, RotateCw, Download } from "lucide-react";
import { api, apiError, notifyRecordsChanged, API_BASE, CLIENT_ID, type Chat, type Evidence, type Segment } from "../lib/client";
import { formatTime, speakerLabel, speakerTone, readableSpeakers } from "../lib/format";

import SpeakerTranscript from "./SpeakerTranscript";
import { RotateCcw, FileText, Captions, Music2 } from "lucide-react";

type Tab = "summary" | "transcript";

const roleNames = { manager: "Оркестратор", analyst: "Аналитик", reviewer: "Проверяющий" };

export default function AudioCard({ chat, onUpdate, initialSegment }: { chat: Chat; onUpdate: () => void | Promise<void>; initialSegment?: number }) {
  const audio = chat.audio!;
  const segments: Segment[] = audio.transcript?.segments ?? [];
  const labels = audio.speakerLabels ?? {};
  const a = audio.analysis;
  const report = audio.transcript?.processingReport;
  const hasAudio = audio.hasAudio !== false;
  const speakerCount = new Set(segments.map((segment) => segment.speaker).filter(Boolean)).size;

  const [draftTitle,setDraftTitle]=useState<string|null>(null);
  const [renaming,setRenaming]=useState(false);
  async function rename(){
    const title=draftTitle?.trim();
    if(!title||renaming)return;
    if(title===chat.title){setDraftTitle(null);return;}
    setRenaming(true);
    setError("");
    try{
      await api.patch("/chats/"+chat.id+"/title",{title,previous:chat.title});
      notifyRecordsChanged();
      await onUpdate();
      setDraftTitle(null);
    }catch(cause){setError(apiError(cause,"Не удалось изменить название."));}
    finally{setRenaming(false);}
  }
  const [tab, setTab] = useState<Tab>("transcript");
  const [focusIndex, setFocusIndex] = useState(initialSegment);
  const [expanded, setExpanded] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [speed,setSpeed]=useState(1);
  const [volume,setVolume]=useState(()=>{
    const saved=Number(localStorage.getItem("echo.player.volume")??100);
    return Number.isFinite(saved)?Math.min(100,Math.max(0,saved)):100;
  });
  const lastVolume=useRef(volume||100);
  const [hoverTime,setHoverTime]=useState<number|null>(null);
  const [following,setFollowing]=useState(true);
  const [jump,setJump]=useState(0);
  const exportBox=useRef<HTMLDetailsElement>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [waveReady, setWaveReady] = useState(false);
  const [refreshingAnalysis, setRefreshingAnalysis] = useState(false);
  const [downloadingAudio, setDownloadingAudio] = useState(false);
  const [error, setError] = useState("");
  const [audioError, setAudioError] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const sampleEndRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const readyRef = useRef(false);

  useEffect(() => {
    if (!containerRef.current || wsRef.current) return;
    const ws = WaveSurfer.create({
      container: containerRef.current,
      ...waveStyle,
      url: `${API_BASE}/api/audio/${audio.id}/file`,
      fetchParams: { headers: { "X-Client-Id": CLIENT_ID } },
    });
    wsRef.current = ws;
    setWaveReady(false);
    setAudioError(false);
    ws.on("error", () => setAudioError(true));
    ws.on("ready", () => {
      readyRef.current = true;
      setWaveReady(true);
      const pendingSeek = pendingSeekRef.current;
      if (pendingSeek !== null) {
        const dur = ws.getDuration() || audio.durationSec;
        if (dur > 0) {
          ws.seekTo(Math.min(0.999, pendingSeek / dur));
          void ws.play().catch(() => setPlaying(false));
        }
        pendingSeekRef.current = null;
      }
    });
    ws.on("play", () => setPlaying(true));
    ws.on("pause", () => {setPlaying(false);setCurrentTime(ws.getCurrentTime());});
    ws.on("finish", () => setPlaying(false));
    let lastPaint=-1;
    ws.on("audioprocess", (t) => {
      if(Math.abs(t-lastPaint)>=0.065){lastPaint=t;setCurrentTime(t);}
      if (sampleEndRef.current !== null && t >= sampleEndRef.current) { ws.pause(); sampleEndRef.current = null; }
    });
    ws.on("seeking", (t) => setCurrentTime(t));
    ws.on("interaction", () => {sampleEndRef.current=null;setCurrentTime(ws.getCurrentTime());});
    return () => {
      ws.destroy();
      wsRef.current = null;
      readyRef.current = false;
      pendingSeekRef.current = null;
      setWaveReady(false);
    };
  }, [audio.id, audio.durationSec, hasAudio]);

  useEffect(()=>{
    wsRef.current?.setVolume(volume/100);
    if(volume>0)lastVolume.current=volume;
    localStorage.setItem("echo.player.volume",String(volume));
  },[volume,audio.id,audio.durationSec,hasAudio]);

  useEffect(() => {
    if (initialSegment === undefined) return;
    setTab("transcript");
    setExpanded(true);
    setFocusIndex(initialSegment);
  }, [initialSegment]);

  const sourceSeconds = initialSegment === undefined ? undefined : segments[initialSegment]?.start;
  useEffect(() => {
    if (!waveReady || !hasAudio || sourceSeconds === undefined) return;
    const ws = wsRef.current;
    if (ws) {
      ws.setTime(Math.min(sourceSeconds, ws.getDuration()));
      setCurrentTime(sourceSeconds);
    }
  }, [hasAudio, sourceSeconds, waveReady]);



  function togglePlay() {
    void wsRef.current?.playPause().catch(() => setPlaying(false));
  }

  function skip(delta:number){
    const ws=wsRef.current;
    if(!ws||!waveReady)return;
    sampleEndRef.current=null;
    const target=Math.min(ws.getDuration(),Math.max(0,ws.getCurrentTime()+delta));
    ws.setTime(target);
    setCurrentTime(target);
  }
  useEffect(()=>{
    if(waveReady)wsRef.current?.setPlaybackRate(speed,true);
  },[speed,waveReady]);

  const seekTo = useCallback((sec: number, stopAt?: number) => {
    sampleEndRef.current = stopAt ?? null;
    const ws = wsRef.current;
    if (!ws || !readyRef.current) {
      pendingSeekRef.current = sec;
      return;
    }
    const dur = ws.getDuration();
    if (dur > 0) {
      ws.seekTo(Math.min(0.999, sec / dur));
      void ws.play().catch(() => setPlaying(false));
      setCurrentTime(sec);
      return;
    }
    pendingSeekRef.current = sec;
  }, []);

  useEffect(() => {
    const onSeek = (event: Event) => {
      const {seconds,index:fragment}=(event as CustomEvent).detail??{};
      if(!hasAudio&&Number.isInteger(fragment)&&segments[fragment]){
        setTab("transcript");setExpanded(true);setFocusIndex(fragment);setJump(n=>n+1);return;
      }
      if(!hasAudio || !Number.isFinite(seconds) || seconds<0)return;
      const index=segments.findIndex(s=>s.end>seconds);
      if(index<0){setError("Таймкод за пределами транскрипта.");return;}
      setTab("transcript");
      setExpanded(true);
      setFocusIndex(index);
      setJump(n=>n+1);
      const start=segments[index].start;
      seekTo(start>seconds && start-seconds<1 ? start : seconds);
    };
    window.addEventListener("audiochat:seek",onSeek);
    return ()=>window.removeEventListener("audiochat:seek",onSeek);
  },[segments,hasAudio,seekTo]);

  function openTime(seconds:number){
    window.dispatchEvent(new CustomEvent("audiochat:seek",{detail:{seconds}}));
  }

  function showEvidence(index: number) {
    setJump(n=>n+1);
    if(hasAudio&&segments[index])seekTo(segments[index].start);
    setFocusIndex(index);
    setExpanded(true);
    setTab("transcript");
  }

  async function refreshAnalysis() {
    setRefreshingAnalysis(true);
    setError("");
    try {
      await api.post(`/chats/${chat.id}/analyze`, undefined, { timeout: 600_000 });
      await Promise.resolve(onUpdate());
    } catch (cause) {
      setError(apiError(cause, "Не удалось обновить анализ."));
    } finally {
      setRefreshingAnalysis(false);
    }
  }

  async function download(format:"audio"|"txt"|"srt"|"vtt") {
    if(exportBox.current)exportBox.current.open=false;
    setDownloadingAudio(true);
    setError("");
    try {
      const path=format==="audio"?`audio/${audio.id}/file`:`chats/${chat.id}/export/${format}`;
      const res = await fetch(`${API_BASE}/api/${path}`, {
        headers: { "X-Client-Id": CLIENT_ID },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = format==="audio" ? audio.originalName || "audio" : chat.title.replace(/[\\/:*?"<>|]/g,"_")+"."+format;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("Не удалось скачать файл. Проверьте доступность записи.");
    } finally {
      setDownloadingAudio(false);
    }
  }

  return (
    <div className="workspace-panel record-sheet">
      <div className="record-padding">
        <div className="record-header">
          <span className="track-art">{hasAudio?<AudioLines size={23}/>:<FileText size={23}/>}</span>
          <div className="flex-1 min-w-0">
            {draftTitle===null?<div className="record-name">
              <h2 title={audio.originalName}>{chat.title}</h2>
              <button className="workspace-icon-button" title="Переименовать запись" aria-label="Переименовать запись" onClick={()=>setDraftTitle(chat.title)}><Pencil size={15}/></button>
            </div>:<form className="record-name" onSubmit={e=>{e.preventDefault();void rename();}}>
              <input autoFocus aria-label="Название записи" className="workspace-input" value={draftTitle} disabled={renaming} maxLength={120} onChange={e=>setDraftTitle(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")setDraftTitle(null);}}/>
              <button disabled={renaming||!draftTitle.trim()} className="workspace-icon-button" aria-label="Сохранить название"><Check size={17}/></button>
              <button disabled={renaming} type="button" className="workspace-icon-button" aria-label="Отменить переименование" onClick={()=>setDraftTitle(null)}><X size={17}/></button>
            </form>}
            <div className="flex items-center gap-2 flex-wrap mt-2 text-xs workspace-muted">
              <span>{hasAudio ? formatLanguage(audio.language) : "Транскрипт"}</span>
              {hasAudio && <span>· {formatTime(audio.durationSec)}</span>}
              {audio.diarized && speakerCount>0 && <span>· Участников {speakerCount}</span>}
              <span>· Фрагментов {segments.length}</span>
              {report?.youtubeId && <a className="youtube-source" target="_blank" rel="noopener noreferrer"
                href={"https://www.youtube.com/watch?v="+encodeURIComponent(report.youtubeId)+"&t="+Math.floor(currentTime)+"s"}
                onClick={()=>wsRef.current?.pause()}>YouTube · {formatTime(currentTime)} ↗</a>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
          <details className="export-box" ref={exportBox}
            onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}}
            onKeyDown={e=>{if(e.key==="Escape")e.currentTarget.open=false;}}>
            <summary className="workspace-secondary"><Download size={16}/>{downloadingAudio?"Загрузка…":"Скачать"}</summary>
            <div className="export-menu">
              {hasAudio&&<button disabled={downloadingAudio} onClick={()=>void download("audio")}><Music2 size={16}/>Исходное аудио</button>}
              <button disabled={downloadingAudio} onClick={()=>void download("txt")}><FileText size={16}/>Транскрипт TXT</button>
              {hasAudio&&segments.some(s=>s.end>s.start)&&(["srt","vtt"] as const).map(f=><button key={f} disabled={downloadingAudio} onClick={()=>void download(f)}><Captions size={16}/>Субтитры {f.toUpperCase()}</button>)}
            </div>
          </details>
          <RecordingActions chatId={chat.id} hasAudio={hasAudio} refreshing={refreshingAnalysis}
            single={!!report?.monologue} canMerge={speakerCount>1||segments.some(s=>!s.speaker)} onUpdate={onUpdate}
            onAnalyze={refreshAnalysis} onError={setError}/>
          </div>
        </div>

        {error ? <p role="alert" className="workspace-error mt-3">{error}</p> : null}
      </div>
        {hasAudio ? <div className="player-panel record-inset">
          <button onClick={togglePlay} disabled={!waveReady} aria-label={playing ? "Пауза" : "Воспроизвести запись"} className="workspace-primary player-button">
            {playing ? <Pause size={19} /> : <Play size={19} />}
          </button>
          <div className="min-w-0 flex-1">
            <div className="seek-track" onPointerLeave={()=>setHoverTime(null)}
              onPointerMove={e=>{const box=e.currentTarget.getBoundingClientRect();setHoverTime(Math.max(0,Math.min(1,(e.clientX-box.left)/box.width)));}}>
              <div ref={containerRef} className="wave-canvas" />
              {hoverTime!==null&&waveReady&&<span className="track-hover" style={{left:hoverTime*100+"%"}}><b>{formatTime(hoverTime*audio.durationSec)}</b></span>}
              {audio.durationSec>0&&<div className="speaker-band">{segments.map((seg,i)=><i key={i} style={{left:seg.start*100/audio.durationSec+"%",width:Math.max(0,seg.end-seg.start)*100/audio.durationSec+"%",background:speakerTone(seg.speaker)??"var(--muted)"}}/>)}</div>}
            </div>
            <div className="audio-tools">
              <button disabled={!waveReady} onClick={()=>skip(-10)} aria-label="Назад на 10 секунд"><RotateCcw size={16}/><b>10</b></button>
              <button disabled={!waveReady} onClick={()=>skip(10)} aria-label="Вперёд на 10 секунд"><b>10</b><RotateCw size={16}/></button>
              <select aria-label="Скорость воспроизведения" value={speed} onChange={e=>setSpeed(Number(e.target.value))}>
                {[.5,.75,1,1.25,1.5,1.75,2].map(rate=><option key={rate} value={rate}>{rate}×</option>)}
              </select>
              <div className="volume-control">
                <button type="button" aria-label={volume?"Выключить звук":"Включить звук"}
                  title={volume?"Выключить звук":"Включить звук"}
                  onClick={()=>setVolume(volume?0:lastVolume.current)}>
                  {volume===0?<VolumeX size={17}/>:volume<50?<Volume1 size={17}/>:<Volume2 size={17}/>}
                </button>
                <input type="range" min="0" max="100" step="1" value={volume} aria-label="Громкость"
                  aria-valuetext={volume+"%"} title={"Громкость "+volume+"%"}
                  onChange={event=>setVolume(Number(event.target.value))}
                  style={{backgroundImage:`linear-gradient(to right,var(--brand) ${volume}%,var(--line) ${volume}%)`}}/>
                <output>{volume}%</output>
              </div>
              <button role="switch" className="follow-switch" aria-checked={following} title={following?"Автопрокрутка включена":"Автопрокрутка выключена"} onClick={()=>setFollowing(!following)}><i aria-hidden="true"/>Автопрокрутка</button>
              <span className="text-xs workspace-muted text-right tabular-nums ml-auto">
              <b>{formatTime(currentTime)}</b> / {formatTime(audio.durationSec)} {audioError ? "· аудио недоступно" : !waveReady && "· загрузка звуковой волны…"}
              </span>
            </div>
          </div>
        </div> : null}
      <div className="record-inset">

      </div>

      {report?.analysisStale ? (
        <div role="status" className="workspace-notice record-inset mb-4">
          {report.audit?.error ? `Транскрипт сохранён. ${report.audit.error}` : "Анализ требует обновления. Запустите его повторно по текущему транскрипту."}
        </div>
      ) : null}
      {report ? (
        <details className="record-inset my-3 text-xs workspace-muted">
          <summary className="cursor-pointer font-medium">Журнал обработки</summary>
          <div className="mt-3 space-y-2">
            {report.provider === "local" ? <p>Локально · faster-whisper и ECAPA-TDNN</p> : null}
            {report.provider === "soniox" ? <p>Облачная обработка · Soniox</p> : null}
            {report.steps.map((step) => <p key={step.agent}><span className={step.status === "warning" ? "workspace-warning" : "workspace-success"}>{step.status === "warning" ? "Проверить" : "Готово"}</span> · {step.detail}</p>)}
            {report.warnings.map((warning, index) => <p key={index} className="workspace-warning">{warning}</p>)}
          </div>
          {report.audit ? (
            <div className="mt-4 pt-3 border-t border-ink-700/60">
              <p className="font-medium">Подтверждено {report.audit.accepted} · Исправлено {report.audit.revised} · Исключено {report.audit.omitted}</p>
              <ol className="mt-3 space-y-2 max-h-64 overflow-y-auto">
                {report.audit.events.map((event, index) => <li key={index} className="flex flex-wrap gap-x-2 gap-y-0.5">
                  <span className="shrink-0 text-accent-light">{roleNames[event.role]} · часть {event.part}</span>
                  <span>{event.detail}</span>
                </li>)}
              </ol>
            </div>
          ) : null}
        </details>
      ) : null}

      <div className="record-tabs">
        <div className="workspace-tabs" aria-label="Содержимое записи">
          {(["transcript", "summary"] as Tab[]).map((t) => (
            <button
              key={t}
              aria-pressed={tab === t && expanded}
              onClick={() => { setTab(t); setExpanded(true); }}
            >
              {t === "summary" && "Главное"}
              {t === "transcript" && "Транскрипт"}
            </button>
          ))}
          <button
            onClick={() => setExpanded((e) => !e)}
            className="ml-auto px-3 py-2.5 text-ink-400 hover:text-[color:var(--text)]"
            aria-expanded={expanded}
            aria-label={expanded ? "Свернуть содержимое" : "Развернуть содержимое"}
          >
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className={`record-padding overflow-y-auto ${tab === "transcript" ? "max-h-[640px]" : "max-h-[420px]"}`}>
          {tab === "summary" && (
            <div className="space-y-4">

              <h4 className="font-semibold">О чём разговор</h4>
              <p className="summary-copy text-[15px] leading-relaxed">{a?.summary ? readableSpeakers(report?.monologue?a.summary.replace(/SPEAKER_\d+/g,"SPEAKER_00"):a.summary,labels) : "Сводка не сформирована."}</p>
              {!!a?.keywords?.length && (
                <div className="flex flex-wrap gap-1.5 pt-2">
                  {a.keywords.map((k, i) => (
                    <span key={i} className="text-xs px-2 py-1 rounded-full bg-ink-800/60 border border-ink-700 text-[color:var(--text)]">{k}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab==="summary"&&!report?.analysisStale&&a?.summary&&
            <TopicExcerpts segments={segments} labels={labels} timed={hasAudio} summary={a.summary} onOpen={showEvidence}/>}
          {tab === "summary" && !!a?.tasks?.length && (
            <div className="space-y-2 mt-5">
              <h4 className="font-semibold">Задачи</h4>
              {a?.tasks?.length ? a.tasks.map((t, i) => (
                <div key={i} className="rounded-lg border border-ink-700/60 bg-ink-800/30 p-3">
                  <div className="text-sm">{readableSpeakers(t.text,labels)}</div>
                  <div className="flex flex-wrap gap-2 mt-2 text-xs text-ink-400">
                    {t.assignee && <span>👤 {speakerLabel(t.assignee, labels)}</span>}
                    {t.due && <span>📅 {t.due}</span>}
                    {t.timestamp && (
                      <button
                        className="px-2 py-0.5 rounded-full bg-accent/15 text-accent-light hover:bg-accent/25"
                        onClick={() => openTime(parseTimestamp(t.timestamp ?? "0"))}
                      >
                        ▶ {t.timestamp}
                      </button>
                    )}
                  </div>
                  <EvidenceList items={t.evidence} onOpen={showEvidence} />
                </div>
              )) : <div className="text-ink-400 text-sm">Задач не выделено.</div>}
            </div>
          )}

          {tab === "summary" && !!a?.facts?.length && (
            <div className="space-y-2 mt-5">
              <h4 className="font-semibold">Упоминания</h4>
              {a?.facts?.length ? a.facts.map((f, i) => (
                <div key={i} className="rounded-lg border border-ink-700/60 bg-ink-800/30 p-3 flex items-start gap-3">
                  {f.type && <span className="text-[10px] uppercase tracking-wide px-2 py-0.5 rounded-full bg-accent/15 text-accent-light shrink-0">{({PERSON:"Имя",ORG:"Организация",DATE:"Дата",LOCATION:"Место",LOC:"Место",TIME:"Время",MONEY:"Сумма",NUMBER:"Число",PRODUCT:"Продукт",EVENT:"Событие"} as Record<string,string>)[f.type.toUpperCase()]??"Факт"}</span>}
                  <div className="text-sm flex-1 min-w-0 text-[color:var(--text)]">{readableSpeakers(f.text,labels)}<EvidenceList items={f.evidence} onOpen={showEvidence} /></div>
                  {f.timestamp && (
                    <button onClick={() => openTime(parseTimestamp(f.timestamp ?? "0"))} className="text-xs text-accent-light hover:underline shrink-0">
                      ▶ {f.timestamp}
                    </button>
                  )}
                </div>
              )) : <div className="text-ink-400 text-sm">Фактов не выделено.</div>}
            </div>
          )}

          {tab === "transcript" && (
            <SpeakerTranscript chatId={chat.id} bookmarks={chat.bookmarks} durations={a?.speakers} jump={jump} follow={playing&&following} segments={segments} labels={labels} report={report} currentTime={currentTime} onSeek={seekTo} onUpdate={onUpdate} hasAudio={hasAudio} focusIndex={focusIndex} />
          )}
        </div>
      )}
    </div>
  );
}

function TopicExcerpts({segments,labels,timed,summary,onOpen}:{
  segments:Segment[];labels:Record<string,string>;timed:boolean;summary:string;onOpen:(index:number)=>void;
}){
  // Select distinct passages across the timeline with vocabulary shared by the summary.
  const stems=(text:string)=>new Set((text.toLowerCase().replaceAll("ё","е").match(/[а-яa-z]{5,}/gu)??[]).map(w=>w.slice(0,5)));
  const topics=stems(summary);
  const parts=Math.min(3,Math.ceil(segments.length/4));
  const picks=new Map<number,{index:number;score:number}>();
  segments.forEach((s,index)=>{
    const part=Math.floor(index*parts/segments.length);
    const score=[...stems(s.text)].filter(t=>topics.has(t)).length;
    if(score>0 && score>(picks.get(part)?.score??0))picks.set(part,{index,score});
  });
  if(!picks.size)return null;
  return <section className="summary-excerpts">
    <h4 className="font-semibold">Фрагменты по теме</h4>
    {[...picks.values()].map(({index})=>{
      const segment=segments[index];
      return <button key={index} onClick={()=>onOpen(index)}>
        <span>{timed?<><Play size={12}/>{formatTime(segment.start)}</>:"№"+(index+1)}</span>
        <div>{segment.speaker&&<b>{speakerLabel(segment.speaker,labels)} · </b>}{segment.text}</div>
      </button>;
    })}
  </section>;
}

function EvidenceList({ items, onOpen }: { items?: Evidence[]; onOpen: (index: number) => void }) {
  if (!items?.length) return null;
  return <ul className="mt-2 space-y-1">
    {items.map(({ segmentIndex, quote }, index) => <li key={`${segmentIndex}:${index}`}>
      <button type="button" className="text-left text-xs text-accent-light hover:underline" onClick={() => onOpen(segmentIndex)}>«{quote}»</button>
    </li>)}
  </ul>;
}

function formatLanguage(language?: string) {
  const normalized = (language ?? "").toLowerCase();
  if (!normalized) return "Язык не определён";
  if (normalized === "mixed") return "Несколько языков";
  if (normalized === "en" || normalized === "english") return "Английский";
  if (normalized === "ru" || normalized === "russian") return "Русский";
  return normalized.toUpperCase();
}

function parseTimestamp(ts: string): number {
  const m = /^(\d+):(\d+)$/.exec(ts.trim());
  if (!m) return Number(ts) || 0;
  return Number(m[1]) * 60 + Number(m[2]);
}
