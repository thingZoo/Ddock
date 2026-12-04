import { gunzipSync } from "node:zlib";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile, writeFile, readdir, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
const hash=b=>createHash("sha256").update(b).digest("hex");
export const root=path.resolve(import.meta.dirname,"..");
export async function workerRequest(origin,target,value,raw=false,binary=false){
 const base=new URL(origin);if(base.protocol!=="https:"&&!(base.protocol==="http:"&&["localhost","127.0.0.1"].includes(base.hostname)))throw new Error("HTTPS 관리자 주소가 필요합니다.");
 const key=process.env.DDOCK_PUBLISH_KEY??"";if(key.length<32)throw new Error("로컬 작업자 연결 키 설정이 필요합니다.");
 const body=raw?value:Buffer.from(JSON.stringify(value)),timestamp=String(Date.now());
 const signature=createHmac("sha256",key).update(["POST",target,timestamp,hash(body)].join("\n")).digest("hex");
 const response=await fetch(new URL(target,base),{method:"POST",redirect:"error",headers:{"Content-Type":raw?"application/octet-stream":"application/json","x-ddock-timestamp":timestamp,"x-ddock-signature":signature},body,signal:AbortSignal.timeout(60000)});
 if(response.ok&&binary)return Buffer.from(await response.arrayBuffer());
 const result=await (response.headers.get("X-Ddock-Content-Encoding")==="gzip" ? response.arrayBuffer().then(b=>JSON.parse(gunzipSync(Buffer.from(b),{maxOutputLength:16*1024*1024}).toString("utf8"))) : response.json()).catch(()=>null);if(!response.ok)throw Object.assign(new Error(result?.error??`관리자 연결 오류 (${response.status})`),{status:response.status});return result;
}
async function fileTree(directory,prefix=""){
 const files=[];for(const entry of await readdir(path.join(directory,prefix),{withFileTypes:true})){
  const p=path.join(prefix,entry.name);if(entry.isSymbolicLink())throw new Error("원본 자료의 심볼릭 링크를 확인해 주세요.");
  if(entry.isDirectory())files.push(...await fileTree(directory,p));else if(entry.isFile())files.push(p);
 }return files.sort();
}
export async function sourcePackage(directory){
 directory=await realpath(directory);const paths=await fileTree(directory),all=await Promise.all(paths.map(async p=>({path:p,bytes:await readFile(path.join(directory,p))})));
 const byPath=new Map(all.map(f=>[f.path,f.bytes]));
 for(const name of ["01_collection.json","02_preprocessed.json","04_review.json"])if(!byPath.has(name))throw new Error(`원본 자료가 없습니다: ${name}`);
 const draft=JSON.parse(byPath.get("04_review.json"));const video=draft.source.video_id;
 const fingerprint=hash(Buffer.from(all.map(f=>`${f.path}:${hash(f.bytes)}`).join("\n")));
 const cache=path.join(root,"artifacts/web-admin/sources");await mkdir(cache,{recursive:true});
 const marker=path.join(cache,`${fingerprint}.json`);let id;
 try{id=JSON.parse(await readFile(marker,"utf8")).id;}catch{id=randomUUID();await writeFile(marker,JSON.stringify({id,fingerprint,directory}));}
 const files=[],bodies=new Map();
 function add(logical,bytes,type){if(bytes.length>3*1024*1024)throw new Error(`보관 단위를 나누어 주세요: ${logical}`);const existing=files.find(f=>f.logical_path===logical);if(existing){if(existing.sha256!==hash(bytes))throw new Error("원본 파일 경로가 중복됩니다.");return existing.id;}
  const fileId=`file-${files.length}`;files.push({id:fileId,logical_path:logical,size:bytes.length,sha256:hash(bytes),content_type:type});bodies.set(fileId,bytes);return fileId;}
 for(const name of ["01_collection.json","02_preprocessed.json","04_review.json"]){
  const bytes=byPath.get(name);
  if(bytes.length<=3*1024*1024)add(name,bytes,"application/json");
  else{const chunks=[];for(let offset=0;offset<bytes.length;offset+=1024*1024){const logical=name.replace(/\.json$/,`-chunk-${chunks.length}.json`);chunks.push(logical);add(logical,Buffer.from(JSON.stringify({encoding:"base64",bytes:bytes.subarray(offset,offset+1024*1024).toString("base64")})),"application/json");}
   add(name,Buffer.from(JSON.stringify({format:"ddock_chunked_archive_v1",byte_length:bytes.length,sha256:hash(bytes),chunks})),"application/json");}
 }
 const candidates=[];const images=JSON.parse(byPath.get("05_screenshot_assets.json")??Buffer.from('{"items":[]}'));
 for(const item of images.items??[])for(const c of item.screenshot_candidates??[]){
  const logical=c.relative_path,bytes=byPath.get(path.join("05_screenshot_candidates",logical));if(c.status!=="completed"||!bytes)continue;
  const file_id=add(logical,bytes,"image/jpeg");candidates.push({part_id:item.content_chapter_id,file_id,seconds:c.target_seconds,utterance_id:c.source_utterance_id??null});
 }
 for(const part of draft.draft_parts){const logical=part.thumbnail?.relative_path;if(!logical||files.some(f=>f.logical_path===logical))continue;
  let bytes=byPath.get(logical);if(!bytes&&logical.startsWith("/generated-content/")){
   const publicRoot=await realpath(path.join(root,"public/generated-content")),target=await realpath(path.join(root,"public",logical.slice(1)));
   if(!target.startsWith(publicRoot+path.sep))throw new Error("선택 이미지의 원본 경로가 다릅니다.");bytes=await readFile(target);
  }
  if(!bytes)throw new Error("선택한 대표 JPG의 원본을 찾지 못했습니다.");add(logical,bytes,"image/jpeg");
 }
 // Deterministic ZIP preserves every original byte, including model outputs and provenance.
 const zipFile=path.join(tmpdir(),`ddock-source-${id}.zip`);
 execFileSync("python3",["-B","-c",`import sys,zipfile,pathlib\nr=pathlib.Path(sys.argv[1]);z=zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED)\nfor p in sorted(r.rglob('*')):\n if p.is_file():\n  i=zipfile.ZipInfo(p.relative_to(r).as_posix(),(1980,1,1,0,0,0));i.compress_type=zipfile.ZIP_DEFLATED;z.writestr(i,p.read_bytes())\nz.close()`,directory,zipFile],{stdio:"pipe"});
 const zip=await readFile(zipFile),chunks=[];for(let offset=0;offset<zip.length;offset+=3*1024*1024)chunks.push(add(`archive/run.zip.part${chunks.length}`,zip.subarray(offset,offset+3*1024*1024),"application/zip"));
 add("archive/index.json",Buffer.from(JSON.stringify({format:"zip-chunks-v1",zip_sha256:hash(zip),zip_size:zip.length,chunks,original_files:all.map(f=>({path:f.path,size:f.bytes.length,sha256:hash(f.bytes)}))})),"application/json");
 return {descriptor:{id,video_id:video,run_id:path.basename(directory),files,candidates},bodies,marker};
}
export async function uploadSource(origin,directory,{importDraft=true,onProgress=()=>{}}={}){
 const p=await sourcePackage(directory),prefix="/api/admin/worker/sources",started=await workerRequest(origin,prefix,p.descriptor);
 let count=0;if(!started.ready){let cursor=0;await Promise.all(Array.from({length:4},async()=>{while(cursor<p.descriptor.files.length){const file=p.descriptor.files[cursor++];let error;
  for(let attempt=0;attempt<3;attempt++){try{await workerRequest(origin,`${prefix}/${p.descriptor.id}/files/${file.id}`,p.bodies.get(file.id),true);error=null;break;}catch(e){error=e;}}
  if(error)throw error;onProgress(++count,p.descriptor.files.length);
 }}));await workerRequest(origin,`${prefix}/${p.descriptor.id}/finish`,{});}
 const result=importDraft?await workerRequest(origin,"/api/admin/worker/import",{bundle_id:p.descriptor.id}):null;
 await writeFile(p.marker,JSON.stringify({id:p.descriptor.id,ready:true,directory,video_id:p.descriptor.video_id}));
 return {bundle_id:p.descriptor.id,video_id:p.descriptor.video_id,files:p.descriptor.files.length,preserved_existing:result?.preserved_existing??false};
}

