import { StageMeter } from "../components/StageMeter";
import { Youtube, Link2 } from "lucide-react";
import { PreviewPlayer } from "../components/RecordingWave";
import { SoundArt } from "../components/SoundArt";
import { ListChecks, Sparkles, Lightbulb, MessagesSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useDropzone } from "react-dropzone";
import { ArrowUpRight, AudioLines, FileText, Send, Upload, Loader2, Mic, Square } from "lucide-react";
import { api, apiError, notifyRecordsChanged, streamMessage, type Chat, type Connections, type Message } from "../lib/client";

import AudioCard from "../components/AudioCard";
import MessageBubble from "../components/MessageBubble";
import { formatTime } from "../lib/format";


export default function ChatPage() {
  const { chatId } = useParams();
  return <ChatWorkspace key={chatId ?? "home"} chatId={chatId} />;
}



function ChatWorkspace({ chatId }: { chatId?: string }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const segmentParameter = searchParams.get("segment") ?? "";
  const initialSegment = /^\d{1,9}$/.test(segmentParameter) ? Number(segmentParameter) : undefined;
  const [chat, setChat] = useState<Chat | null>(null);
  const [loading, setLoading] = useState(Boolean(chatId));
  const [uploading, setUploading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [streamContent, setStreamContent] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState("");
  const [questionError, setQuestionError] = useState("");
  const [text, setText] = useState("");
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [importMode, setImportMode] = useState<"audio" | "text" | "youtube">("audio");
  const [videoLink,setVideoLink]=useState("");
  useEffect(()=>setImportError(""),[importMode]);
  const [connections,setConnections]=useState<Connections|null>(null);
  const [file,setFile]=useState<File|null>(null);
  const [title,setTitle]=useState("");
  const [progress,setProgress]=useState(0);
  const [offline,setOffline]=useState(false);
  useEffect(()=>{
    if(chatId)return;
    const controller=new AbortController();
    api.get<Connections>("/connections",{signal:controller.signal}).then(r=>setConnections(r.data)).catch(()=>{});
    return ()=>controller.abort();
  },[chatId]);
  const maxMb=connections?.maxUploadMb??1024;
  const tooBig=!!file && file.size>maxMb*1024*1024;
  const audioMode=connections?.transcriptionProvider==="soniox"?"soniox":"local";
  const missingKey=audioMode==="soniox"&&connections?.soniox.state==="missing";
  const [importTitle, setImportTitle] = useState("");
  const [importText, setImportText] = useState("");
  const [loadError, setLoadError] = useState("");
  const [importError, setImportError] = useState("");
  const [retrying, setRetrying] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const questionRequest = useRef<AbortController | null>(null);
  const microphoneRequest = useRef<AbortController | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);

  async function load(silent = false) {
    if (!chatId) {
      setChat(null);
      return;
    }
    if (!silent) {
      setLoading(true);
      setLoadError("");
    }
    try {
      const { data } = await api.get<Chat>(`/chats/${chatId}`);
      setChat(data);
      return true;
    } catch (error) {
      if (!silent) setLoadError(apiError(error, "Не удалось открыть запись. Проверьте, что сервер запущен."));
      return false;
    } finally {
      if (!silent) setLoading(false);
    }
  }

  async function uploadAudioFile(file: File) {
    if(uploading||tooBig||!title.trim()||missingKey)return;
    setProgress(0);
    setUploading(true);
    setImportError("");
    try {
      const id = await ensureChat();
      const form = new FormData();
      form.append("file", file);
      form.append("title",title.trim());
      form.append("transcriptionProvider", audioMode);
      await api.post(`/chats/${id}/audio?background=1`, form, {
        headers: { "Content-Type": "multipart/form-data" },
        onUploadProgress:e=>{if(e.total)setProgress(Math.round(e.loaded*100/e.total));},
        timeout: 120 * 60 * 1000,
      });
      notifyRecordsChanged();
      if (!chatId) navigate(`/chats/${id}`, { replace: true });
      else await load();
    } catch (e: any) {
      setImportError(apiError(e, "Не удалось загрузить аудиофайл."));
    } finally {
      setUploading(false);
    }
  }

  async function importYoutube(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(uploading || missingKey || !videoLink.trim())return;
    setUploading(true);
    setImportError("");
    try {
      const {data}=await api.post<{id:string}>("/chats/youtube",{url:videoLink.trim(),provider:audioMode});
      notifyRecordsChanged();
      navigate("/chats/"+data.id,{replace:true});
    } catch (error) {
      setImportError(apiError(error,"Не удалось добавить видео. Проверьте ссылку."));
    } finally {setUploading(false);}
  }

  async function importTranscript(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (uploading || !importTitle.trim() || !importText.trim()) return;
    setUploading(true);
    setImportError("");
    try {
      const id = await ensureChat();
      await api.post(`/chats/${id}/transcript?background=1`, { title: importTitle, text: importText });
      notifyRecordsChanged();
      if (!chatId) navigate(`/chats/${id}`, { replace: true });
      else await load();
    } catch (error: any) {
      setImportError(apiError(error, "Не удалось импортировать транскрипт."));
    } finally {
      setUploading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [chatId]);

  const currentJob = chat?.processingJob;
  const processing = currentJob?.status === "queued" || currentJob?.status === "running";
  useEffect(() => {
    if (!processing) return;
    const previous = document.title;
    document.title = "Обработка · Эхо";
    return () => { document.title = previous; };
  }, [processing]);
  useEffect(() => {
    if (!processing) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      const ok=await load(true);
      if(active)setOffline(!ok);
      if (active) timer = window.setTimeout(poll, 1500);
    };
    timer = window.setTimeout(poll, 1000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [processing, chatId]);

  async function retryProcessing() {
    if (!chatId || retrying) return;
    setRetrying(true);
    setImportError("");
    try {
      await api.post(`/chats/${chatId}/processing/retry`);
      await load(true);
    } catch (error: any) {
      setImportError(error?.response?.data?.error ?? "Не удалось повторить обработку.");
    } finally {
      setRetrying(false);
    }
  }

  useEffect(() => {
    if (!pendingQuestion || !scrollRef.current) return;
    const scroller = matchMedia("(max-width: 1149px)").matches
      ? scrollRef.current.closest(".detail-page") : scrollRef.current;
    scroller?.scrollTo({top:scroller.scrollHeight});
  }, [pendingQuestion, streamContent]);

  useEffect(() => {
    if (!recording) return;
    const interval = window.setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(interval);
  }, [recording]);

  useEffect(() => {
    return () => {
      questionRequest.current?.abort();
      microphoneRequest.current?.abort();
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        recorder.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  async function ensureChat(): Promise<string> {
    if (chatId) return chatId;
    if (chat && !chat.audioId && !(chat.messages?.length)) return chat.id;
    const { data } = await api.post<Chat>("/chats");
    return data.id;
  }

  const onDrop = (files: File[]) => {
    if(!files.length)return;
    setImportError("");
    setFile(files[0]);
    setTitle(files[0].name.replace(/\.[^.]+$/,"").slice(0,120));
  };

  async function toggleRecording() {
    if (recording) {
      mediaRecorderRef.current?.stop();
      return;
    }
    if (microphoneRequest.current) return;
    setImportError("");
    const request = new AbortController();
    microphoneRequest.current = request;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (request.signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStreamRef.current = stream;
      recordChunksRef.current = [];
      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordChunksRef.current.push(event.data);
      };
      recorder.onstop = async () => {
        setRecording(false);
        setRecordSeconds(0);
        const blob = new Blob(recordChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        recordChunksRef.current = [];
        mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
        if (blob.size === 0) { setImportError("Микрофон не записал звук. Попробуйте ещё раз."); return; }
        const file = new File([blob], buildRecordingFileName(blob.type.includes("mp4") ? "m4a" : "webm"), { type: blob.type });
        onDrop([file]);
      };
      recorder.start();
      setRecordSeconds(0);
      setRecording(true);
    } catch (e: any) {
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
      if (!request.signal.aborted) setImportError("Не удалось включить микрофон. Проверьте разрешение в браузере.");
    } finally {
      microphoneRequest.current = null;
    }
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    onDropRejected: items => setImportError(items.some(i=>!i.file.size)?"Файл пуст. Выберите другую запись.":"Выберите один аудиофайл в поддерживаемом формате."),
    accept: {
      "audio/*": [".mp3", ".wav", ".m4a", ".ogg", ".flac", ".webm"],
      "video/mp4": [".mp4"],
    },
    minSize: 1,
    multiple: false,
    disabled: uploading || recording,
    noClick: !!chat?.audio,
    noKeyboard: !!chat?.audio,
  });

  async function send() {
    const t = text.trim();
    if (!t || streaming || !chat?.audio?.transcript?.segments.length) return;
    const controller = new AbortController();
    questionRequest.current = controller;
    setText("");
    setQuestionError("");
    setPendingQuestion(t);
    setStreaming(true);
    setStreamContent("");
    try {
      await streamMessage(chat.id, t, {
        onContent: (d: string) => setStreamContent((s) => s + d),
        onDone: ({ id, content }) => {
          const createdAt = new Date().toISOString();
          setChat((current) => current && ({
            ...current,
            messages: [...(current.messages ?? []), { id: `question-${id}`, role: "user", content: t, createdAt },
              { id, role: "assistant", content, createdAt }],
          }));
        },
      }, controller.signal);
      notifyRecordsChanged();
    } catch (error) {
      setText((current) => current || t);
      if (!controller.signal.aborted) setQuestionError(error instanceof Error ? error.message : "Не удалось получить ответ.");
    } finally {
      setStreaming(false);
      setStreamContent("");
      setPendingQuestion("");
      questionRequest.current = null;
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  }

  if (loadError && chatId && !uploading) return <div className="workspace-page"><p role="alert" className="workspace-error">{loadError}</p><div className="flex flex-wrap gap-2 mt-4"><button className="workspace-primary" onClick={()=>void load()}>Повторить загрузку</button><Link className="workspace-secondary" to="/archive">Открыть архив</Link></div></div>;

  if(uploading)return <div className="page-scroll studio">
    <section className="studio-job" role="status"><SignalArt active/>
      <h2>{importMode==="audio"?"Загружаем запись":importMode==="youtube"?"Добавляем видео":"Добавляем текст"}</h2>
      {importMode==="audio"&&<StageMeter label="Передача файла" value={progress/100}/>}
      <p>{progress<100&&importMode==="audio"?"Оставьте вкладку открытой до конца загрузки":"Передаём в обработку…"}</p>
    </section>
  </div>;

  if (!loading && (processing || currentJob?.status === "failed")) {
    const {progress:stats,analysis}=currentJob;
    const failed = currentJob?.status === "failed";
    const firstStage=currentJob.stage==="download"?"Загрузка":"В очереди";
    const steps=currentJob.provider?[firstStage,"Речь и голоса","Анализ","Готово"]:["В очереди","Анализ","Готово"];
    const step=currentJob.stage==="analysis"?steps.length-2:currentJob.stage==="transcription"?1:0;
    const stage = currentJob.stage==="download" ? "Получаем звук с YouTube" : currentJob?.stage === "transcription" ? currentJob.provider === "local" ? "Распознаём речь и разделяем голоса локально" : "Распознаём речь и разделяем голоса"
      : currentJob?.stage === "analysis" ? "Проверяем выводы по транскрипту" : "В очереди";
    return <div className="page-scroll studio">
      <div className="studio-job">
        {!failed&&<SignalArt active/>}
        <header><h1>{chat?.title && chat.title!=="Новый чат"?chat.title:currentJob?.originalName}</h1></header>
        <div className="stage-info" role="status">
          <h2>{failed ? "Обработка прервана" : <span key={step}>{stage}</span>}</h2>
          {stats&&stats.parts>1&&<p>Сохранено частей · {stats.saved} из {stats.parts}</p>}
          {failed ? <>
            <p className="workspace-muted">{currentJob?.error}</p>
            <button type="button" className="workspace-primary mt-4" disabled={retrying} onClick={retryProcessing}>Продолжить обработку</button>
            {importError ? <p role="alert" className="workspace-error mt-4">{importError}</p> : null}
          </> : <>
            {currentJob.download?.total ? <StageMeter label="Загрузка аудио" value={currentJob.download.bytes/currentJob.download.total}/> : null}
            {stats&&currentJob.stage==="transcription"&&<>
              <StageMeter label="Речь" value={stats.seconds/stats.total} detail={formatTime(stats.seconds)+" / "+formatTime(stats.total)}/>
              <StageMeter label="Голоса" value={stats.voices}/>
            </>}
            {analysis&&analysis.count>0&&<StageMeter label="Анализ" value={analysis.completed/analysis.count} detail={analysis.completed+" из "+analysis.count}/>}
            <ol className="job-steps">{steps.map((label,i)=><li key={label} aria-current={i===step?"step":undefined} className={i<=step?"reached":""}>{label}</li>)}</ol>
            {offline&&<p role="alert" className="workspace-warning">Связь с сервером потеряна. Повторяем подключение…</p>}
            {chat && <p className="workspace-muted tabular-nums">С момента добавления · {formatTime((Date.now() - Date.parse(chat.createdAt)) / 1000)}</p>}
            <p className="workspace-muted">Можно перейти к другим записям. Обработка продолжится в фоне.</p>
          </>}
        </div>
      </div>
    </div>;
  }

  if (!loading && (!chatId || !chat?.audio)) {
    return (
      <div className="page-scroll studio">
        <div className="studio-shell">
          <header className="upload-heading"><h1>Новая запись</h1></header>
          <div className="upload-layout">
          <div className="import-panel">
            <div className="studio-tabs" aria-label="Что добавить">
              <button type="button" aria-pressed={importMode === "audio"} onClick={() => setImportMode("audio")}><AudioLines size={17} /> Аудиозапись</button>
              <button type="button" aria-pressed={importMode === "youtube"} disabled={recording} onClick={()=>setImportMode("youtube")}><Youtube size={18}/> YouTube</button>
              <button type="button" aria-pressed={importMode === "text"} onClick={() => setImportMode("text")} disabled={recording}><FileText size={17} /> Готовый текст</button>
            </div>
            {importMode==="youtube" ? <form className="import-text-form youtube-import" onSubmit={importYoutube}>
              <div className="yt-mark" aria-hidden="true"><i/><Youtube size={36}/><i/></div>
              <h2>Запись из YouTube</h2>
              <p>Распознаем речь по звуку видео. Субтитры не используются.</p>
              <label htmlFor="video-link">Ссылка на видео</label>
              <div className="yt-url"><Link2 size={18}/><input id="video-link" className="workspace-input" inputMode="url" autoComplete="off" maxLength={2048}
                placeholder="https://youtu.be/…" value={videoLink} required onChange={e=>{setVideoLink(e.target.value);setImportError("");}}/></div>
              <button className="workspace-primary" disabled={!videoLink.trim()||missingKey||!connections}><AudioLines size={18}/>Распознать аудио</button>
              {missingKey?<p className="workspace-warning">Для облачной обработки <Link to="/profile#connections">подключите Soniox</Link>.</p>:
                <small>Используйте видео, которые вам разрешено скачивать. {audioMode==="soniox"?"Аудио передаётся в Soniox. ":""}{connections?.openRouter.state!=="missing"?"Для анализа текст передаётся в OpenRouter.":""}</small>}
            </form> : importMode === "audio" ? <>
              {file ? <section className="upload-preview">
                <div><AudioLines size={19}/><strong title={file.name}>{file.name}</strong><small>{(file.size/1048576).toLocaleString("ru",{maximumFractionDigits:2})} МБ</small>
                  <button type="button" onClick={()=>{setFile(null);setImportError("");}}>Убрать</button></div>
                {!tooBig&&<PreviewPlayer file={file}/>}
                <label>Название записи<input className="workspace-input" value={title} onChange={e=>setTitle(e.target.value)} maxLength={120}/></label>
                {tooBig&&<p role="alert" className="workspace-error">Файл превышает лимит {maxMb} МБ. Выберите фрагмент поменьше.</p>}
              </section> : <div {...getRootProps({ role: "button", "aria-label": "Выбрать аудиофайл" })} className={`import-drop ${isDragActive ? "import-drop-active" : ""}`}>
                <input {...getInputProps()} />
                <SignalArt active={recording||isDragActive} recording={recording}/>
                <strong>{recording?"Идёт запись":isDragActive?"Отпустите файл":"Перетащите аудио сюда"}</strong>
                <span>{recording?formatRecordTime(recordSeconds):"MP3, WAV, M4A, OGG, FLAC, WebM, MP4 · до "+maxMb+" МБ"}</span>
                {!recording&&<span className="studio-choose">Выбрать файл</span>}
              </div>}
              {!file&&<button type="button" onClick={toggleRecording} className={"studio-mic"+(recording?" recording":"")}>
                {recording?<><Square size={15} fill="currentColor"/>Остановить запись</>:<><Mic size={17}/>Записать с микрофона</>}
              </button>}
              {missingKey?<p className="workspace-warning mt-3 text-sm">Облачное распознавание недоступно. <Link to="/profile#connections">Открыть настройки</Link></p>:
                file&&<p className="upload-hint">{audioMode==="soniox"?"Аудио будет отправлено в Soniox. ":""}{connections?.openRouter.state!=="missing"?"Для анализа текст передаётся в OpenRouter.":"Анализ ИИ пока недоступен."}</p>}
              {file&&<button className="workspace-primary w-full mt-4" disabled={!title.trim()||tooBig||missingKey} onClick={()=>void uploadAudioFile(file)}><AudioLines size={17}/>Начать обработку</button>}
            </> : (
              <form className="import-text-form" onSubmit={importTranscript}>
                <label htmlFor="import-title">Название</label>
                <input id="import-title" className="workspace-input" value={importTitle} onChange={(event) => setImportTitle(event.target.value)} placeholder="Например, планёрка команды" maxLength={120} required />
                <label htmlFor="import-text">Транскрипт</label>
                <textarea id="import-text" className="workspace-input" value={importText} onChange={(event) => setImportText(event.target.value)} placeholder="Вставьте текст разговора" rows={7} maxLength={120000} required />
                <p className="workspace-muted text-xs">Для диалога начните каждую строку с имени, например «Анна: Когда встречаемся?». Для анализа ИИ текст передаётся в OpenRouter.</p>
                <button className="workspace-primary" disabled={!importTitle.trim() || !importText.trim()}>Добавить транскрипт</button>
              </form>
            )}
            {importError ? <p role="alert" className="workspace-error mt-4">{importError}</p> : null}
          </div>

          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={"flex-1 flex flex-col min-h-0"+(chat?.audio?" detail-page":"")}>
      <div className="page-scroll details-scroll">
        <div className="workspace-page space-y-5">
          {loading && (
            <div className="text-ink-400 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Загрузка...
            </div>
          )}

          {chat?.audio && (
            <AudioCard key={chat.audio.id} chat={chat} onUpdate={async () => {
              if (!await load(true)) throw new Error("Изменение сохранено. Обновите страницу, чтобы увидеть результат.");
            }} initialSegment={initialSegment} />
          )}

        </div></div>
        <div className="record-discussion">
        {chat?.audio && <div className="talk-title"><span><MessagesSquare size={17}/></span> Чат по записи</div>}
        <div ref={scrollRef} className="page-scroll">
        <div className="space-y-5 px-4 py-4">
          {chat?.audio && !chat.messages?.some(m=>m.role==="user") && !streaming && <div className="talk-start">
            <div className="talk-welcome">
              <SoundArt/>
              <h3>Что разобрать в записи?</h3>
              <p>{chat.audio.hasAudio===false?"Покажу, в каком фрагменте нашёл ответ.":"К ответу добавлю таймкоды, чтобы можно было послушать оригинал."}</p>
            </div>
            {([
              [Sparkles,"Главное за минуту","Кратко расскажи, о чём этот разговор. Выдели три главные мысли."],
              [ListChecks,"Решения и договорённости","Что решили участники? Укажи ответственных и сроки, если они названы."],
              [Lightbulb,"Открытые вопросы","Какие важные вопросы остались без ответа?"]
            ] as const).map(([Icon,label,q])=><button key={label} onClick={()=>{setText(q);document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")?.focus();}}><span><Icon size={17}/></span>{label}<ArrowUpRight size={15}/></button>)}
          </div>}
          {chat?.messages?.filter((m) => m.role !== "system").map((m: Message) => (
            <MessageBubble count={chat?.audio?.transcript?.segments.length} timed={!!chat?.audio && chat.audio.hasAudio!==false} labels={chat?.audio?.speakerLabels} key={m.id} message={m} />
          ))}

          {streaming && (
            <div className="space-y-2">
              <MessageBubble message={{ id: "pending-question", role: "user", content: pendingQuestion, createdAt: "" }} />
              <MessageBubble count={chat?.audio?.transcript?.segments.length} timed={!!chat?.audio && chat.audio.hasAudio!==false} labels={chat?.audio?.speakerLabels}
                message={{
                  id: "stream",
                  role: "assistant",
                  content: streamContent,
                  createdAt: new Date().toISOString(),
                }}
                streaming
              />
            </div>
          )}
        </div>
      </div>

      {Boolean(chat?.audio?.transcript?.segments.length) && (
        <div className="chat-composer">
          <div className="max-w-4xl mx-auto">
            {questionError ? <p role="alert" className="workspace-error mb-2">{questionError}</p> : null}
            <div className="record-ask flex items-end gap-2">
              <textarea
                rows={1}
                maxLength={2000}
                aria-label="Вопрос по транскрипту"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Спросите о записи…"
                className="workspace-input flex-1 max-h-40"
              />
              <button
                type="button"
                onClick={() => streaming ? questionRequest.current?.abort() : void send()}
                disabled={!streaming && !text.trim()}
                aria-label={streaming ? "Остановить ответ" : "Отправить вопрос"}
                className="workspace-primary shrink-0"
              >
                {streaming ? <Square className="w-4 h-4" /> : <Send className="w-4 h-4" />}
              </button>
            </div>
            <div className="text-[11px] text-ink-400 mt-2 text-center">
              Enter — отправить · Shift+Enter — новая строка
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

function formatRecordTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function buildRecordingFileName(extension: string) {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const min = String(now.getMinutes()).padStart(2, "0");
  return `Голосовое ${yyyy}-${mm}-${dd} ${hh}-${min}.${extension}`;
}


function SignalArt({active=false,recording=false}:{active?:boolean;recording?:boolean}){
  return <span aria-hidden="true" className={"signal-art"+(active?" live":"")}>
    {[0,1].map(side=><span className="signal-bank" key={side}>
      {Array.from({length:42},(_,i)=>{
        const h=7+Math.pow((i+1)/42,.76)*(25+22*Math.sin(i*.47+side)+15*Math.cos(i*1.63)+30*Math.sin(i*.24+side)**2);
        return <i key={i} style={{height:Math.max(4,h)+"%",animationDelay:-(i*.085+side*.4)+"s",opacity:.18+i*.019}}/>;
      })}
    </span>)}
    <span className="signal-core">{recording?<Mic/>:active?<AudioLines/>:<Upload/>}</span>
  </span>;
}
