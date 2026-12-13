import { useEffect, useState } from "react";
import { Check, Copy, Download, Save, Trash2 } from "lucide-react";
import { api, apiError, CLIENT_ID, notifyRecordsChanged } from "../lib/client";
import ConnectionOverview from "../components/ConnectionOverview";

type User = { displayName: string | null };

export default function ProfilePage() {
  const [name, setName] = useState("");
  const [originalName, setOriginalName] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [restoreId,setRestoreId]=useState("");
  async function restore(event:React.FormEvent){
    event.preventDefault();
    const id=restoreId.trim();
    if(!id||id===CLIENT_ID)return;
    if(!confirm("Открыть другую рабочую область? Для возврата понадобится текущий идентификатор. Сохраните его заранее."))return;
    setBusy(true);
    try{
      await api.post("/workspace/verify",{id});
      localStorage.setItem("clientId",id);
      location.assign("/");
    }catch(error){
      setFeedback({level:"error",text:apiError(error,"Не удалось открыть рабочую область.")});
    }finally{setBusy(false);}
  }
  const [feedback, setFeedback] = useState<{ level: "success" | "error"; text: string }>();

  useEffect(() => {
    const controller = new AbortController();
    api.get<User>("/me", { signal: controller.signal }).then(({ data }) => {
      setName(data.displayName ?? "");
      setOriginalName(data.displayName ?? "");
      setReady(true);
    }).catch(() => {
      if (!controller.signal.aborted) setFeedback({ level: "error", text: "Не удалось загрузить профиль." });
    });
    return () => controller.abort();
  }, []);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const { data } = await api.patch<User>("/me", { displayName: name });
      setName(data.displayName ?? "");
      setOriginalName(data.displayName ?? "");
      setFeedback({ level: "success", text: "Имя сохранено." });
    } catch (error) {
      setFeedback({ level: "error", text: apiError(error, "Не удалось сохранить имя.") });
    } finally {
      setBusy(false);
    }
  }

  async function copyId() {
    try {
      await navigator.clipboard.writeText(CLIENT_ID);
      setFeedback({ level: "success", text: "Идентификатор скопирован." });
    } catch {
      setFeedback({ level: "error", text: "Не удалось скопировать идентификатор." });
    }
  }

  async function exportData() {
    setBusy(true);
    try {
      const { data } = await api.get<Blob>("/export", { responseType: "blob" });
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = "audiochat-export.zip";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback({ level: "success", text: "Экспорт подготовлен." });
    } catch {
      setFeedback({ level: "error", text: "Не удалось экспортировать данные." });
    } finally {
      setBusy(false);
    }
  }

  async function clearAll() {
    if (!confirm("Удалить все записи, транскрипты, диалоги общего чата и сообщения? Действие необратимо.")) return;
    setBusy(true);
    try {
      await api.delete("/chats");
      localStorage.removeItem("echo-chat-" + CLIENT_ID);
      notifyRecordsChanged();
      setFeedback({ level: "success", text: "История удалена." });
    } catch (error) {
      setFeedback({ level: "error", text: apiError(error, "Не удалось очистить историю.") });
    } finally {
      setBusy(false);
    }
  }

  return <div className="page-scroll">
    <div className="workspace-page">
      <header className="workspace-heading">
        <h1>Настройки</h1>
        <p>Подключения, профиль и данные рабочей области.</p>
      </header>
      <div id="connections" className="mb-4"><ConnectionOverview details /></div>
      <div className="workspace-grid">
        <section className="workspace-panel settings-panel">
          <h2 className="workspace-section-title mb-4">Профиль</h2>
          <form onSubmit={save}>
            <label className="block text-sm workspace-muted mb-1" htmlFor="profile-name">Отображаемое имя</label>
            <div className="flex flex-wrap gap-2">
              <input id="profile-name" className="workspace-input flex-1 min-w-[130px]" value={name} maxLength={60}
                disabled={!ready || busy} onChange={(event) => setName(event.target.value)} placeholder="Ваше имя" />
              <button className="workspace-primary" disabled={!ready || busy || name === originalName}><Save size={15} /> Сохранить</button>
            </div>
          </form>
          <label className="block text-sm workspace-muted mt-4 mb-1" htmlFor="workspace-id">Идентификатор рабочей области</label>
          <div className="flex gap-2">
            <input id="workspace-id" className="workspace-input flex-1" type="password" value={CLIENT_ID} readOnly />
            <button className="workspace-secondary" type="button" onClick={() => void copyId()} aria-label="Скопировать идентификатор"><Copy size={15} /></button>
          </div>
          <p className="workspace-muted mt-2 text-xs">Сохраните идентификатор отдельно. Он открывает доступ к записям и диалогам в этой базе. Не передавайте его другим людям.</p>
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer">Восстановить доступ по идентификатору</summary>
            <form onSubmit={restore} className="flex flex-wrap gap-2 mt-3">
              <input aria-label="Идентификатор для восстановления" autoComplete="off" type="password" className="workspace-input flex-1" placeholder="Сохранённый идентификатор" maxLength={128} value={restoreId} onChange={e=>setRestoreId(e.target.value)}/>
              <button disabled={busy||!restoreId.trim()||restoreId.trim()===CLIENT_ID} className="workspace-secondary">Открыть</button>
            </form>
          </details>
        </section>
        <section className="workspace-panel settings-panel">
          <h2 className="workspace-section-title mb-4">Данные</h2>
          <p className="text-sm workspace-muted mb-3">В ZIP войдут транскрипты, сообщения и диалоги общего чата со ссылками на источники. Аудиофайлы скачиваются отдельно.</p>
          <div className="flex flex-wrap gap-2">
            <button className="workspace-secondary" type="button" disabled={busy} onClick={() => void exportData()}><Download size={15} /> Экспортировать</button>
            <button className="workspace-secondary danger-action" type="button" disabled={busy} onClick={() => void clearAll()}><Trash2 size={15} /> Очистить историю</button>
          </div>
        </section>
      </div>
      {feedback ? <p role={feedback.level === "error" ? "alert" : "status"} className={feedback.level === "error" ? "workspace-error mt-4" : "workspace-success flex items-center gap-2 mt-4"}>
        {feedback.level === "success" ? <Check size={16} /> : null}{feedback.text}
      </p> : null}
    </div>
  </div>;
}
