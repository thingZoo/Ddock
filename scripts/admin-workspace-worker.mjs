import nextEnv from "@next/env";
const { loadEnvConfig } = nextEnv;
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import "./typescript-loader.mjs";
const { claimLocalAiRun } = await import("../src/lib/admin-content-review/server-run-guard.ts");
import { root, uploadSource, restoreSource, workerRequest } from "./admin-workspace-source.mjs";
loadEnvConfig(root,true);
process.chdir(root);
const [command,argument,destination]=process.argv.slice(2),origin=process.env.DDOCK_WEB_ADMIN_ORIGIN??"http://127.0.0.1:3120";
const runs=path.join(root,"internal-tools/youtube-content-pipeline/runs");
async function previousRun(video){
 const directory=path.join(runs,video);const entries=await readdir(directory).catch(()=>[]);
 for(const name of entries.sort().reverse()){const candidate=path.join(directory,name);try{const m=JSON.parse(await readFile(path.join(candidate,"run_manifest.json")));if(m.video_id===video)return candidate;}catch{}}
}
async function recoverInterrupted(){
 const file=path.join(root,"artifacts/web-admin/worker-current.json");let prior;
 try{prior=JSON.parse(await readFile(file,"utf8"));}catch{return;}
 if(prior.finished||!prior.job_id||!prior.lease)return;
 try{await workerRequest(origin,`/api/admin/worker/jobs/${prior.job_id}/requeue`,{lease:prior.lease});}
 catch(error){if(![404,409].includes(error.status))throw error;}
 await writeFile(file,JSON.stringify({...prior,finished:true,recovered_at:new Date().toISOString()}));
}
async function runOne(){
 const slot=await claimLocalAiRun("web-worker");
 try {
 await slot.attach({pid:process.pid});await recoverInterrupted();
 const worker=randomUUID(),job=await workerRequest(origin,"/api/admin/worker/claim",{worker_id:worker});if(!job)return false;
 const directory=path.join(runs,job.video_id,`${new Date().toISOString().replace(/[:.]/g,"")}-${randomUUID()}`);await mkdir(directory,{recursive:true});
 const leaseFile=path.join(root,"artifacts/web-admin/worker-current.json");await mkdir(path.dirname(leaseFile),{recursive:true});
 await writeFile(leaseFile,JSON.stringify({job_id:job.id,lease:worker,directory}));
 const update=body=>workerRequest(origin,`/api/admin/worker/jobs/${job.id}`,{lease:worker,...body});
 try{
  const python=process.env.DDOCK_LOCAL_PYTHON;if(!python)throw new Error("MLX Python 경로를 설정해 주세요.");
  const environment={...process.env};for(const key of Object.keys(environment))if(/^(SUPABASE_|POSTGRES_|DDOCK_PUBLISH_|NEXT_PUBLIC_SUPABASE_|VERCEL_|DDOCK_ADMIN_ACCESS_CODE|DDOCK_WEB_ADMIN_ORIGIN)/.test(key))delete environment[key];
  for (const key of ["OPENAI_API_KEY","ANTHROPIC_API_KEY","GEMINI_API_KEY","NGROK_AUTHTOKEN"]) delete environment[key];
  environment.DDOCK_ENABLE_LOCAL_AI="1";environment.PYTHONDONTWRITEBYTECODE="1";environment.HF_HUB_OFFLINE="1";environment.TRANSFORMERS_OFFLINE="1";environment.HF_HUB_DISABLE_TELEMETRY="1";environment.PYTHONUNBUFFERED="1";
  const previous=await previousRun(job.video_id);const args=["-B",path.join(root,"internal-tools/youtube-content-pipeline/ddock_youtube_admin_orchestrator.py"),"--url",job.source_url,"--run-directory",directory,...(previous?["--resume-from",previous]:[])];
  let polling=false;const timer=setInterval(async()=>{if(polling)return;polling=true;try{const m=JSON.parse(await readFile(path.join(directory,"run_manifest.json")));await update({progress:{stage:m.stage,elapsed_seconds:m.elapsed_seconds,preprocessing_utterance_count:m.preprocessing_utterance_count,model_response_count:m.model_response_count}});}catch{}finally{polling=false;}},10000);
  try{await new Promise((resolve,reject)=>{const child=spawn(python,args,{cwd:path.join(root,"internal-tools/youtube-content-pipeline"),env:environment,stdio:["ignore","pipe","pipe"]});void slot.attach({pid:child.pid,video_id:job.video_id,run_id:path.basename(directory)});child.stdout.resume();child.stderr.resume();child.on("error",reject);child.on("close",code=>code===0?resolve():reject(new Error("로컬 초안 생성이 중단됐습니다. 원본 작업 폴더는 보존했습니다.")));});}finally{clearInterval(timer);}
  const result=await uploadSource(origin,directory,{importDraft:false,onProgress:(n,total)=>console.log(`원본 보관 ${n}/${total}`)});
  await update({state:"completed",bundle_id:result.bundle_id});console.log("초안 생성·클라우드 보관 완료",job.video_id);
 }catch(error){await update({state:"failed"}).catch(()=>undefined);throw error;}
 await writeFile(leaseFile,JSON.stringify({job_id:job.id,lease:worker,directory,finished:true}));
 return true;
 } finally {await slot.release();}
}
try{
 if(command==="import"){if(!argument)throw new Error("보관할 run 폴더를 지정해 주세요.");console.log(await uploadSource(origin,path.resolve(argument),{onProgress:(n,total)=>console.log(`원본 보관 ${n}/${total}`)}));}
 else if(command==="restore"){if(!argument||!destination)throw new Error("보관 ID와 새 복원 폴더를 지정해 주세요.");console.log(await restoreSource(origin,argument,path.resolve(destination)));}
 else if(command==="once")console.log(await runOne()?"요청 처리를 마쳤습니다.":"대기 중인 요청이 없습니다.");
 else if(command==="watch"){console.log("웹 생성 요청 대기 중 · 컴퓨터를 끄면 요청은 웹에 보관됩니다.");for(;;){try{await runOne();}catch(error){console.error(error instanceof Error?error.message:"작업 중단");}await new Promise(resolve=>setTimeout(resolve,15000));}}
 else throw new Error("사용법: node scripts/admin-workspace-worker.mjs import <run폴더> | once | watch");
}catch(error){console.error(error instanceof Error?error.message:"작업자 연결 실패");process.exitCode=1;}
