import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {withHost} from './host.mjs';
import {parseCountRequest,readCountReply} from '../../src/count/count-contract.ts';
import trace from './count/trace.json' with {type:'json'};

const digest = value => createHash('sha256').update(value).digest('hex');
export function observeCount(engine) {
  return withHost(engine,async (page,url) => {
    const html = '<!doctype html><html><head></head><body>Count conformance</body></html>';
    const sessionId = randomUUID(), htmlHash = digest(html);
    const header = {type:'artifact.chunk',sequence:0,sessionId,byteLength:html.length,totalBytes:html.length,done:true,
      publisher:'1'.repeat(64),eventId:'2'.repeat(64),appId:'count-test',manifestFormat:'nip-5d',version:digest(htmlHash+' /index.html\n'),htmlHash,domains:['count']};
    // The rendered guest and transport binding are real. Supply the controlled relay response for each oracle row.
    let position = 0;
    await page.exposeFunction('answerCount', raw => {
      const request = parseCountRequest(JSON.parse(raw));
      if (position === trace.length) {
        assert.deepEqual(request.filters,[{kinds:[1111],'#A':['30023:printable']}]);
        assert.deepEqual(request.options,{approximate:false,hll:false});
        return {type:'count.query.result',id:request.id,...readCountReply(['COUNT','probe',{count:0,approximate:false}],'probe',request.options)};
      }
      assert.deepEqual(request.filters,[{kinds:[1111],'#A':['test']},{kinds:[1],'#e':['c'.repeat(64)]}]);
      return {type:'count.query.result',id:request.id,...readCountReply(['COUNT','probe',trace[position++].relay],'probe',request.options)};
    });
    await page.addInitScript(({header,html}) => {
      if (window !== top) return;
      const listeners = new Set();
      const emit = data => {for (const fn of listeners) fn({data});};
      window.HypergolicHost = {addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn),postMessage(raw) {
        const packet = JSON.parse(raw);
        if (packet.sessionId !== header.sessionId) return;
        if (packet.type === 'artifact.read') emit(JSON.stringify(header)+'\n'+html);
        if (packet.type === 'capability') void window.answerCount(packet.message).then(result =>
          emit(JSON.stringify({type:'capability.result',sessionId:header.sessionId,sequence:packet.sequence,response:JSON.stringify(result)})));
      }};
    },{header,html});
    const address = new URL(url);
    address.search = new URLSearchParams({sessionId,source:'published'});
    await page.goto(address.href);
    const body = page.frameLocator('#napplet').locator('body');
    await body.evaluate(() => window.napplet.shell.ready(),undefined,{timeout:5000});
    const rows = await body.evaluate(async (_body,allows) => {
      const api = window.napplet;
      if (!api.shell.supports('count') || api.shell.supports('relay') || !api.count) throw Error('Count must be independently granted');
      const rows = [];
      for (const approximate of allows) {
        const result = await api.count.query([{kinds:[1111],'#A':['test']},{kinds:[1],'#e':['c'.repeat(64)]}],{approximate});
        rows.push(result);
      }
      // Published Printable Detail passes one filter through the Kehto convenience overload.
      rows.push(await api.count.query({kinds:[1111],'#A':['30023:printable']},{approximate:false}));
      return rows;
    },trace.map(row=>row.allow),{timeout:10000});
    assert.deepEqual(rows,[...trace.map(row=>row.result),{ok:true,count:0}]);
    return true;
  });
}
