import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);
const state = z.object({
  seconds:z.number().nonnegative().default(0), total:z.number().positive(),
  voices:z.number().min(0).max(1).default(0), parts:z.number().int().positive(),
  saved:z.number().int().nonnegative().default(0),
});
export const analysisProgress = new Map<string,{completed:number,count:number}>();
function directory(id:string) {
  if (!/^[a-z0-9_-]{1,80}$/.test(id)) throw new Error("Invalid job id");
  return fileURLToPath(new URL(`../../../ml-service/cache/jobs/${id}/`,import.meta.url));
}
export async function readProgress(id:string) {
  try {
    const raw=await fs.readFile(directory(id)+"progress.json","utf8");
    return state.parse(JSON.parse(raw).data);
  } catch { return undefined; }
}
export async function clearProgress(id:string) {
  await fs.rm(directory(id),{recursive:true,force:true,maxRetries:2}).catch(()=>undefined);
}

// Keep the original upload. Extract a compact, seekable soundtrack once for ML and playback.
export async function soundtrack(file:string) {
  if (!/\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(file) && (await fs.stat(file)).size<100*1024*1024) return file;
  const target=file+".audio.m4a";
  const temp=target+".tmp.m4a";
  try { await fs.access(target); return target; } catch { /* first attempt */ }
  try {
    await run("ffmpeg",["-nostdin","-v","error","-y","-protocol_whitelist","file,pipe","-i",file,
      "-map","0:a:0","-vn","-ac","1","-ar","24000","-c:a","aac","-b:a","64k","-movflags","+faststart",temp],
      {windowsHide:true,timeout:3600000});
    await fs.rename(temp,target);
    return target;
  } catch {
    await fs.unlink(temp).catch(()=>undefined);
    return file;
  }
}
