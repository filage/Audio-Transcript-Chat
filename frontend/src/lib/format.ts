export function formatTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatDuration(sec: number): string {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec} с`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m} мин ${s} с`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${h} ч ${mm} мин`;
}

const SPEAKER_COLORS = ["#7964ef", "#df7959", "#487aad", "#ae6684", "#7572aa", "#6b853d"];

export function speakerTone(id?: string | null): string | undefined {
  if (!id) return undefined;
  const numericId = Number(id.match(/\d{1,8}$/)?.[0] ?? 0);
  return SPEAKER_COLORS[numericId % SPEAKER_COLORS.length];
}

export function sentimentLabel(label: string) {
  return ({ positive: "Положительная", neutral: "Нейтральная", negative: "Отрицательная" } as Record<string, string>)[label] ?? label;
}

export function speakerLabel(id: string | null | undefined, labels?: Record<string, string>): string {
  if (!id) return "Голос не определён";
  if (labels && labels[id]) return labels[id];
  const match = /^SPEAKER_(\d+)$/.exec(id);
  return match ? `Спикер ${Number(match[1]) + 1}` : id;
}

export function readableSpeakers(text:string, labels?:Record<string,string>, markdown=false){
  return text.replace(/SPEAKER_(\d{2,})|спикер (0\d)(?!\d)/gi,(_,code,num)=>{
    const label=speakerLabel("SPEAKER_"+(code??num),labels);
    return markdown?label.replace(/[\\[\]*_`<>]/g,"\\$&"):label;
  });
}
