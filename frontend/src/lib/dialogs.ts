import { api, CLIENT_ID, type ArchiveMatch } from "./client";

export type Entry = {
  id: number;
  question: string;
  ids: string[];
  createdAt: string;
  points: { text: string; sources: Pick<ArchiveMatch,"title"|"chatId"|"segmentIndex"|"start"|"text"|"hasAudio">[] }[];
};
export type Dialog = {
  id: string;
  title: string;
  pinned: boolean;
  excerpt?: string;
  updatedAt: string;
  _count: { entries: number };
};
export const endpoint = "/archive/dialogs";
let migration: Promise<void> | undefined;
export function migrateHistory() {
  if (migration) return migration;
  migration = (async () => {
    const key = "echo-chat-" + CLIENT_ID;
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const entries = JSON.parse(raw);
    if (!Array.isArray(entries)) throw new Error("Invalid history");
    if (entries.length) {
      const {data} = await api.post<Dialog>(endpoint + "/import", entries);
      if (!data.id || data._count.entries < entries.length) throw new Error("Incomplete history");
    }
    if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
  })().finally(() => { migration = undefined; });
  return migration;
}
export function localDate(value:string) {
  return new Date(value).toLocaleString("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
}
