import { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import { Play, Pause, ChevronDown, ChevronUp, Smile, Meh, Frown, Edit3, Check, X, RotateCw, Download } from "lucide-react";
import { api, API_BASE, CLIENT_ID, type Chat, type Segment } from "../lib/client";
import { formatTime, speakerColor, speakerLabel } from "../lib/format";

type Tab = "summary" | "tasks" | "facts" | "sentiment" | "transcript";

const SENTIMENT_ICON: Record<string, JSX.Element> = {
  positive: <Smile className="w-4 h-4 text-emerald-400" />,
  neutral: <Meh className="w-4 h-4 text-ink-300" />,
  negative: <Frown className="w-4 h-4 text-rose-400" />,
};

export default function AudioCard({ chat, onUpdate }: { chat: Chat; onUpdate: () => void | Promise<void> }) {
  const audio = chat.audio!;
  const segments: Segment[] = audio.transcript?.segments ?? [];
  const labels = audio.speakerLabels ?? {};
  const a = audio.analysis;
  const hasLongFullText = (audio.transcript?.fullText?.length ?? 0) > 900;

  const [tab, setTab] = useState<Tab>("summary");
  const [expanded, setExpanded] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [editingSpeaker, setEditingSpeaker] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [waveReady, setWaveReady] = useState(false);
  const [refreshingAnalysis, setRefreshingAnalysis] = useState(false);
  const [downloadingAudio, setDownloadingAudio] = useState(false);
  const [fullTextExpanded, setFullTextExpanded] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const pendingSeekRef = useRef<number | null>(null);

  useEffect(() => {
    if (!containerRef.current || wsRef.current) return;
    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: "#3a4666",
      progressColor: "#7c5cff",
      cursorColor: "#a589ff",
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      height: 56,
      url: `${API_BASE}/api/audio/${audio.id}/file`,
      fetchParams: { headers: { "X-Client-Id": CLIENT_ID } },
    });
    wsRef.current = ws;
    setWaveReady(false);
    ws.on("ready", () => {
      setWaveReady(true);
      const pendingSeek = pendingSeekRef.current;
      if (pendingSeek !== null) {
        const dur = ws.getDuration() || audio.durationSec;
        if (dur > 0) {
          ws.seekTo(Math.min(0.999, pendingSeek / dur));
          ws.play();
        }
        pendingSeekRef.current = null;
      }
    });
    ws.on("play", () => setPlaying(true));
    ws.on("pause", () => setPlaying(false));
    ws.on("finish", () => setPlaying(false));
    ws.on("audioprocess", (t) => setCurrentTime(t));
    ws.on("seeking", (t) => setCurrentTime(t));
    ws.on("interaction", () => setCurrentTime(ws.getCurrentTime()));
    return () => {
      ws.destroy();
      wsRef.current = null;
      pendingSeekRef.current = null;
      setWaveReady(false);
    };
  }, [audio.id, audio.durationSec]);

  useEffect(() => {
    const onSeek = (event: Event) => {
      const detail = (event as CustomEvent<{ seconds?: number }>).detail;
      if (typeof detail?.seconds === "number") seekTo(detail.seconds);
    };
    window.addEventListener("audiochat:seek", onSeek as EventListener);
    return () => window.removeEventListener("audiochat:seek", onSeek as EventListener);
  }, []);

  function togglePlay() {
    wsRef.current?.playPause();
  }

  function seekTo(sec: number) {
    const ws = wsRef.current;
    if (!ws) return;
    const dur = ws.getDuration();
    if (waveReady && dur > 0) {
      ws.seekTo(Math.min(0.999, sec / dur));
      ws.play();
      setCurrentTime(sec);
      return;
    }
    pendingSeekRef.current = sec;
  }

  async function saveSpeaker(id: string) {
    const newLabels = { ...labels, [id]: editValue.trim() };
    if (!editValue.trim()) delete newLabels[id];
    await api.patch(`/chats/${chat.id}/speakers`, { labels: newLabels });
    setEditingSpeaker(null);
    onUpdate();
  }

  async function refreshAnalysis() {
    setRefreshingAnalysis(true);
    try {
      await api.post(`/chats/${chat.id}/analyze`);
      await Promise.resolve(onUpdate());
    } catch (e: any) {
      alert(`Ошибка анализа: ${e?.response?.data?.error ?? e?.message}`);
    } finally {
      setRefreshingAnalysis(false);
    }
  }

  async function downloadAudio() {
    setDownloadingAudio(true);
    try {
      const res = await fetch(`${API_BASE}/api/audio/${audio.id}/file`, {
        headers: { "X-Client-Id": CLIENT_ID },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = audio.originalName || "audio";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      alert(`Ошибка скачивания: ${e?.message ?? "unknown error"}`);
    } finally {
      setDownloadingAudio(false);
    }
  }

  return (
    <div className="glass rounded-2xl overflow-hidden border border-ink-700/60">
      <div className="p-5">
        <div className="flex items-start gap-3 mb-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap mb-1">
              <h3 className="font-semibold truncate">{audio.originalName}</h3>
              <span className="text-xs px-2 py-0.5 rounded-full bg-ink-700/80 text-ink-300">
                {formatLanguage(audio.language)}
              </span>
              {audio.diarized && (
                <span className="text-xs px-2 py-0.5 rounded-full bg-accent/20 text-accent-light border border-accent/30">
                  {a?.speakers?.length ?? 0} спикер.
                </span>
              )}
            </div>
            <div className="text-xs text-ink-400">
              {formatTime(audio.durationSec)} · {Math.round(audio.durationSec)} с
            </div>
          </div>
          <button
            onClick={refreshAnalysis}
            disabled={refreshingAnalysis}
            className="shrink-0 h-11 px-3 rounded-xl border border-ink-700/60 hover:bg-ink-800/40 transition text-sm text-ink-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            title="Повторно запустить анализ"
          >
            <RotateCw className={`w-4 h-4 ${refreshingAnalysis ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Обновить анализ</span>
          </button>
          <button
            onClick={downloadAudio}
            disabled={downloadingAudio}
            className="shrink-0 h-11 px-3 rounded-xl border border-ink-700/60 hover:bg-ink-800/40 transition text-sm text-ink-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            title="Скачать аудио"
          >
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">Скачать</span>
          </button>
          <button
            onClick={togglePlay}
            className="shrink-0 w-11 h-11 rounded-xl bg-accent hover:bg-accent-light shadow-glow flex items-center justify-center transition"
          >
            {playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
          </button>
        </div>

        <div ref={containerRef} className="rounded-lg overflow-hidden bg-ink-900/40 mb-2" />
        <div className="text-[11px] text-ink-400 text-right tabular-nums">
          {formatTime(currentTime)} / {formatTime(audio.durationSec)} {!waveReady && "· загрузка волны…"}
        </div>
        {!!audio.transcript?.fullText && (
          <div className="mt-4 rounded-xl border border-ink-700/60 bg-ink-800/30 p-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <div className="text-xs uppercase tracking-wide text-ink-400">Полная расшифровка</div>
              {hasLongFullText && (
                <button
                  onClick={() => setFullTextExpanded((value) => !value)}
                  className="text-xs text-accent-light hover:underline"
                >
                  {fullTextExpanded ? "Свернуть" : "Развернуть"}
                </button>
              )}
            </div>
            <div className={`text-sm leading-7 whitespace-pre-wrap overflow-hidden transition-all ${
              hasLongFullText && !fullTextExpanded ? "max-h-64" : "max-h-[120rem]"
            }`}>{audio.transcript.fullText}</div>
            {hasLongFullText && !fullTextExpanded && (
              <div className="mt-3 h-10 bg-gradient-to-t from-[color:var(--panel)]/95 to-transparent pointer-events-none -mx-1 -mb-1" />
            )}
          </div>
        )}
      </div>

      <div className="border-t border-ink-700/60 px-5">
        <div className="flex flex-wrap gap-1 -mb-px">
          {(["summary", "tasks", "facts", "sentiment", "transcript"] as Tab[]).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-3 py-2.5 text-sm border-b-2 transition ${
                tab === t
                  ? "border-accent text-[color:var(--text)]"
                  : "border-transparent text-ink-400 hover:text-[color:var(--text)]"
              }`}
            >
              {t === "summary" && "Сводка"}
              {t === "tasks" && `Задачи${a?.tasks?.length ? ` · ${a.tasks.length}` : ""}`}
              {t === "facts" && `Факты${a?.facts?.length ? ` · ${a.facts.length}` : ""}`}
              {t === "sentiment" && "Эмоции"}
              {t === "transcript" && "Транскрипт"}
            </button>
          ))}
          <button
            onClick={() => setExpanded((e) => !e)}
            className="ml-auto px-3 py-2.5 text-ink-400 hover:text-[color:var(--text)]"
            title={expanded ? "Свернуть" : "Развернуть"}
          >
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="p-5 max-h-[420px] overflow-y-auto">
          {tab === "summary" && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-sm">
                {SENTIMENT_ICON[a?.sentimentOverall ?? "neutral"]}
                <span className="text-[color:var(--text)]">Общая тональность: <b>{a?.sentimentOverall ?? "neutral"}</b></span>
              </div>
              <p className="text-[15px] leading-relaxed">{a?.summary || "Сводка не сформирована."}</p>
              {!!a?.keywords?.length && (
                <div className="flex flex-wrap gap-1.5 pt-2">
                  {a.keywords.map((k, i) => (
                    <span key={i} className="text-xs px-2 py-1 rounded-full bg-ink-800/60 border border-ink-700 text-[color:var(--text)]">{k}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "tasks" && (
            <div className="space-y-2">
              {a?.tasks?.length ? a.tasks.map((t, i) => (
                <div key={i} className="rounded-lg border border-ink-700/60 bg-ink-800/30 p-3">
                  <div className="text-sm">{t.text}</div>
                  <div className="flex flex-wrap gap-2 mt-2 text-xs text-ink-400">
                    {t.assignee && <span>👤 {t.assignee}</span>}
                    {t.due && <span>📅 {t.due}</span>}
                    {t.timestamp && (
                      <button
                        className="px-2 py-0.5 rounded-full bg-accent/15 text-accent-light hover:bg-accent/25"
                        onClick={() => seekTo(parseTimestamp(t.timestamp ?? "0"))}
                      >
                        ▶ {t.timestamp}
                      </button>
                    )}
                  </div>
                </div>
              )) : <div className="text-ink-400 text-sm">Задач не выделено.</div>}
            </div>
          )}

          {tab === "facts" && (
            <div className="space-y-2">
              {a?.facts?.length ? a.facts.map((f, i) => (
                <div key={i} className="rounded-lg border border-ink-700/60 bg-ink-800/30 p-3 flex items-start gap-3">
                  {f.type && <span className="text-[10px] uppercase tracking-wide px-2 py-0.5 rounded-full bg-accent/15 text-accent-light shrink-0">{f.type}</span>}
                  <div className="text-sm flex-1 text-[color:var(--text)]">{f.text}</div>
                  {f.timestamp && (
                    <button onClick={() => seekTo(parseTimestamp(f.timestamp ?? "0"))} className="text-xs text-accent-light hover:underline shrink-0">
                      ▶ {f.timestamp}
                    </button>
                  )}
                </div>
              )) : <div className="text-ink-400 text-sm">Фактов не выделено.</div>}
            </div>
          )}

          {tab === "sentiment" && (
            <div className="space-y-2">
              {a?.sentimentTimeline?.length ? a.sentimentTimeline.map((s, i) => (
                <div key={i} className="flex items-center gap-3 text-sm">
                  <button onClick={() => seekTo(s.start)} className="font-mono text-accent-light hover:underline w-20">
                    {formatTime(s.start)}
                  </button>
                  <span className={`px-2 py-0.5 rounded-full text-xs ${
                    s.label === "positive" ? "bg-emerald-500/20 text-[color:var(--text)]"
                    : s.label === "negative" ? "bg-rose-500/20 text-[color:var(--text)]"
                    : "bg-slate-500/15 text-ink-300"
                  }`}>{s.label}</span>
                  <div className="flex-1 h-1.5 rounded-full bg-ink-800">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${Math.round((s.score ?? 0.5) * 100)}%` }} />
                  </div>
                </div>
              )) : <div className="text-ink-400 text-sm">Динамика эмоций недоступна.</div>}
            </div>
          )}

          {tab === "transcript" && (
            <div className="space-y-2">
              {!!a?.speakers?.length && (
                <div className="flex flex-wrap gap-2 mb-3 pb-3 border-b border-ink-700/60">
                  {a.speakers.map((sp) => (
                    <div key={sp.id} className={`text-xs px-2 py-1 rounded-full border flex items-center gap-1 ${speakerColor(sp.id)}`}>
                      {editingSpeaker === sp.id ? (
                        <>
                          <input
                            value={editValue}
                            onChange={(e) => setEditValue(e.target.value)}
                            className="bg-transparent outline-none w-24 text-xs"
                            autoFocus
                          />
                          <button onClick={() => saveSpeaker(sp.id)}><Check className="w-3 h-3" /></button>
                          <button onClick={() => setEditingSpeaker(null)}><X className="w-3 h-3" /></button>
                        </>
                      ) : (
                        <>
                          <span>{speakerLabel(sp.id, labels)}</span>
                          <span className="opacity-60">· {Math.round(sp.talkTimeSec)}с</span>
                          <button
                            onClick={() => { setEditingSpeaker(sp.id); setEditValue(labels[sp.id] ?? ""); }}
                            className="opacity-60 hover:opacity-100"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {segments.map((s, i) => {
                const active = currentTime >= s.start && currentTime < s.end;
                return (
                  <div
                    key={i}
                    onClick={() => seekTo(s.start)}
                    className={`flex gap-3 p-2 rounded-lg cursor-pointer transition ${
                      active ? "bg-accent/15 border border-accent/30" : "hover:bg-ink-800/40 border border-transparent"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        seekTo(s.start);
                      }}
                      className="shrink-0 w-14 text-left font-mono text-xs text-accent-light tabular-nums pt-0.5 hover:underline"
                    >
                      {formatTime(s.start)}
                    </button>
                    {s.speaker && (
                      <div className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded border h-fit ${speakerColor(s.speaker)}`}>
                        {speakerLabel(s.speaker, labels)}
                      </div>
                    )}
                    <div className="text-sm flex-1">{s.text}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function formatLanguage(language?: string) {
  const normalized = (language ?? "").toLowerCase();
  if (!normalized) return "?";
  if (normalized === "en" || normalized === "english") return "ENGLISH";
  if (normalized === "ru" || normalized === "russian") return "RUSSIAN";
  return normalized.toUpperCase();
}

function parseTimestamp(ts: string): number {
  const m = /^(\d+):(\d+)$/.exec(ts.trim());
  if (!m) return Number(ts) || 0;
  return Number(m[1]) * 60 + Number(m[2]);
}
