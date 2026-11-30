import {MAX_HTML_BYTES} from '../napplets/artifact-limits.ts';
import {publishedHtmlHead} from '../napplets/html-envelope.ts';
import {ResourceError} from './resource-contract.ts';
import {classifyResourceBytes} from './resource-mime.ts';

export const UPDATE_RESOURCE_MS = 300_000;
export const UPDATE_RESOURCE_CLIENT_MS = 315_000;
export const UPDATE_RESOURCE_GUEST_MS = 380_000;

/** Runs only after authenticated update-file selection. HTML remains opaque download data in guest code. */
export function updateResourceMime(bytes:Uint8Array):string {
  if(!bytes.length || bytes.length>MAX_HTML_BYTES)throw new ResourceError('too-large');
  if(bytes.length<=768*1024){
    try{
      const type=classifyResourceBytes(bytes);
      if(['image/png','image/jpeg','image/webp'].includes(type))return type;
    } catch { /* A signed HTML body is handled below. */ }
  }
  try {publishedHtmlHead(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch {throw new ResourceError('decode-failed');}
  return 'application/octet-stream';
}
