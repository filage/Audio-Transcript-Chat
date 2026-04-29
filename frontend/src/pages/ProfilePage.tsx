import { useEffect, useState } from "react";
import { Download, Trash2, User as UserIcon, Save, Copy, Check } from "lucide-react";
import { api, API_BASE, CLIENT_ID } from "../lib/client";

type User = { id: string; displayName: string | null; createdAt: string };

export default function ProfilePage() {
  const [user, setUser] = useState<User | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  async function load() {
    const { data } = await api.get<User>("/me");
    setUser(data);
    setName(data?.displayName ?? "");
  }

  useEffect(() => { load(); }, []);

  async function save() {
    setSaving(true);
    try {
      await api.patch("/me", { displayName: name });
      await load();
    } finally { setSaving(false); }
  }

  function copyId() {
    navigator.clipboard.writeText(CLIENT_ID);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  function exportData() {
    window.open(`${API_BASE}/api/export`, "_blank");
    // need header — use form trick
    fetch(`${API_BASE}/api/export`, { headers: { "X-Client-Id": CLIENT_ID } })
      .then((r) => r.blob())
      .then((b) => {
        const url = URL.createObjectURL(b);
        const a = document.createElement("a");
        a.href = url;
        a.download = `export-${CLIENT_ID}.zip`;
        a.click();
        URL.revokeObjectURL(url);
      });
  }

  async function clearAll() {
    if (!confirm("Удалить ВСЕ ваши чаты и аудио? Действие необратимо.")) return;
    const { data } = await api.get<any[]>("/chats");
    for (const c of data) await api.delete(`/chats/${c.id}`);
    alert("Очищено");
  }

  return (
    <div className="flex-1 overflow-y-auto p-8">
      <div className="max-w-2xl mx-auto space-y-6">
        <div>
          <h1 className="text-3xl font-bold mb-1 gradient-text">Личный кабинет</h1>
          <p className="text-ink-400">Профиль и данные</p>
        </div>

        <div className="glass rounded-2xl p-6">
          <div className="flex items-center gap-4 mb-6">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-accent to-accent-glow shadow-glow flex items-center justify-center">
              <UserIcon className="w-7 h-7 text-white" />
            </div>
            <div>
              <div className="font-semibold text-lg">{user?.displayName || "Без имени"}</div>
              <div className="text-xs text-ink-400">с {user?.createdAt ? new Date(user.createdAt).toLocaleDateString() : "—"}</div>
            </div>
          </div>

          <label className="block text-sm text-ink-400 mb-1">Отображаемое имя</label>
          <div className="flex gap-2 mb-4">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Иван"
              className="flex-1 rounded-lg bg-ink-800/60 border border-ink-700 focus:border-accent focus:outline-none px-3 py-2"
            />
            <button onClick={save} disabled={saving} className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-light shadow-glow disabled:opacity-50 flex items-center gap-2">
              <Save className="w-4 h-4" /> Сохранить
            </button>
          </div>

          <label className="block text-sm text-ink-400 mb-1">Идентификатор</label>
          <div className="flex gap-2">
            <input readOnly value={CLIENT_ID} className="flex-1 rounded-lg bg-ink-800/60 border border-ink-700 px-3 py-2 font-mono text-xs" />
            <button onClick={copyId} className="px-3 py-2 rounded-lg border border-ink-700 hover:bg-ink-800">
              {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            </button>
          </div>
          <div className="text-xs text-ink-400 mt-2">
            Этот ID хранится в браузере и используется вместо логина. Сохраните его, чтобы не потерять историю.
          </div>
        </div>

        <div className="glass rounded-2xl p-6">
          <h3 className="font-semibold mb-3">Данные</h3>
          <div className="flex flex-wrap gap-2">
            <button onClick={exportData} className="px-4 py-2 rounded-lg border border-ink-700 hover:bg-ink-800 flex items-center gap-2">
              <Download className="w-4 h-4" /> Экспортировать (zip)
            </button>
            <button onClick={clearAll} className="px-4 py-2 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 flex items-center gap-2">
              <Trash2 className="w-4 h-4" /> Очистить историю
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
