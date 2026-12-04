import {test, expect} from '@playwright/test';

test('Catalog Lab reads the public binding and hands its selected convention to Intent', async ({page}) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const listeners = new Set<(event:{data:string}) => void>();
    const root = window as any;
    root.catalogCalls = [];
    root.HypergolicHost = {
      addEventListener: (_:string, cb:any) => listeners.add(cb),
      removeEventListener: (_:string, cb:any) => listeners.delete(cb),
      postMessage(raw:string) {
        const outer = JSON.parse(raw);
        if (outer.type !== 'capability') return;
        const request = JSON.parse(outer.message);
        root.catalogCalls.push(request);
        const identity = {dTag:'reader', aggregateHash:'2'.repeat(64)};
        let result:unknown = {type:request.type+'.result', id:request.id, error:'unexpected operation'};
        if (request.type === 'catalog.get') result = {type:'catalog.get.result', id:request.id, snapshot:{
          napplets:[{identity, requires:['intent'], archetypes:[{archetype:'note', intents:[{intent:'open', convention:'napplet:note/open', parameters:[]}]}]}],
          handlers:[{archetype:'note', currentHandler:identity}]}};
        if (request.type === 'routing.call') {
          const msg = request.message;
          result = {type:'routing.call.result', id:request.id, response:{type:msg.type+'.result', id:msg.id,
            result:{ok:false, handled:false, archetype:msg.request?.archetype, action:msg.request?.action, error:'user denied'}}};
        }
        const data = JSON.stringify({type:'capability.result', sessionId:outer.sessionId,
          sequence:outer.sequence, response:JSON.stringify(result)});
        for (const cb of listeners) cb({data});
      },
    };
  });
  await page.goto('/assets/runtime/index.html?sessionId=catalog-browser&fixture=catalog-lab');
  const lab = page.frameLocator('#napplet');
  await lab.getByRole('button',{name:'Read catalog'}).click();
  await expect(lab.locator('#status')).toHaveText('1 verified applications available.');
  await expect(lab.locator('#snapshot')).toContainText('reader');
  await lab.getByRole('button',{name:'Choose handler'}).click();
  await expect(lab.locator('#result')).toContainText('user denied');
  const sent = await page.evaluate(() => (window as any).catalogCalls);
  expect(Object.keys(sent.find((row:any) => row.type === 'catalog.get')).sort()).toEqual(['id','type']);
  const invoke = sent.find((row:any) => row.message?.type === 'intent.invoke');
  expect(invoke.message.request).toMatchObject({handler:'choose', archetype:'note', action:'open', convention:'napplet:note/open'});
});
