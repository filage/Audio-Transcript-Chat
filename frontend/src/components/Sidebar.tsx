import { useEffect, useState } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router-dom";
import { Plus, MessageSquare, BarChart3, User, Trash2, Mic, Search, Moon, Sun } from "lucide-react";
import { api, type Chat } from "../lib/client";

export default function Sidebar({ theme, onToggleTheme }: { theme: "dark" | "light"; onToggleTheme: () => void }) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const { chatId } = useParams();

  async function load() {
    const { data } = await api.get<Chat[]>("/chats");
    setChats(data);
  }

  useEffect(() => {
    load();
    const i = setInterval(load, 5000);
    return () => clearInterval(i);
  }, []);

  async function newChat() {
    const emptyChat = chats.find((chat) => !chat.audioId);
    if (emptyChat) {
      navigate(`/chats/${emptyChat.id}`);
      return;
    }
    const { data } = await api.post<Chat>("/chats");
    await load();
    navigate(`/chats/${data.id}`);
  }

  async function removeChat(id: string, e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm("Удалить чат?")) return;
    await api.delete(`/chats/${id}`);
    if (chatId === id) navigate("/");
    await load();
  }

  const filtered = chats.filter((c) =>
    c.title.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <aside className="w-72 shrink-0 glass border-r border-ink-700/60 flex flex-col">
      <div className="p-4 border-b border-ink-700/60">
        <Link to="/" className="flex items-center gap-2 mb-4">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-accent to-accent-glow shadow-glow flex items-center justify-center">
            <Mic className="w-5 h-5 text-white" />
          </div>
          <div>
            <div className="font-semibold gradient-text">АудиоЧат</div>
            <div className="text-xs text-ink-400">Анализ транскриптов</div>
          </div>
        </Link>
        <div className="flex items-center gap-2 mb-3">
          <button
            onClick={onToggleTheme}
            className="flex-1 flex items-center justify-center gap-2 py-2 rounded-xl border border-ink-700 hover:bg-ink-800/60 transition text-sm"
            title={theme === "dark" ? "Включить светлую тему" : "Включить тёмную тему"}
          >
            {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            {theme === "dark" ? "Светлая тема" : "Тёмная тема"}
          </button>
        </div>
        <button
          onClick={newChat}
          className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-accent hover:bg-accent-light transition text-white font-medium shadow-glow"
        >
          <Plus className="w-4 h-4" />
          Новый чат
        </button>
      </div>

      <div className="px-4 py-3">
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск чатов..."
            className="w-full pl-9 pr-3 py-2 rounded-lg bg-ink-800/50 border border-ink-700 focus:border-accent focus:outline-none text-sm"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1">
        {filtered.length === 0 && (
          <div className="text-ink-400 text-sm text-center mt-8 px-4">
            Чатов пока нет.<br />Создай новый и загрузи аудио.
          </div>
        )}
        {filtered.map((c) => (
          <NavLink
            key={c.id}
            to={`/chats/${c.id}`}
            className={({ isActive }) =>
              `group flex items-center gap-2 px-3 py-2.5 rounded-lg transition cursor-pointer ${
                isActive
                  ? "bg-accent/20 border border-accent/40"
                  : "hover:bg-ink-800/60 border border-transparent"
              }`
            }
          >
            <MessageSquare className="w-4 h-4 text-ink-400 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="truncate text-sm">{c.title}</div>
              {c.audio && (
                <div className="text-[10px] text-ink-400">
                  {Math.round(c.audio.durationSec)} с · {c.audio.language ?? "?"}
                </div>
              )}
            </div>
            <button
              onClick={(e) => removeChat(c.id, e)}
              className="opacity-0 group-hover:opacity-100 transition p-1 hover:bg-red-500/20 rounded"
              title="Удалить"
            >
              <Trash2 className="w-3.5 h-3.5 text-red-300" />
            </button>
          </NavLink>
        ))}
      </div>

      <nav className="border-t border-ink-700/60 p-2 space-y-1">
        <NavLink
          to="/dashboard"
          className={({ isActive }) =>
            `flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition ${
              isActive ? "bg-ink-700/60 text-white" : "text-ink-400 hover:bg-ink-800/60"
            }`
          }
        >
          <BarChart3 className="w-4 h-4" /> Дашборд
        </NavLink>
        <NavLink
          to="/profile"
          className={({ isActive }) =>
            `flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition ${
              isActive ? "bg-ink-700/60 text-white" : "text-ink-400 hover:bg-ink-800/60"
            }`
          }
        >
          <User className="w-4 h-4" /> Личный кабинет
        </NavLink>
      </nav>
    </aside>
  );
}
