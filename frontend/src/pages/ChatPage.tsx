import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useDropzone } from "react-dropzone";
import { Send, Upload, Sparkles, Loader2, Mic, Square } from "lucide-react";
import { api, streamMessage, type Chat, type Message } from "../lib/client";
import AudioCard from "../components/AudioCard";
import MessageBubble from "../components/MessageBubble";

type LanguageMode = "auto" | "ru" | "en";

export default function ChatPage() {
  const { chatId } = useParams();
  const navigate = useNavigate();
  const [chat, setChat] = useState<Chat | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [streamContent, setStreamContent] = useState("");
  const [text, setText] = useState("");
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [languageMode, setLanguageMode] = useState<LanguageMode>("auto");
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);

  async function load() {
    if (!chatId) {
      setChat(null);
      return;
    }
    setLoading(true);
    try {
      const { data } = await api.get<Chat>(`/chats/${chatId}`);
      setChat(data);
    } finally {
      setLoading(false);
    }
  }

  async function uploadAudioFile(file: File, idOverride?: string) {
    const id = idOverride ?? await ensureChat();
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("languageMode", languageMode);
      await api.post(`/chats/${id}/audio`, form, {
        headers: { "Content-Type": "multipart/form-data" },
        timeout: 30 * 60 * 1000,
      });
      if (!chatId) navigate(`/chats/${id}`, { replace: true });
      else await load();
    } catch (e: any) {
      alert(`Ошибка: ${e?.response?.data?.error ?? e?.message}`);
    } finally {
      setUploading(false);
    }
  }

  useEffect(() => {
    load();
  }, [chatId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [chat?.messages?.length, streamContent]);

  useEffect(() => {
    if (!recording) return;
    const interval = window.setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(interval);
  }, [recording]);

  useEffect(() => {
    return () => {
      mediaRecorderRef.current?.stop();
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  async function ensureChat(): Promise<string> {
    if (chatId) return chatId;
    if (chat && !chat.audioId && !(chat.messages?.length)) return chat.id;
    const { data } = await api.post<Chat>("/chats");
    return data.id;
  }

  const onDrop = async (files: File[]) => {
    if (files.length === 0) return;
    await uploadAudioFile(files[0]);
  };

  async function toggleRecording() {
    if (recording) {
      mediaRecorderRef.current?.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recordChunksRef.current = [];
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      const recorder = new MediaRecorder(stream, { mimeType });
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
        if (blob.size === 0) return;
        const file = new File([blob], buildRecordingFileName(), { type: blob.type || "audio/webm" });
        await uploadAudioFile(file);
      };
      recorder.start();
      setRecordSeconds(0);
      setRecording(true);
    } catch (e: any) {
      alert(`Не удалось получить доступ к микрофону: ${e?.message ?? "unknown error"}`);
    }
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      "audio/*": [".mp3", ".wav", ".m4a", ".ogg", ".flac", ".webm", ".mp4"],
    },
    multiple: false,
    noClick: !!chat?.audio,
    noKeyboard: !!chat?.audio,
  });

  async function send() {
    const t = text.trim();
    if (!t || streaming) return;
    if (!chat?.audio) {
      alert("Сначала загрузи аудио в этот чат");
      return;
    }
    setText("");
    setStreaming(true);
    setStreamContent("");
    // optimistic user message
    setChat((c) =>
      c ? { ...c, messages: [...(c.messages ?? []), { id: "tmp-u", role: "user", content: t, createdAt: new Date().toISOString() }] } : c,
    );
    try {
      await streamMessage(chat.id, t, {
        onContent: (d: string) => setStreamContent((s) => s + d),
        onDone: async () => {
          setStreaming(false);
          setStreamContent("");
          await load();
        },
        onError: (msg: string) => {
          setStreaming(false);
          alert(`Ошибка: ${msg}`);
        },
      });
    } catch (e: any) {
      setStreaming(false);
      alert(`Ошибка: ${e?.message}`);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  // empty state — large dropzone
  if (!chatId || (!chat?.audio && !uploading)) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8">
        <div className="max-w-2xl w-full text-center mb-8">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-accent/10 border border-accent/30 text-accent-light text-sm mb-4">
            <Sparkles className="w-3.5 h-3.5" /> Groq Whisper · DeepSeek V4 Flash
          </div>
          <h1 className="text-4xl font-bold mb-3 gradient-text">
            Загрузи аудио — спрашивай что угодно
          </h1>
          <p className="text-ink-400">
            Быстрая транскрипция аудио с тайм-кодами, автоматический анализ задач, фактов и эмоций. Затем — диалог с ассистентом по содержимому.
          </p>
        </div>
        <div
          {...getRootProps()}
          className={`max-w-2xl w-full glass rounded-2xl border-2 border-dashed p-12 text-center cursor-pointer transition ${
            isDragActive ? "border-accent shadow-glow" : "border-ink-600 hover:border-accent/60"
          }`}
        >
          <input {...getInputProps()} />
          <div className="w-16 h-16 mx-auto rounded-2xl bg-accent/20 flex items-center justify-center mb-4">
            <Upload className="w-8 h-8 text-accent-light" />
          </div>
          <div className="font-medium mb-1">Перетащи аудиофайл сюда</div>
          <div className="text-sm text-ink-400">или нажми, чтобы выбрать. mp3 / wav / m4a / ogg, до 100 МБ</div>
        </div>
        <div className="mt-4 flex flex-col items-center gap-3">
          <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
            <span className="text-ink-400">Язык:</span>
            {([
              { value: "auto", label: "Авто" },
              { value: "ru", label: "Русский" },
              { value: "en", label: "English" },
            ] as const).map((option) => (
              <button
                key={option.value}
                onClick={() => setLanguageMode(option.value)}
                type="button"
                className={`px-3 py-1.5 rounded-full border transition ${
                  languageMode === option.value
                    ? "bg-accent/20 border-accent/40 text-[color:var(--text)]"
                    : "border-ink-700/60 text-ink-400 hover:text-[color:var(--text)] hover:bg-ink-800/40"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <button
            onClick={toggleRecording}
            disabled={uploading}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border transition ${
              recording
                ? "bg-rose-500/15 border-rose-500/40 text-rose-300"
                : "glass border-ink-700/60 hover:bg-ink-800/40"
            }`}
          >
            {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            {recording ? `Остановить запись · ${formatRecordTime(recordSeconds)}` : "Записать с микрофона"}
          </button>
          <div className="text-xs text-ink-400">Запись будет сразу загружена в чат как аудиофайл. Режим `Авто` определяет язык сам, `Русский` и `English` принудительно задают его.</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-6">
        <div className="max-w-3xl mx-auto space-y-6">
          {loading && (
            <div className="text-ink-400 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Загрузка...
            </div>
          )}
          {uploading && (
            <div className="glass rounded-2xl p-6 flex items-center gap-3">
              <Loader2 className="w-5 h-5 animate-spin text-accent" />
              <div>
                <div className="font-medium">Обрабатываем аудио…</div>
                <div className="text-sm text-ink-400">
                  Транскрипция через Groq Whisper и анализ через DeepSeek. Может занять некоторое время.
                </div>
              </div>
            </div>
          )}

          {chat?.audio && (
            <AudioCard chat={chat} onUpdate={load} />
          )}

          {chat?.messages?.filter((m) => m.role !== "system").map((m: Message) => (
            <MessageBubble key={m.id} message={m} />
          ))}

          {streaming && (
            <div className="space-y-2">
              <MessageBubble
                message={{
                  id: "stream",
                  role: "assistant",
                  content: streamContent || "…",
                  createdAt: new Date().toISOString(),
                }}
                streaming
              />
            </div>
          )}
        </div>
      </div>

      {chat?.audio && (
        <div className="border-t border-ink-700/60 bg-ink-900/40 px-6 py-4">
          <div className="max-w-3xl mx-auto">
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                rows={1}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Спроси что-нибудь по аудио…"
                className="flex-1 resize-none rounded-xl bg-ink-800/60 border border-ink-700 focus:border-accent focus:outline-none px-4 py-3 max-h-40"
              />
              <button
                onClick={send}
                disabled={streaming || !text.trim()}
                className="shrink-0 p-3 rounded-xl bg-accent hover:bg-accent-light disabled:opacity-40 disabled:cursor-not-allowed transition shadow-glow"
              >
                {streaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </div>
            <div className="text-[11px] text-ink-400 mt-2 text-center">
              Enter — отправить · Shift+Enter — новая строка
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function formatRecordTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function buildRecordingFileName() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const min = String(now.getMinutes()).padStart(2, "0");
  return `Голосовое ${yyyy}-${mm}-${dd} ${hh}-${min}.webm`;
}
