import { fileURLToPath } from "node:url";
import { readFile, access } from "node:fs/promises";
import { prisma } from "../db.js";
import type { WhisperSegment } from "./ml.js";
import { checkTranscript, renderTranscript, speakerStats } from "./speakers.js";

const examples = [
  ["numbers","Числа и характер",60,"Собеседницы рассказывают о том, как в нумерологии связывают числа с характером, работой и отношением к деньгам."],
  ["festival","За кулисами фестиваля",60,"Участники обсуждают масштаб мероприятия, организацию программы и впечатления от встречи с гостями."],
  ["casting","Пробы на роль Человека-паука",60,"Разговор о пробах на дубляж и о том, что было известно актёрам при отборе."],
  ["voices","Как узнают актёров дубляжа",180,"Гости подкаста обсуждают узнаваемость голоса, работу над разными персонажами и повторение актёрских приёмов."],
] as const;

const details:Record<string,string>={
  voices:"Один из участников замечает, что актёра проще узнать, когда он повторяет одни и те же приёмы. В хорошей озвучке тембр и манера речи меняются под персонажа. Собеседник соглашается, что зритель должен воспринимать голос и изображение как единое целое.\n\nЗатем разговор переходит к нейросетям. Участники обсуждают, сможет ли синтез голоса заменить занятого актёра, если у студии уже есть образцы его речи.",
  festival:"Гость благодарит организаторов за то, что им удалось собрать столько приглашённых участников. Ведущий спрашивает о предыдущих приглашениях на Комикон и похожие фестивали. Гость рассказывает, что впервые приехал в Узбекистан и раньше на такие события не попадал.",
  casting:"Ведущий уточняет, понимали ли актёры на пробах, для какого фильма записывают голос. Собеседник вспоминает, что ожидал долгой работы над проектом и считал особенно важным хорошо пройти отбор. В конце участники обсуждают, как тогда можно было оценить перспективы фильма по комиксам Marvel.",
  numbers:"В нумерологической трактовке одной из собеседниц восьмёрка связана с предпринимательством, созданием рабочих мест и ответственностью за других. Четвёрку она связывает с масштабом, границами и защитой своего пространства. В качестве иллюстрации приводит образ императора в доспехах.",
};

// Expand the original built-in examples without replacing a user's new analysis.
export function sampleSummary(storagePath:string,summary:string){
  const example=examples.find(([key,,,original])=>original===summary&&
    storagePath===fileURLToPath(new URL("../../samples/"+key+".mp3",import.meta.url)));
  return example?summary+"\n\n"+details[example[0]]:summary;
}

export async function addExamples(userId: string) {
  const files = await Promise.all(examples.map(async ([key,title,durationSec,summary]) => {
    const base = new URL("../../samples/" + key, import.meta.url);
    const storagePath = fileURLToPath(new URL(base.href + ".mp3"));
    await access(storagePath);
    const segments: WhisperSegment[] = JSON.parse(await readFile(new URL(base.href+".json"),"utf8"));
    return { title, durationSec, summary, storagePath, segments };
  }));
  return prisma.$transaction(async tx => {
    const ids: string[] = [];
    for (const {title,durationSec,summary,storagePath,segments} of files) {
      const existing = await tx.chat.findFirst({where:{userId,audio:{userId,storagePath}}});
      if (existing) { ids.push(existing.id); continue; }
      const speakers = speakerStats(segments);
      const report = {version:1,provider:"local",speakerIds:speakers.map(s=>s.id),warnings:[],
        steps:[{agent:"transcription",status:"completed",durationMs:0,detail:"Пример из ru-youtube-diarization · Whisper Medium и ECAPA. Сводка подготовлена вручную."}],
        issues:checkTranscript(segments)};
      const audio = await tx.audio.create({data:{userId,originalName:title+".mp3",storagePath,durationSec,language:"ru",
        diarized:true,transcript:{create:{fullText:renderTranscript(segments),segments:JSON.stringify(segments),processingReport:JSON.stringify(report)}},
        analysis:{create:{summary:sampleSummary(storagePath,summary),tasks:"[]",facts:"[]",keywords:"[]",sentimentOverall:"neutral",sentimentTimeline:"[]",speakers:JSON.stringify(speakers)}}}});
      const chat = await tx.chat.create({data:{title,userId,audioId:audio.id}});
      ids.push(chat.id);
    }
    return ids;
  });
}
