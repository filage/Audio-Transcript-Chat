import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AudioLines, Ellipsis, Loader2, RotateCw, UserRound, Undo2 } from "lucide-react";
import { api, apiError, notifyRecordsChanged, type Connections } from "../lib/client";

type Props = {
  chatId: string;
  hasAudio: boolean;
  refreshing: boolean;
  onAnalyze: () => Promise<void>;
  onError: (message:string) => void;
  single: boolean;
  canMerge: boolean;
  onUpdate: () => void | Promise<void>;
};

export default function RecordingActions({chatId,hasAudio,refreshing,onAnalyze,onError,single,canMerge,onUpdate}:Props) {
  const box=useRef<HTMLDetailsElement>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const navigate=useNavigate();
  const [settings,setSettings]=useState<Connections|null>(null);
  const [message,setMessage]=useState("");
  const [starting,setStarting]=useState(false);
  const [language,setLanguage]=useState("");
  const cloud=settings?.transcriptionProvider==="soniox";

  function closeMenu(){
    if(box.current) {
      box.current.open=false;
      box.current.querySelector("summary")?.focus();
    }
  }

  async function toggleSpeaker(){
    closeMenu();
    setStarting(true);
    onError("");
    try {
      await api.patch("/chats/"+chatId+"/monologue",{enabled:!single});
      await onUpdate();
      notifyRecordsChanged();
    } catch (error) {
      onError(apiError(error,"Не удалось обновить разметку говорящих."));
    } finally {setStarting(false);}
  }

  async function prepare(){
    closeMenu();
    setSettings(null);
    setLanguage("");
    setMessage("");
    dialog.current?.showModal();
    try {
      const {data}=await api.get<Connections>("/connections");
      setSettings(data);
      if(data.transcriptionProvider==="soniox"&&data.soniox.state==="missing")
        setMessage("Для Soniox нужен ключ. Проверьте настройки обработки.");
      if(data.transcriptionProvider==="local"&&data.local.state==="unavailable")
        setMessage("Локальная обработка недоступна. Проверьте подключение в настройках.");
    } catch (error) {
      setMessage(apiError(error,"Не удалось проверить настройки. Попробуйте ещё раз."));
    }
  }

  async function start(){
    if(!settings||starting||message)return;
    setStarting(true);
    onError("");
    try {
      const {data}=await api.post<{id:string}>("/chats/"+chatId+"/recognize",
        {provider:settings.transcriptionProvider,language:language||undefined},{timeout:120000});
      notifyRecordsChanged();
      if(dialog.current?.open){
        dialog.current.close();
        navigate("/chats/"+data.id);
      }
    } catch(error) {
      setMessage(apiError(error,"Не удалось начать распознавание. Исходная запись сохранена."));
    } finally {setStarting(false);}
  }

  return <>
    <details ref={box} className="export-box recording-actions"
      onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}}
      onKeyDown={e=>{if(e.key==="Escape")closeMenu();}}>
      <summary className="workspace-secondary" aria-label="Действия с записью" title="Действия с записью">
        {refreshing||starting?<Loader2 size={18} className="animate-spin"/>:<Ellipsis size={20}/>}
      </summary>
      <div className="export-menu">
        {hasAudio&&(single||canMerge)&&<button type="button" disabled={starting||refreshing} onClick={toggleSpeaker}>
          {single?<Undo2 size={17}/>:<UserRound size={17}/>}
          <span>{single?"Вернуть разделение голосов":"Один спикер"}
            <small>{single?"Восстановить прежнюю разметку":"Объединить голоса без повторного распознавания. Можно отменить."}</small>
          </span>
        </button>}
        {hasAudio&&<button type="button" disabled={starting||refreshing} onClick={prepare}>
          <AudioLines size={17}/><span>Распознать заново<small>Текст, разделение голосов и анализ</small></span>
        </button>}
        <button type="button" disabled={starting||refreshing} onClick={()=>{closeMenu();void onAnalyze();}}>
          <RotateCw size={17}/><span>Обновить анализ<small>Только раздел «Главное» по текущему тексту</small></span>
        </button>
      </div>
    </details>
    <dialog ref={dialog} className="repeat-dialog" aria-labelledby="repeat-heading" onCancel={e=>{if(starting)e.preventDefault();}}>
      <h2 id="repeat-heading">Распознать заново?</h2>
      <p>Создадим отдельную версию из сохранённого аудио. В ней заново определим говорящих, распознаем речь и подготовим анализ.</p>
      <p>Исходная запись, правки, закладки и переписка останутся на месте.</p>
      <label className="grid gap-2 text-sm">{cloud?"Подсказка языка для Soniox":"Язык записи"}
        <select className="workspace-input w-full" disabled={starting} value={language} onChange={e=>setLanguage(e.target.value)}>
          <option value="">Определить автоматически</option>
          <option value="ru">Русский</option>
          <option value="en">Английский</option>
        </select>
      </label>
      <div role="status" className={message?"workspace-error":"repeat-info"}>
        {message||(!settings?"Проверяем настройки…":<>
          {cloud?"Аудио отправится в Soniox. Возможна повторная оплата.":"Распознавание на этом компьютере."}
          {settings.openRouter.state!=="missing"?" Для анализа текст отправится в OpenRouter.":" ИИ-анализ недоступен без ключа OpenRouter."}
        </>)}
      </div>
      <div className="repeat-buttons">
        <button className="workspace-secondary" disabled={starting} onClick={()=>dialog.current?.close()}>Отмена</button>
        <button className="workspace-primary" disabled={starting||!settings||!!message} onClick={start}>
          {starting?"Запускаем…":"Распознать заново"}
        </button>
      </div>
    </dialog>
  </>;
}
