import {createHash} from 'node:crypto';
import {nip44} from 'nostr-tools';
import {finalizeEvent, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import {expect, test} from './published-wire';

const sessionId = '12345678-1234-4234-8234-123456789abc';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const html = '<!doctype html><html lang="en"><head><title>Direct messages</title></head><body>Direct messages</body></html>';
const htmlHash = digest(html);
const authorKey = new Uint8Array(32).fill(19), recipientKey = new Uint8Array(32).fill(13);
const recipient = getPublicKey(recipientKey);
const plaintext = 'Words for one recipient';
const ciphertext = nip44.encrypt(plaintext, nip44.getConversationKey(authorKey,recipient));
const event = JSON.parse(JSON.stringify(finalizeEvent({kind:4,content:ciphertext,tags:[['p',recipient]],created_at:1791158400},authorKey)));
const identity = {appId:'direct-test',publisher:'a'.repeat(64),eventId:'b'.repeat(64),
  htmlHash,version:digest(htmlHash+' /index.html\n'),manifestFormat:'nip-5d'};
const template = {kind:event.kind,content:event.content,tags:event.tags,created_at:event.created_at};

test('the published Relay SDK carries encrypted send and receives plaintext accompanied by original signed bytes', async ({page}) => {
  expect(verifyEvent({...event})).toBe(true);
  await page.addInitScript(({html, identity, event, template, recipient, plaintext}) => {
    if (window !== window.top) return;
    const listeners = new Set<(message: {data:string}) => void>();
    const root = window as any;
    root.requests = [];
    const post = (value: object) => { for (const listener of listeners) listener({data:window.nativeMessage(value)}); };
    const bytes = new TextEncoder().encode(html);
    root.pushDirect = (envelope: any, delivery: number, response: object) => post({
      type:'capability.stream',sessionId:envelope.sessionId,sequence:envelope.sequence,delivery,response:JSON.stringify(response),
    });
    root.HypergolicHost = {
      addEventListener: (_: string, listener: any) => listeners.add(listener),
      removeEventListener: (_: string, listener: any) => listeners.delete(listener),
      postMessage(raw: string) {
        const envelope = JSON.parse(raw);
        if (envelope.type === 'artifact.read') {
          post({type:'artifact.chunk',sessionId:envelope.sessionId,sequence:envelope.sequence,...window.publishedPart(bytes,envelope.sequence),
            ...identity,domains:['relay','theme']});
          return;
        }
        if (envelope.type !== 'capability' && envelope.type !== 'relay-stream') return;
        const request = JSON.parse(envelope.message);
        root.requests.push({request,envelope});
        if (envelope.type !== 'capability') return;
        const base = {type:request.type+'.result',id:request.id};
        let answer: object = {...base,error:'test method unavailable'};
        if (request.type === 'relay.prepareDirect' && request.request.event.content === plaintext && request.request.recipient === recipient) {
          answer = {...base,event:template};
        } else if (request.type === 'relay.publishDirect' && request.event.content === template.content) {
          answer = {...base,ok:true,event,eventId:event.id};
        }
        post({type:'capability.result',sessionId:envelope.sessionId,sequence:envelope.sequence,response:JSON.stringify(answer)});
      },
    };
  }, {html,identity,event,template,recipient,plaintext});
  await page.goto('/assets/runtime/index.html?sessionId='+sessionId+'&source=published');
  await expect(page.frameLocator('#napplet').getByText('Direct messages')).toBeVisible();
  const frame = page.frames().find(value => value.parentFrame() === page.mainFrame())!;
  await frame.evaluate(async ({recipient,plaintext}) => {
    const root = window as any;
    await root.napplet.theme.get();
    root.result = [];
    root.subscription = root.napplet.relay.subscribe({kinds:[4]},(row:unknown) => root.result.push(row),() => {});
    root.publication = root.napplet.relay.publishEncrypted({kind:4,content:plaintext,tags:[],created_at:1791158400},recipient);
  }, {recipient,plaintext});
  const requestLog = () => page.evaluate(() => (window as any).requests);
  await expect.poll(async () => (await requestLog()).map((row:any) => row.request.type)).toEqual(
    expect.arrayContaining(['relay.subscribe','relay.prepareDirect','relay.publishDirect']));
  expect(await frame.evaluate(async () => (window as any).publication)).toEqual(event);
  const {request,envelope} = (await requestLog()).find((row:any) => row.request.type === 'relay.subscribe');
  expect(request).toMatchObject({direct:true,filters:[{kinds:[4]}]});
  await page.evaluate(({envelope,subId,event,recipient,plaintext}) => {
    (window as any).pushDirect(envelope,1,{type:'relay.event',subId,result:{event,direct:{recipient,plaintext}}});
  }, {envelope,subId:request.subId,event,recipient,plaintext});
  await expect.poll(() => frame.evaluate(() => (window as any).result)).toEqual([
    {event:{...event,content:plaintext},projection:'hypergolic.relay-direct/1',encryption:'nip44',signedEvent:event},
  ]);
  await frame.evaluate(() => (window as any).subscription.close());
  await expect.poll(async () => (await requestLog()).map((row:any) => row.request.type)).toContain('relay.close');
  await page.evaluate(({envelope,subId,event,recipient,plaintext}) => {
    (window as any).pushDirect(envelope,2,{type:'relay.event',subId,result:{event,direct:{recipient,plaintext}}});
  }, {envelope,subId:request.subId,event,recipient,plaintext});
  expect(await frame.evaluate(() => (window as any).result.length)).toBe(1);
});
