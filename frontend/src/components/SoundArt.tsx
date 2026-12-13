import { useEffect, useRef } from "react";

export function SoundArt() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas=ref.current!;
    const ctx=canvas.getContext("2d")!;
    const media=matchMedia("(prefers-reduced-motion: reduce)");
    let frame=0, last=-100, visible=true;
    const paint=(ms:number) => {
      if(!visible) return;
      if(!media.matches) frame=requestAnimationFrame(paint);
      if(ms-last<40 && !media.matches) return;
      last=ms;
      const t=media.matches ? 0 : ms/1800;
      ctx.setTransform(2,0,0,2,0,0);
      ctx.clearRect(0,0,600,142);
      const gradient=ctx.createLinearGradient(0,0,600,0);
      ["#74ceff00","#50b8ff","#506bff","#6742ff","#a04cfa","#fc70a0","#ff8d6400"].forEach((color,i)=>gradient.addColorStop(i/6,color));
      ctx.strokeStyle=gradient;
      for(let j=0;j<42;j++){
        const f=j/41;
        ctx.beginPath();
        for(let x=0;x<=600;x+=2){
          const u=(x-300)/300;
          const envelope=Math.exp(-4.3*u*u);
          const phase=10*u + 3.9*f + .42*Math.sin(t+u*5);
          const y=72+envelope*(39*Math.sin(phase)+18*Math.cos(16*u-3*f+.5*Math.cos(t))+10*Math.sin(5*u+t*.65));
          ctx.lineTo(x,y);
        }
        ctx.globalAlpha=.35+.44*Math.pow(Math.cos(Math.PI*f),2);
        ctx.lineWidth=.85;ctx.stroke();
      }
    };
    const observer=new IntersectionObserver(([entry])=>{
      visible=entry.isIntersecting;cancelAnimationFrame(frame); if(visible) paint(performance.now());
    });
    const restart=()=>{ cancelAnimationFrame(frame);paint(performance.now()); };
    observer.observe(canvas);media.addEventListener("change",restart);
    return ()=>{visible=false;cancelAnimationFrame(frame);observer.disconnect();media.removeEventListener("change",restart)};
  },[]);
  return <canvas aria-hidden="true" ref={ref} width={1200} height={284} className="sound-art"/>;
}

export function Cover({index}:{index:number}) {
  const colors=[["#504ad9","#b6a4ff"],["#087c93","#67e5c4"],["#e85968","#ffbb78"],["#3876cb","#70cbfa"]][index%4];
  return <svg viewBox="0 0 260 94" preserveAspectRatio="none" className="cover" aria-hidden="true">
    <rect width="260" height="94" fill={colors[1]}/>
    {Array.from({length:38},(_,k)=>{
      const y=15+k*2.7;
      const a=26*Math.cos(index*2+k*.09);
      return <path key={k} d={`M-8 ${y+a} Q40 ${y-40+a} 103 ${y-a} T215 ${y+a*.6} T280 ${y+10}`} fill="none" stroke={colors[0]} strokeWidth={1+k*.052}/>;
    })}
  </svg>;
}
