import {createHash} from 'node:crypto';
import {expect, test} from './published-wire';

const html = '<!doctype html><html><head><title>Receipt</title></head><body>Check delivery</body></html>';
const hash = (input: string) => createHash('sha256').update(input).digest('hex');
const htmlHash = hash(html);
const identity = {appId:'inbox',publisher:'a'.repeat(64),eventId:'b'.repeat(64),
  htmlHash,version:hash(htmlHash+' /index.html\n'),manifestFormat:'nip-5d'};

for (const allowed of [true,false]) test('private delivery confirmation requires Outbox access '+allowed,async ({page}) => {
  await page.addInitScript(({html,identity,allowed}) => {
    if (window!==window.top) return;
    const listeners = new Set<(message: {data:string}) => void>();
    const post = (value:object) => {
      for (const listener of listeners) listener({data:window.nativeMessage(value)});
    };
    const root = window as any;
    root.receipts = [];
    root.HypergolicHost = {
      addEventListener: (_:string, listener:any) => listeners.add(listener),
      removeEventListener: (_:string, listener:any) => listeners.delete(listener),
      postMessage(raw:string) {
        const envelope = JSON.parse(raw);
        const {sessionId,sequence} = envelope;
        if (envelope.type==='artifact.read') {
          post({type:'artifact.chunk',sessionId,sequence,...window.publishedPart(new TextEncoder().encode(html),sequence),
            ...identity,domains:allowed?['outbox','theme']:['theme']});
        } else if (envelope.type==='capability') {
          const request = JSON.parse(envelope.message);
          if (request.type!=='outbox.delivery') return;
          root.receipts.push(request);
          post({type:'capability.result',sessionId,sequence,response:JSON.stringify({type:'outbox.delivery.result',
            id:request.id,status:request.eventId.startsWith('b')?'confirmed':'unconfirmed',extra:'not projected'})});
        }
      },
    };
  },{html,identity,allowed});
  await page.goto('/assets/runtime/index.html?sessionId=23456789-1234-4234-8234-123456789abc&source=published');
  await expect(page.frameLocator('#napplet').getByText('Check delivery')).toBeVisible();
  const frame = page.frames().find(f=>f.parentFrame()===page.mainFrame())!;
  const result = await frame.evaluate(async () => {
    const delivery = (window as any).hypergolicOutboxReceipt;
    if (!delivery) return null;
    return [await delivery.status('b'.repeat(64)),await delivery.status('c'.repeat(64)),
      await delivery.status('invalid').catch(()=>'invalid')];
  });
  expect(result).toEqual(allowed?['confirmed','unconfirmed','invalid']:null);
  expect(await page.evaluate(()=>(window as any).receipts)).toEqual(allowed?
    ['b','c'].map(char=>({type:'outbox.delivery',id:expect.any(String),eventId:char.repeat(64)})):[]);
});
