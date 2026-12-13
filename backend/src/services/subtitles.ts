import type { WhisperSegment } from "./ml.js";
import { speakerName } from "./speakers.js";

function timestamp(ms:number, vtt:boolean) {
  const pad=(v:number)=>String(Math.floor(v)).padStart(2,"0");
  return [pad(ms/3600000),pad(ms/60000%60),pad(ms/1000%60)].join(":")
    +(vtt?".":",")+String(ms%1000).padStart(3,"0");
}

function escapeCaption(text:string){
  return text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
}

// Use actual word boundaries when possible. Edited text has no reliable word timing.
function captions(segment:WhisperSegment){
  const words=segment.words??[];
  const compact=(s:string)=>s.replace(/\s+/gu,"");
  if(!words.length || compact(words.map(w=>w.word).join(""))!==compact(segment.text)
    || words.some((w,i)=>w.start<segment.start || w.end>segment.end || w.end<=w.start || (i>0&&w.start<words[i-1].end))){
    return [segment];
  }
  const lines:{start:number;end:number;text:string}[]=[];
  for(const word of words){
    const prev=lines.at(-1);
    if(!prev || word.end-prev.start>6 || prev.text.length+word.word.length>72
      || word.start-prev.end>0.85 || (prev.end-prev.start>=2.5 && /[.!?]$/.test(prev.text))){
      lines.push({start:word.start,end:word.end,text:word.word.trim()});
    }else{
      prev.end=word.end;
      prev.text+=word.word;
    }
  }
  // Some providers omit whitespace between tokens. Preserve readable spacing.
  if(lines.map(l=>l.text).join(" ").replace(/\s+/gu," ")!==segment.text.trim().replace(/\s+/gu," "))return [segment];
  return lines;
}

export function subtitles(segments:WhisperSegment[], labels:Record<string,string>, vtt:boolean){
  const blocks:string[]=[];
  for(const segment of segments){
    const label=speakerName(segment.speaker,labels).replace(/\s+/gu," ");
    for(const cue of captions(segment)){
      if(!cue.text.trim())continue;
      const start=Math.max(0,Math.round(cue.start*1000));
      const end=Math.max(start+1,Math.round(cue.end*1000));
      const text=escapeCaption(label+": "+cue.text.trim().replace(/\s+/gu," "));
      blocks.push((vtt?"":(blocks.length+1)+"\n")+timestamp(start,vtt)+" --> "+timestamp(end,vtt)+"\n"+text);
    }
  }
  return (vtt?"WEBVTT\n\n":"")+blocks.join("\n\n")+"\n";
}
