import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {announceUnavailable,prepareExternalFixtures} from './external-fixtures.mjs';
const root=new URL('../',import.meta.url);
const pins=JSON.parse(await readFile(new URL('fixtures/reviewed-presentation-manifest.json',root),'utf8'));
function validate(pin) {
  assert(['emoji-browser','creator-signals','mapplets','feed-builder','emoji-pack-creator','workspace-journal'].includes(pin.appId));
  assert(/^[a-f0-9]{64}$/.test(pin.eventId)&&/^[a-f0-9]{64}$/.test(pin.sha256));
  assert(Number.isSafeInteger(pin.bytes)&&pin.bytes>0&&pin.bytes<=1024*1024);
  const url=new URL(pin.url);
  assert.equal(url.protocol,'https:');
  const hosts={'emoji-browser':'cdn.hzrd149.com','creator-signals':'blssm.us','mapplets':'r2a.primal.net','feed-builder':'cdn.hzrd149.com','emoji-pack-creator':'blssm.us','workspace-journal':'nostr.download'};
  assert.equal(url.hostname,hosts[pin.appId]);
  assert.equal(url.port+url.username+url.password+url.search+url.hash,'');
  const path=pin.appId==='mapplets'?'/uploads2/1/0c/be/'+pin.sha256+'.html':'/'+pin.sha256;
  assert.equal(url.pathname,path);
  assert.equal(createHash('sha256').update(pin.sha256+' /index.html\n').digest('hex'),pin.aggregateHash);
}
export async function preparePresentationFixtures(options={}) {
  pins.forEach(validate);
  return prepareExternalFixtures({pins,cache:new URL('.test-fixtures/presentation/',root),
    archive:process.env.HYPERGOLIC_PRESENTATION_FIXTURES,...options});
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])announceUnavailable(await preparePresentationFixtures({refresh:true}));
