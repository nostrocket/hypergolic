import type {NostrEvent} from 'nostr-tools/pure';
import {verifyArtifact, type VerifiedNappletManifest} from '../napplets/verified-artifact.ts';
import {isLaunchIconMime} from '../napplets/verified-launch-metadata.ts';
import {verifyUpdateManifest} from './update-manifest.ts';
import {classifyResourceBytes} from '../resources/resource-mime.ts';

export function namesUpdateFile(event:NostrEvent, hash:string) {
  return event.tags.some(tag=>(tag[0]==='x' && tag.length===2 ||
    tag[0]==='icon' && tag.length===3 && isLaunchIconMime(tag[2])) && tag[1]===hash);
}
export async function verifyUpdateFileManifest(value:unknown, hash:string) {
  const manifest=await verifyUpdateManifest(value);
  if (manifest.expectedHtmlHash!==hash && !manifest.tags.some(tag=>
    tag[0]==='icon' && tag.length===3 && tag[1]===hash && isLaunchIconMime(tag[2]))) throw Error('invalid');
  return manifest;
}
export async function verifyUpdateFileBytes(manifest:VerifiedNappletManifest, hash:string, body:Uint8Array<ArrayBuffer>) {
  if (manifest.expectedHtmlHash===hash) { await verifyArtifact(manifest,body); return; }
  const mime=classifyResourceBytes(body);
  if (body.length>768*1024 || !manifest.tags.some(tag=>tag[0]==='icon' && tag[1]===hash && tag[2]===mime)) throw Error('invalid');
}
