import { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import { Pause, Play, RotateCcw } from "lucide-react";
import { formatTime } from "../lib/format";

// Mix RMS with short peaks so speech stays legible at different zoom levels.
function drawSpeech(channels:(Float32Array|number[])[],ctx:CanvasRenderingContext2D){
  const {width,height}=ctx.canvas;
  const stride=Math.max(3,Math.round(4*window.devicePixelRatio));
  const count=Math.ceil(width/stride);
  const levels=new Float32Array(count);
  let peak=0.01;
  for(const channel of channels){
    for(let i=0;i<count;i++){
      const end=Math.floor((i+1)*channel.length/count);
      const begin=Math.floor(i*channel.length/count);
      let energy=0,localPeak=0;
      for(let j=begin;j<end;j++){
        energy+=channel[j]*channel[j];
        localPeak=Math.max(localPeak,Math.abs(channel[j]));
      }
      const rms=Math.sqrt(energy/Math.max(1,end-begin));
      levels[i]=Math.max(levels[i],.8*rms+.2*localPeak);
      peak=Math.max(peak,levels[i]);
    }
  }
  ctx.beginPath();
  levels.forEach((v,i)=>{
    const h=Math.max(2,height*(.055+.89*Math.pow(v/peak,.84)));
    ctx.roundRect(i*stride,(height-h)/2,stride*.6,h,stride*.3);
  });
  ctx.fill();
}

export const waveStyle={
  waveColor:["#9984ed","#93aafa","#9682e0"],
  progressColor:["#bf78fe","#7650fb","#6b4af1"],
  cursorColor:"#aa68ff",cursorWidth:2,height:56,renderFunction:drawSpeech,
};

export function PreviewPlayer({file}:{file:File}){
  if(file.size>64*1024*1024||file.type.startsWith("video/"))return <StreamingPreview file={file}/>;
  return <WavePreview file={file}/>;
}
function StreamingPreview({file}:{file:File}){
  const player=useRef<HTMLAudioElement>(null);
  useEffect(()=>{
    const url=URL.createObjectURL(file);
    if(player.current)player.current.src=url;
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  return <audio controls preload="metadata" className="w-full" ref={player}/>;
}
function WavePreview({file}:{file:File}){
  const container=useRef<HTMLDivElement>(null);
  const player=useRef<WaveSurfer|null>(null);
  const [playing,setPlaying]=useState(false);
  const [time,setTime]=useState(0);
  const [duration,setDuration]=useState(0);
  const [error,setError]=useState(false);
  useEffect(()=>{
    if(!container.current)return;
    const ws=WaveSurfer.create({...waveStyle,container:container.current});
    player.current=ws;
    ws.on("ready",()=>setDuration(ws.getDuration()));
    ws.on("timeupdate",t=>setTime(Math.floor(t)));
    ws.on("play",()=>setPlaying(true));
    ws.on("pause",()=>setPlaying(false));
    ws.on("error",()=>{if(player.current===ws)setError(true);});
    void ws.loadBlob(file).catch(()=>{if(player.current===ws)setError(true);});
    return ()=>{player.current=null;ws.destroy();};
  },[file]);
  return <section className="preview-deck" aria-label="Прослушать перед обработкой">
    <button type="button" className="deck-play" disabled={!duration} aria-label={playing?"Пауза":"Прослушать запись"}
      onClick={()=>void player.current?.playPause().catch(()=>setError(true))}>{playing?<Pause size={18}/>:<Play size={18}/>}</button>
    <div className="min-w-0 flex-1">
      <div ref={container} className="wave-canvas"/>
      <div className="deck-clock">{error?"Предпросмотр недоступен":duration?<><span>{formatTime(time)}</span><span>{formatTime(Math.max(1,Math.round(duration)))}</span></>:"Загружаем дорожку…"}</div>
    </div>
    <button type="button" title="В начало" aria-label="В начало" disabled={!duration} onClick={()=>player.current?.setTime(0)}><RotateCcw size={17}/></button>
  </section>;
}
