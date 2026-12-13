import { Link } from "react-router-dom";
import { formatTime,speakerTone,speakerLabel } from "../lib/format";
import { useEffect, useState } from "react";
import { AudioLines, Clock3, FileText, MessageSquare, type LucideIcon } from "lucide-react";
import { api, apiError } from "../lib/client";
import { formatDuration } from "../lib/format";

type Stats = {
  messages: number;
  audios: number;
  transcripts: number;
  totalDurationSec: number;
  conversations:Array<{id:string;title:string;duration:number;bookmarks:number;speakers:Array<{id:string;seconds:number;name:string|null}>}>;
  topKeywords: Array<{ keyword: string; count: number }>;
  activityByDay: Record<string, number>;
};

const dayFormat = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", timeZone: "UTC" });

function lastTwoWeeks(counts: Stats["activityByDay"]) {
  return Array.from({ length: 14 }, (_, index) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - 13 + index);
    const key = date.toISOString().slice(0, 10);
    return { key, label: dayFormat.format(date), count: counts[key] ?? 0 };
  });
}

export default function DashboardPage() {
  const [stats, setStats] = useState<Stats>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api.get<Stats>("/stats", { signal: controller.signal }).then(({ data }) => setStats(data))
      .catch((cause) => {
        if (!controller.signal.aborted) setError(apiError(cause, "Не удалось получить статистику."));
      });
    const refresh=()=>setAttempt(n=>n+1);
    window.addEventListener("audiochat:records-changed",refresh);
    window.addEventListener("audiochat:dialogs-changed",refresh);
    return () => {
      controller.abort();
      window.removeEventListener("audiochat:records-changed",refresh);
      window.removeEventListener("audiochat:dialogs-changed",refresh);
    };
  }, [attempt]);

  const days = lastTwoWeeks(stats?.activityByDay ?? {});
  const maxDay = Math.max(1, ...days.map((day) => day.count));
  const [selected,setSelected]=useState("");
  const record=stats?.conversations.find(c=>c.id===selected)??stats?.conversations.find(c=>c.speakers.length>1)??stats?.conversations[0];
  const speech=record?.speakers.reduce((sum,s)=>sum+s.seconds,0)??0;
  return <div className="page-scroll">
    <div className="workspace-page">
      <header className="workspace-heading">
        <h1>Статистика</h1>
        <p>Активность за две недели и время речи участников.</p>
      </header>
      {error ? <div role="alert" className="workspace-error flex flex-wrap items-center justify-between gap-2">
        {error}<button className="workspace-secondary" onClick={() => { setError(""); setAttempt(attempt + 1); }}>Повторить</button>
      </div> : !stats ? <p role="status" className="workspace-muted">Загружаем статистику…</p> : <>
        <div className="metric-grid">
          <Metric icon={FileText} label="Транскрипты" value={stats.transcripts} />
          <Metric icon={AudioLines} label="Аудиозаписи" value={stats.audios} />
          <Metric icon={Clock3} label="Длительность" value={formatDuration(stats.totalDurationSec)} />
          <Metric icon={MessageSquare} label="Сообщения" value={stats.messages} />
        </div>
        <div className="workspace-grid insights mt-4">
          <section className="workspace-panel settings-panel">
            <h2 className="workspace-section-title">Новые записи за 14 дней</h2>
            {days.some((day) => day.count) ? <>
              <ol className="activity-chart" aria-label="Число записей по дням">
                {days.map((day) => <li key={day.key} title={`${day.label} · ${day.count}`}>
                  <span className="sr-only">{day.label} · {day.count}</span>
                  <span className={day.count ? "activity-bar" : "activity-bar empty"} aria-hidden="true" style={{ height: day.count ? `${day.count / maxDay * 100}%` : "3px" }} />
                </li>)}
              </ol>
              <p className="flex justify-between workspace-muted text-xs mt-2"><span>{days[0].label}</span><span>{days.at(-1)?.label}</span></p>
            </> : <Empty>За последние две недели записей пока нет.</Empty>}
          </section>
          <section className="workspace-panel settings-panel">
            <h2 className="workspace-section-title">Кто сколько говорил</h2>
            {record?<div className="talk-shares">
              <select aria-label="Запись для статистики" className="workspace-input" value={record.id} onChange={e=>setSelected(e.target.value)}>
                {stats.conversations.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
              {speech>0?<><div className="speech-strip" aria-hidden="true">{record.speakers.map(s=><i key={s.id} style={{flex:s.seconds,background:speakerTone(s.id)}}/>)}</div>
              {record.speakers.map(s=><div className="speech-row" key={s.id}>
                <i style={{background:speakerTone(s.id)}}/><span>{s.name||speakerLabel(s.id)}</span>
                <time>{formatTime(Math.round(s.seconds))}</time><b>{Math.round(100*s.seconds/speech)}%</b>
              </div>)}
              <small>Доли рассчитаны по времени речи распознанных участников.</small></>:<Empty>Для этой записи нет разметки голосов.</Empty>}
              <Link to={"/chats/"+record.id}>Открыть запись · {formatTime(record.duration)} ↗</Link>
            </div>:<Empty>Добавьте аудиозапись, чтобы сравнить время речи.</Empty>}
          </section>
        </div>
        {!!stats.topKeywords.length&&<section className="workspace-panel settings-panel mt-4">
          <h2 className="workspace-section-title">Ключевые слова</h2>
          {stats.topKeywords.length ? <ul className="stat-keywords">
            {stats.topKeywords.map(({ keyword, count }) => <li key={keyword}><span>{keyword}</span><strong>{count}</strong></li>)}
          </ul> : <Empty>В готовых отчётах пока нет ключевых слов.</Empty>}
        </section>}
      </>}
    </div>
  </div>;
}

function Empty({ children }: { children: string }) {
  return <p className="workspace-muted text-sm mt-4">{children}</p>;
}

function Metric({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string | number }) {
  return <div className="workspace-panel metric">
    <Icon size={17} /><span>{label}</span><strong>{value}</strong>
  </div>;
}
