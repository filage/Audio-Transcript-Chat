export function formatTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatDuration(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} с`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m < 60) return `${m} мин ${s} с`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${h} ч ${mm} мин`;
}

const SPEAKER_COLORS = [
  "bg-violet-500/20 text-[color:var(--text)] border-violet-500/40",
  "bg-emerald-500/20 text-[color:var(--text)] border-emerald-500/40",
  "bg-amber-500/20 text-[color:var(--text)] border-amber-500/40",
  "bg-sky-500/20 text-[color:var(--text)] border-sky-500/40",
  "bg-rose-500/20 text-[color:var(--text)] border-rose-500/40",
  "bg-lime-500/20 text-[color:var(--text)] border-lime-500/40",
];

export function speakerColor(id?: string | null): string {
  if (!id) return "bg-slate-500/20 text-[color:var(--text)] border-slate-500/40";
  const n = parseInt(id.replace(/\D/g, "") || "0", 10);
  return SPEAKER_COLORS[n % SPEAKER_COLORS.length];
}

export function speakerLabel(id: string | null | undefined, labels?: Record<string, string>): string {
  if (!id) return "—";
  if (labels && labels[id]) return labels[id];
  const n = parseInt(id.replace(/\D/g, "") || "0", 10);
  return `Спикер ${n + 1}`;
}
