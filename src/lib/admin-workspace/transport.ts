/** Bound compressed transport to fit the hosting request limit without discarding review history. */
export async function workspaceBody(value:unknown):Promise<{body:BodyInit;headers:Record<string,string>}>{
 const text=JSON.stringify(value);
 if(new TextEncoder().encode(text).byteLength<512*1024)return {body:text,headers:{"Content-Type":"application/json"}};
 const stream=new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
 const bytes=await new Response(stream).arrayBuffer();
 if(bytes.byteLength>3*1024*1024)throw new Error("전송 자료가 큽니다. 초안을 내보내 보관해 주세요.");
 return {body:bytes,headers:{"Content-Type":"application/json","Content-Encoding":"gzip"}};
}

/** Application encoding survives a CDN changing the outer HTTP compression. */
export async function workspaceJson(response:Response){
 if(response.headers.get("X-Ddock-Content-Encoding")==="gzip"){
  if(!response.body)throw new Error("저장소 응답을 읽지 못했습니다.");
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json();
 }
 return response.json();
}
