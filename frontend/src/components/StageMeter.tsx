export function StageMeter({label, value, detail}:{label:string;value:number;detail?:string}) {
  const percent=Math.max(0,Math.min(100,Math.floor(value*100)));
  return <div className="stage-meter" role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
    <div><span>{label}</span><small>{detail}</small><strong>{percent}%</strong></div>
    <div className="meter-track"><i style={{width:percent+"%"}}/></div>
  </div>;
}
