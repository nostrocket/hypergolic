import {expect, test} from '@playwright/test';

test('System Lab sends all eight public methods from its sandbox and renders failures', async ({page}) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const listeners = new Set<(event: {data:string}) => void>();
    const host = {
      addEventListener: (_: string, listener: (event: {data:string}) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: {data:string}) => void) => listeners.delete(listener),
      postMessage(raw: string) {
        const message = JSON.parse(raw);
        if (message.type !== 'capability') return;
        const request = JSON.parse(message.message);
        const type = request.type;
        const fields: Record<string, object> = {
          'system.naps': {naps:[{domain:'system',supported:true}]},
          'system.services': {services:[{name:'capability-broker',available:true,health:'ok'}]},
          'system.relays': {relays:[],error:'unavailable'},
          'system.eventCache': {status:{available:false,health:'unknown'},error:'unavailable'},
          'system.media': {status:{available:false,health:'unavailable'}},
          'system.nappletStorage': {status:{available:true,health:'ok',bytesQuota:524288}},
          'system.scopes': {scopes:[{name:'storage',available:true,health:'ok'}]},
          'system.scope': request.name === 'storage' ? {scope:{name:'storage',available:true,health:'ok',details:{}}} : {error:'unknown scope'},
        };
        const response = JSON.stringify({type:type + '.result',id:request.id,...fields[type]});
        const data = JSON.stringify({type:'capability.result',sessionId:message.sessionId,sequence:message.sequence,response});
        for (const listener of listeners) listener({data});
      },
    };
    Object.defineProperty(window, 'HypergolicHost', {value:host});
  });
  await page.goto('/assets/runtime/index.html?sessionId=system-lab-check&fixture=system-lab');
  const lab = page.frameLocator('#napplet');
  await expect(lab.getByRole('status')).toHaveText('Ready.');
  for (const [button, result] of [
    ['Capabilities','"domain": "system"'], ['Services','capability-broker'], ['Connected relays','unavailable'],
    ['Event cache','unavailable'], ['Media','"available": false'], ['Napplet storage','524288'],
    ['List scopes','storage'], ['Inspect scope','"details": {}'],
  ] as const) {
    await lab.getByRole('button',{name:button,exact:true}).click();
    await expect(lab.locator('#result')).toContainText(result);
  }
  await lab.getByLabel('Scope name').fill('outside');
  await lab.getByRole('button',{name:'Inspect scope'}).click();
  await expect(lab.locator('#result')).toHaveText('unknown scope');
});
