import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, AudioLines, Brain, Loader2 } from "lucide-react";
import { api, apiError, type Connections, type Connector } from "../lib/client";

const statusText: Record<Connector["state"], string> = {
  missing: "Нет ключа",
  configured: "Ключ указан",
  reachable: "Ключ принят",
  denied: "Нет доступа",
  unavailable: "Недоступен",
};

export default function ConnectionOverview({ details = false, onLoaded }: { details?: boolean; onLoaded?:(data:Connections)=>void }) {
  const [connections, setConnections] = useState<Connections | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    api.get<Connections>("/connections", { signal: controller.signal }).then(({ data }) => {
      if(controller.signal.aborted)return;
      onLoaded?.(data);
      setConnections((current) => current?.checkedAt ? current : data);
    }).catch(() => {
      if (!controller.signal.aborted) setError("Сервер приложения недоступен.");
    });
    return () => controller.abort();
  }, [onLoaded]);

  async function chooseMode(mode:string){
    setBusy(true);setError("");
    try{
      const {data}=await api.patch<{audioMode:string}>("/me/audio-mode",{mode});
      setConnections(c=>c?{...c,transcriptionProvider:data.audioMode}:c);
    }catch(cause){setError(apiError(cause,"Не удалось сохранить режим."));}
    finally{setBusy(false);}
  }
  async function check() {
    setBusy(true);
    setError("");
    try {
      const { data } = await api.post<Connections>("/connections/check");
      setConnections(data);
    } catch (cause) {
      setError(apiError(cause, "Не удалось проверить подключения."));
    } finally {
      setBusy(false);
    }
  }

  const rows = [
    { key: "local" as const, title: "Локальная обработка", purpose: "faster-whisper и ECAPA-TDNN", Icon: AudioLines },
    { key: "soniox" as const, title: "Soniox", purpose: "Распознавание и разделение голосов", Icon: AudioLines },
    { key: "openRouter" as const, title: "OpenRouter", purpose: "Агенты анализа и ответы на вопросы", Icon: Brain },
  ];

  return <section className="workspace-panel settings-panel" aria-label="Подключения">
    <div className="flex items-start justify-between gap-2">
      <h2 className="workspace-section-title">Настройки разработчика</h2>
      {!details ? <Link className="archive-source-open" to="/profile#connections">Настроить <ArrowUpRight size={14} /></Link> : null}
    </div>
    {details&&connections&&<div className="developer-mode">
      <div><label htmlFor="audio-provider">Режим обработки</label>
        <p>Для новых записей в этой рабочей области. Язык определяется автоматически.</p></div>
      <select id="audio-provider" className="workspace-input" disabled={busy} value={connections.transcriptionProvider}
        onChange={event=>void chooseMode(event.target.value)}>
        <option value="local">Локально · Whisper + ECAPA</option>
        <option value="soniox" disabled={connections.soniox.state==="missing"}>Soniox · облачная обработка{connections.soniox.state==="missing"?" (нет ключа)":""}</option>
      </select>
    </div>}
    <div className="mt-2" aria-live="polite">
      {rows.map(({ key, title, purpose, Icon }) => {
        const status = connections?.[key];
        const modifier = status?.state === "reachable" ? "ok" : status && ["missing", "denied", "unavailable"].includes(status.state) ? "attention" : "";
        return <div className="connection-row" key={key}>
          <Icon size={17} aria-hidden="true" />
          <div className="min-w-0 grow">
            <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5"><b>{title}</b>{status ? <span className={`status-pill ${modifier}`}>{key === "local" && status.state === "reachable" ? "Сервис запущен" : key === "local" && status.state === "configured" ? "Нужна проверка" : statusText[status.state]}</span> : null}</div>
            <p>{purpose}</p>
            {details && status ? <p className="break-words mt-1">{status.detail} <span className="font-mono">{status.model}</span></p> : null}
          </div>
        </div>;
      })}
    </div>
    {error ? <p role="alert" className="workspace-error mt-3">{error}</p> : null}
    {details ? <>
      <p className="workspace-muted text-sm mt-3">Для Soniox и OpenRouter укажите ключи в <code>backend/.env</code> и перезапустите сервер приложения.</p>
      <div className="flex flex-wrap items-center gap-2 mt-3">
        <button className="workspace-primary" type="button" disabled={busy} onClick={() => void check()}>
          {busy ? <Loader2 size={16} className="animate-spin" /> : null} Проверить подключения
        </button>
        <a className="workspace-secondary" href="https://console.soniox.com/" target="_blank" rel="noreferrer">Soniox Console <ArrowUpRight size={14} /></a>
        <a className="workspace-secondary" href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">Ключи OpenRouter <ArrowUpRight size={14} /></a>
      </div>
    </> : null}
  </section>;
}
