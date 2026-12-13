import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { env } from "../env.js";

export class YoutubeError extends Error {}
export const downloads = new Map<string,{bytes:number,total?:number}>();
const validId = /^[a-zA-Z0-9_-]{11}$/;

export function youtubeId(input: string) {
  let url: URL;
  try { url = new URL(input.trim()); } catch { return null; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
  let id: string | null | undefined;
  if (["youtu.be","www.youtu.be"].includes(url.hostname)) id=url.pathname.match(/^\/([^/]+)\/?$/)?.[1];
  if (["youtube.com","www.youtube.com","m.youtube.com","music.youtube.com"].includes(url.hostname)) {
    id=url.pathname==="/watch" ? url.searchParams.get("v") : url.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)\/?$/)?.[1];
  }
  return id && validId.test(id) ? id : null;
}

export async function fetchSound(chatId:string, id:string, file:string) {
  if (!validId.test(id)) throw new YoutubeError("Проверьте ссылку на видео.");
  const max=env.MAX_UPLOAD_MB*1024*1024;
  const tooBig=new YoutubeError("Аудиодорожка превышает лимит " + env.MAX_UPLOAD_MB + " МБ.");
  const python=fileURLToPath(new URL(process.platform==="win32"
    ? "../../../ml-service/.venv/Scripts/python.exe" : "../../../ml-service/.venv/bin/python",import.meta.url));
  const folder=path.dirname(file);
  await fs.mkdir(folder,{recursive:true});
  const name=path.basename(file);
  const existing=await fs.stat(file).catch(()=>null);
  if (existing?.size && existing.size<=max) return;
  let title="", errors="", failed:YoutubeError|undefined;
  const proc=spawn(python,["-m","yt_dlp","--ignore-config","--no-cache-dir","--no-playlist",
    "--js-runtimes","node:"+process.execPath,"--retries","2","--socket-timeout","25",
    "--match-filter","!is_live & !is_upcoming","--no-simulate","--max-filesize",String(max),
    "-f","bestaudio[ext=m4a][protocol=https]","--print","before_dl:title=%(title)j",
    "--progress","--newline","--progress-template","download:bytes=%(progress.downloaded_bytes)s/%(progress.total_bytes)s",
    "--output",name,"--","https://www.youtube.com/watch?v="+id],
    {cwd:folder,windowsHide:true,env:{...process.env,PYTHONIOENCODING:"utf-8"}});
  const timeout=setTimeout(()=>{
    failed=new YoutubeError("Загрузка с YouTube заняла больше двух часов. Повторите попытку.");
    proc.kill();
  },7200000);
  const lines=createInterface({input:proc.stdout});
  lines.on("line",line=>{
    if(line.startsWith("title=")){
      try { title=String(JSON.parse(line.slice(6))).trim().slice(0,120); } catch { /* use video ID */ }
    }
    const match=line.match(/^bytes=(\d+)\/(\d+|NA)/);
    if(!match)return;
    const bytes=Number(match[1]),total=Number(match[2])||undefined;
    downloads.set(chatId,{bytes,total});
    if(bytes>max || (total && total>max)){failed=tooBig;proc.kill();}
  });
  proc.stderr.on("data",chunk=>{errors=(errors+chunk.toString()).slice(-4000);});
  try {
    const code=await new Promise<number|null>((resolve,reject)=>{
      proc.once("error",()=>reject(new YoutubeError("Установите зависимости ml-service для импорта YouTube.")));
      proc.once("close",resolve);
    });
    if(failed)throw failed;
    const result=await fs.stat(file).catch(()=>null);
    if(result && result.size>max || /larger than|max-filesize/i.test(errors))throw tooBig;
    if(/No module named yt_dlp/.test(errors))throw new YoutubeError("Обновите зависимости ml-service для импорта YouTube.");
    if(code!==0 || !result?.size)throw new YoutubeError("Не удалось получить аудио. Проверьте доступность видео без входа. Прямые эфиры не поддерживаются. Можно загрузить свой файл.");
    return title;
  } catch(error) {
    await fs.unlink(file).catch(()=>undefined);
    throw error;
  } finally {
    clearTimeout(timeout);
    downloads.delete(chatId);
    await fs.unlink(file+".part").catch(()=>undefined);
  }
}
