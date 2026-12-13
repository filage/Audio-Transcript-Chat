import type { WhisperSegment } from "./ml.js";

export function inferSpeakerNames(segments: WhisperSegment[],title="") {
  const candidates = new Map<string, Set<string>>();
  const ids = [...new Set(segments.flatMap(s=>s.speaker?[s.speaker]:[]))];
  const add=(id:string,name:string)=>{
    const names=candidates.get(id)??new Set<string>();
    names.add(name);
    candidates.set(id,names);
  };
  // Only an explicit number-to-name mapping establishes voice order from a title.
  for(const m of title.matchAll(/[Сс]пикер\s+(\d{1,2})\s*[:=–—-]\s*([А-ЯЁ][а-яё]{1,24})(?=[\s,;.]|$)/gu)){
    const id="SPEAKER_"+String(Number(m[1])-1).padStart(2,"0");
    if(ids.includes(id))add(id,m[2]);
  }
  const titleWords:string[]=title.toLowerCase().match(/[а-яё]+/gu)??[];
  const addresses=new Map<string,number>();
  for (const [i,{speaker,text}] of segments.entries()) {
    if(!speaker)continue;
    const phrase=text.trim().replace(/^[—–-]\s*/,"");
    const self=phrase.match(/^(?:(?:Здравствуйте|Привет|Всем привет|Добрый день|Доброе утро)[,.! ]+)?(?:[Мм]еня зовут|[Сс] вами|[Уу] микрофона) ([А-ЯЁ][а-яё]{1,24})(?=[,!. ]|$)/u);
    if(self)add(speaker,self[1]);
    const next=segments[i+1]?.speaker;
    if(ids.length!==2||!next||next===speaker)continue;
    const address=phrase.match(/^(?:[Пп]ривет, |[Зз]дравствуйте, )?([А-ЯЁ][а-яё]{1,24}),\s+(?:скажи(?:те)?|расскажи(?:те)?|как (?:вы|ты)|что (?:вы|ты)|добрый день|здравствуй(?:те)?|привет)(?=[,.!? ]|$)/u);
    if(!address||/^(Итак|Спасибо|Слушай|Слушайте|Пожалуйста|Хорошо|Да|Нет|Теперь|Так|Ну|Кстати|Коллеги|Друзья|Ребята)$/.test(address[1]))continue;
    const key=next+":"+address[1];
    const count=(addresses.get(key)??0)+1;
    addresses.set(key,count);
    if(count>=2||titleWords.includes(address[1].toLowerCase()))add(next,address[1]);
  }
  const labels: Record<string,string> = {};
  for (const [id,names] of candidates) {
    const name = [...names][0];
    if (names.size === 1 && [...candidates.values()].filter(set => set.has(name)).length === 1) labels[id] = name;
  }
  return labels;
}

export function speakerName(id?: string | null, labels: Record<string, string> = {}): string {
  if (!id) return "Говорящий не определён";
  if (labels[id]) return labels[id];
  const match = /^SPEAKER_(\d+)$/.exec(id);
  return match ? `Спикер ${Number(match[1]) + 1}` : id;
}

export function renderTranscript(segments: WhisperSegment[], labels: Record<string, string> = {}, timed = true): string {
  return segments.map((segment) => {
    if (!timed) return segment.text;
    const minutes = Math.floor(segment.start / 60).toString().padStart(2, "0");
    const seconds = Math.floor(segment.start % 60).toString().padStart(2, "0");
    return `[${minutes}:${seconds}] ${speakerName(segment.speaker, labels)}: ${segment.text}`;
  }).join("\n\n");
}

export function speakerStats(segments: WhisperSegment[]) {
  const intervals = new Map<string, Array<[number, number]>>();
  for (const segment of segments) {
    if (!segment.speaker) continue;
    const spans = intervals.get(segment.speaker) ?? [];
    // Token intervals avoid counting long pauses inside a turn as speech.
    const words = segment.words?.length ? segment.words : [segment];
    for (const word of words) if (word.end > word.start) spans.push([word.start, word.end]);
    intervals.set(segment.speaker, spans);
  }
  const totals = [...intervals].map(([id, spans]) => {
    spans.sort((a, b) => a[0] - b[0]);
    let total = 0, start = -1, end = -1;
    for (const [a, b] of spans) {
      if (a > end) { if (end >= 0) total += end - start; start = a; end = b; }
      else end = Math.max(end, b);
    }
    if (end >= 0) total += end - start;
    return { id, talkTimeSec: Number(total.toFixed(2)) };
  });
  const total = totals.reduce((sum, speaker) => sum + speaker.talkTimeSec, 0);
  return totals.map((speaker) => ({ ...speaker, share: total ? Number((speaker.talkTimeSec / total).toFixed(3)) : 0 }));
}

export type QualityIssue = { segmentIndex: number; code: "unassigned" | "low_asr_confidence" | "overlap"; message: string };

export function checkTranscript(segments: WhisperSegment[]): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const active: WhisperSegment[] = [];
  segments.forEach((segment, segmentIndex) => {
    if (!segment.speaker) issues.push({ segmentIndex, code: "unassigned", message: "Голос не удалось определить автоматически." });
    const scores = (segment.words ?? []).flatMap(word => word.confidence === undefined ? [] : [word.confidence]);
    const confidence = segment.confidence ?? (scores.length ? scores.reduce((a,b) => a+b, 0) / scores.length : undefined);
    if (confidence !== undefined && confidence < 0.75) {
      issues.push({ segmentIndex, code: "low_asr_confidence", message: "Низкая уверенность распознавания текста. Прослушайте фрагмент; это не оценка уверенности в голосе." });
    }
    for (let i = active.length - 1; i >= 0; i--) if (active[i].end <= segment.start) active.splice(i, 1);
    if (active.some((previous) => previous.speaker && segment.speaker && previous.speaker !== segment.speaker && previous.end - segment.start > 0.15)) {
      issues.push({ segmentIndex, code: "overlap", message: "Временные интервалы разных голосов пересекаются. Возможны перебивание или неточность тайм-кодов." });
    }
    active.push(segment);
  });
  return issues;
}
