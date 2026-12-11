/** Shared bounded response reader for report and conversation HTTP transports. */
export async function boundedProviderJson(response: Response, maximum=200000): Promise<unknown> {
  if(!response.body)throw new Error('Provider returned no response body.');const reader=response.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
  try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>maximum)throw new Error('Provider response exceeded the bounded response limit.');chunks.push(part.value);}}
  catch(error){await reader.cancel().catch(()=>{});throw error;}finally{reader.releaseLock();}
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); } catch { throw new Error('Provider returned malformed UTF-8/JSON; its response body was not included in the error.'); }
}
