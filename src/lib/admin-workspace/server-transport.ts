import "server-only";
import { gzipSync, gunzipSync } from "node:zlib";
import { limitedBody, PublicationError } from "../publication/protocol";
export async function workspaceInput(request:Request){
 let bytes=await limitedBody(request,3*1024*1024);
 if(request.headers.get("Content-Encoding")==="gzip"){
  try{bytes=gunzipSync(bytes,{maxOutputLength:16*1024*1024});}catch{throw new PublicationError("압축 자료의 형식이나 크기를 확인해 주세요.",413);}
 }
 try{return JSON.parse(bytes.toString("utf8"));}catch{throw new PublicationError("JSON 형식을 확인해 주세요.",400);}
}
export function workspaceResponse(value:unknown){
 const text=JSON.stringify(value),headers={"Content-Type":"application/json","Cache-Control":"private, no-store, no-transform","Vary":"Accept-Encoding"};
 if(Buffer.byteLength(text)>512*1024)return new Response(new Uint8Array(gzipSync(text)),{headers:{...headers,"Content-Type":"application/octet-stream","X-Ddock-Content-Encoding":"gzip","X-Content-Type-Options":"nosniff"}});
 return new Response(text,{headers});
}