export async function restoreSource(origin,id,output){
 const prefix=`/api/admin/worker/sources/${id}`;
 const descriptor=await workerRequest(origin,`${prefix}/describe`,{});
 const read=async fileId=>{const f=descriptor.files.find(f=>f.id===fileId);if(!f)throw new Error("원본 보관 목록이 다릅니다.");const bytes=await workerRequest(origin,`${prefix}/files/${fileId}/read`,{},false,true);if(bytes.length!==f.size||hash(bytes)!==f.sha256)throw new Error("복원 파일의 해시가 다릅니다.");return bytes;};
 const index=JSON.parse(await read(descriptor.files.find(f=>f.logical_path==="archive/index.json").id));
 const pieces=[];for(const id of index.chunks)pieces.push(await read(id));const zip=Buffer.concat(pieces);
 if(zip.length!==index.zip_size||hash(zip)!==index.zip_sha256)throw new Error("복원 묶음의 해시가 다릅니다.");
 await mkdir(output);const zipPath=path.join(output,".restore.zip"),indexPath=path.join(output,".restore-index.json");await writeFile(zipPath,zip);await writeFile(indexPath,JSON.stringify(index));
 execFileSync("python3",["-B","-c",`import pathlib,sys,zipfile,json,hashlib
r=pathlib.Path(sys.argv[1]).resolve();index=json.loads((r/'.restore-index.json').read_text());z=zipfile.ZipFile(r/'.restore.zip')
expected={i['path']:i for i in index['original_files']}
assert set(z.namelist())==set(expected)
for name in z.namelist():
 p=(r/name).resolve();assert p.is_relative_to(r) and p!=r
 b=z.read(name);i=expected[name];assert len(b)==i['size'] and hashlib.sha256(b).hexdigest()==i['sha256']
 p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b)
(r/'.restore.zip').unlink();(r/'.restore-index.json').unlink()`,output],{stdio:"pipe"});
 return {bundle_id:id,files:index.original_files.length,verified:true,output};
}
