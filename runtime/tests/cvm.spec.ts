import {createHash} from 'node:crypto';import {expect,test,holdShellReadiness,type Page} from './published-wire';
const generation='8487e847-a1e9-4ad5-ac5d-42c3a5e104d9',pubkey='4'.repeat(64);
const alternate = '5'.repeat(64), schemaHash = 'a'.repeat(64);
async function open(page:Page,granted=true,modern=false,directory=false, waitForShell=true){
 const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
 const html='<!doctype html><html><head><title>CVM fixture</title></head><body><p>CVM fixture</p></body></html>',hash=createHash('sha256').update(html).digest('hex');
 await page.addInitScript(({generation,pubkey,alternate,schemaHash,html,hash,version,granted,modern,directory})=>{
  if(window!==window.top)return;const listeners=new Set<(e:{data:string})=>void>(),requests:any[]=[],held:any[]=[];
  const send=(value:object)=>{for(const listener of listeners)listener({data:window.nativeMessage(value)});};
  const reply=(captured:any,message:object)=>send({type:'cvm.response',sessionId:generation,sequence:captured.sequence,response:JSON.stringify(message)});
  const reads:any[] = [], directoryReplies:(() => void)[] = [];
  const control = (window as any).__cvm={requests,held,reads,directoryDelay:0, holdDirectory:false, releaseDirectory(){directoryReplies.shift()?.();}, nativeError:'', nativeProgress:false,finish(){const captured=held.shift();if(!captured)throw Error('No held request');const row=JSON.parse(captured.message),mcp=JSON.parse(row.message);reply(captured,{type:'cvm.request.result',id:row.id,message:{jsonrpc:'2.0',id:mcp.id,result:{accepted:true}}});},event(){send({type:'cvm.event',sessionId:generation,message:JSON.stringify({type:'cvm.event',server:{pubkey},message:{jsonrpc:'2.0',method:'notifications/progress',params:{progressToken:'stream',progress:1}}})});}};
  Object.defineProperty(window,'HypergolicHost',{value:{addEventListener(_t:string,h:(e:{data:string})=>void){listeners.add(h);},removeEventListener(_t:string,h:(e:{data:string})=>void){listeners.delete(h);},postMessage(raw:string){const value=JSON.parse(raw);
   if(value.type==='artifact.read'){send({type:'artifact.chunk',sessionId:generation,sequence:0,text:html,byteLength:html.length,totalBytes:html.length,publisher:pubkey,appId:'owned-cvm',eventId:'2'.repeat(64),htmlHash:hash,version,...(modern && {manifestFormat:'nip-5d'}),domains:granted?['cvm','media']:['theme'],...(granted && {cvmProfile:directory?'directory-free-v2':'free-foreground-v1'}),done:true});return;}
   if (value.type === 'capability') {
     const row = JSON.parse(value.message);
     if (row.type !== 'cvm.directory') return;
     reads.push(row);
     const operation = row.operation;
     const providers = [{pubkey,relays:['wss://advertised.example.org']},{pubkey:alternate}];
     const candidates = providers.filter(provider => !operation.options?.server || operation.options.server.pubkey === provider.pubkey);
     const entry = {family:'search/example',schemaHashes:[schemaHash],tools:[{name:'search',schemaHash,inputSchema:{type:'object'}}],providers:candidates};
     const kind = operation.type;
     const common = {type:kind+'.result',id:operation.id};
     const response = kind === 'cvm.discover' ? {...common,servers:providers}
       : kind === 'cvm.registry.list' ? {...common,entries:[entry]}
       : kind === 'cvm.registry.has' ? {...common,providers:candidates}
       : {...common,entry};
     const complete = () => send({type:'capability.result',sessionId:generation,sequence:value.sequence,
       response:JSON.stringify({type:'cvm.directory.result',id:row.id,response})});
     if (control.holdDirectory) directoryReplies.push(complete);
     else if (control.directoryDelay) window.setTimeout(complete,control.directoryDelay);
     else complete();
     return;
   }
   if(value.type!=='cvm')return;requests.push(value);const row=JSON.parse(value.message);
   if(row.type==='cvm.request'){const mcp=JSON.parse(row.message);
     if (mcp.method === 'tools/call' && control.nativeError) {
       reply(value,{type:'cvm.request.result',id:row.id,error:control.nativeError});return;
     }
     if (mcp.method === 'tools/call' && control.nativeProgress) control.event();
     if(mcp.method==='hold'){held.push(value);return;}const result=mcp.method==='resources/read'?{contents:[{uri:'a',text:'one'},{uri:'b',mimeType:'text/plain',blob:'dHdv'}]}:mcp.method==='tools/list'?{tools:[{name:'owned'}]}:{accepted:true};reply(value,{type:'cvm.request.result',id:row.id,...(mcp.method!==undefined&&mcp.id!==undefined?{message:{jsonrpc:'2.0',id:mcp.id,result}}:{})});}
   else reply(value,{type:row.type+'.result',id:row.id,...(row.type==='cvm.registry.has'?{has:false}:row.type==='cvm.close'?{}:{error:'unsupported method'})});
  }}});
 },{generation,pubkey,alternate,schemaHash,html,hash,version:digest(hash+' /index.html\n'),granted,modern,directory});
 await page.goto(`/assets/runtime/index.html?source=published&sessionId=${generation}`);await expect(page.frameLocator('#napplet').getByText('CVM fixture')).toBeVisible();
 const guest=await(await page.locator('#napplet').elementHandle())!.contentFrame();if(!guest)throw Error('missing guest');if (!modern && waitForShell) await guest.evaluate(async()=>{await(window as any).napplet.shell.ready();});return guest;
}
test('modern CVM shares the Media port and receives native replies and events before Shell readiness', async ({page}) => {
 const readWire = await holdShellReadiness(page);
 const guest = await open(page,true,true);
 const result = await guest.evaluate(async pubkey => {
   const {cvm,media} = (window as any).napplet;
   cvm.onEvent(({server}: {server:{pubkey:string}}) => {document.body.dataset.provider = server.pubkey;});
   const tools = await cvm.listTools({pubkey});
   const invalid = await media.createSession({owner:'shell',source:{}});
   await cvm.close({pubkey});
   return {tools,invalid};
 },pubkey);
 expect(result).toEqual({tools:[{name:'owned'}],invalid:{error:'Unsupported media request.'}});
 await guest.evaluate(async pubkey => (window as any).napplet.cvm.listTools({pubkey}), pubkey);
 await page.evaluate(() => (window as any).__cvm.event());
 await expect(guest.locator('body')).toHaveAttribute('data-provider',pubkey);
 expect(await readWire()).toEqual({
   transfers:1,windowTypes:['napplet.hello'],portTypes:['shell.ready','cvm.request','media.session.create','cvm.close','cvm.request'],
 });
});
test('injected CVM wrappers preserve MCP bytes/typed IDs and all Resource contents in private native lane',async({page})=>{
 const guest=await open(page);const result=await guest.evaluate(async pubkey=>{
  const api=(window as any).napplet.cvm,server={pubkey};
  async function check(name:string,action:()=>Promise<unknown>){try{return await action();}catch(error){throw Error(name+': '+(error as Error).message);}}
  return {tools:await check('tools',()=>api.listTools(server)),resources:await check('resources',()=>api.readResource(server,'owned://all')),
   raw:await check('raw',()=>api.request(server,{jsonrpc:'2.0',id:-2,method:'owned',params:{temperature:0.5,text:'\ud800'}})),
   notification:await check('notification',()=>api.request(server,{jsonrpc:'2.0',method:'notifications/owned'})),has:await check('registry',()=>api.registry.has({family:'owned'}))};
 },pubkey);
 expect(result).toEqual({tools:[{name:'owned'}],resources:[{uri:'a',text:'one'},{uri:'b',mimeType:'text/plain',blob:'dHdv'}],raw:{jsonrpc:'2.0',id:-2,result:{accepted:true}},notification:null,has:false});
 const rows=await page.evaluate(()=>(window as any).__cvm.requests.map((row:any)=>JSON.parse(row.message)));
 expect(rows[2].message).toContain('"id":-2');expect(JSON.parse(rows[2].message).params).toEqual({temperature:0.5,text:'\ud800'});expect(rows.every((r:any)=>!('scope'in r)&&!('token'in r))).toBe(true);
});
test('120s operation survives ordinary30s; server callbacks require genuine parent delivery',async({page})=>{
 const guest=await open(page);await page.clock.install();
 await guest.evaluate(pubkey=>{const api=(window as any).napplet.cvm;(window as any).__events=[];api.onEvent((event:unknown)=>(window as any).__events.push(event));(window as any).__legacy=[];api.onEvent((server:unknown,message:unknown)=>(window as any).__legacy.push({server,message}));(window as any).__held=api.request({pubkey},{jsonrpc:'2.0',id:'held',method:'hold'},{timeoutMs:120000});(window as any).__done=false;(window as any).__held.then(()=>{(window as any).__done=true;});},pubkey);
 await expect.poll(()=>page.evaluate(()=>(window as any).__cvm.held.length)).toBe(1);await page.clock.runFor(31000);expect(await guest.evaluate(()=>(window as any).__done)).toBe(false);
 await guest.evaluate(()=>{window.dispatchEvent(new MessageEvent('message',{source:parent,data:{type:'cvm.event',server:{pubkey:'bad'},message:{}}}));});expect(await guest.evaluate(()=>(window as any).__events.length)).toBe(0);
 await page.evaluate(()=>{(window as any).__cvm.event();(window as any).__cvm.finish();});await expect.poll(()=>guest.evaluate(()=>(window as any).__done)).toBe(true);expect(await guest.evaluate(()=>(window as any).__events.length)).toBe(1);expect(await guest.evaluate(()=>(window as any).__legacy[0].server.pubkey)).toBe(pubkey);
});
test('ungranted opaque guest has no namespace and raw CVM cannot reach native',async({page})=>{const guest=await open(page,false);expect(await guest.evaluate(()=>typeof(window as any).napplet.cvm)).toBe('undefined');await guest.evaluate(()=>parent.postMessage({type:'cvm.request',id:'forged',server:{pubkey:'4'.repeat(64)},message:{jsonrpc:'2.0',id:1,method:'ping'}},'*'));await page.waitForTimeout(50);expect(await page.evaluate(()=>(window as any).__cvm.requests)).toEqual([]);});

test('the published guest inherits a neutral document base', async ({page}) => {
  const guest = await open(page);
  expect(await guest.evaluate(() => document.baseURI)).toBe('about:blank');
});


for (const modern of [true,false]) {
  test(`directory CVM projects verified entries and reviews one exact execution (${modern?'modern':'older manifest'})`, async ({page}) => {
    const guest = await open(page,true,modern,true);
    const observation = await guest.evaluate(async ({pubkey,alternate,schemaHash,modern}) => {
      const api = (window as any).napplet.cvm;
      const selector = {family:'a different local label',schemaHash};
      if (!modern) parent.postMessage({type:'cvm.directory',id:'guest-carrier',
        operation:{type:'cvm.discover',id:'guest-carrier'},timeoutMs:1000},'*');
      const initial = await api.registry.has(selector);
      const discovered = await api.discover({limit:2});
      const listed = await api.registry.list();
      const mismatched = await api.registry.call(selector,'wrong').catch((e:Error) => e.message);
      const wrongHash = await api.registry.call({schemaHash:'b'.repeat(64)},'search').catch((e:Error) => e.message);
      const unavailable = await api.registry.call(selector,'search',{}, {server:{pubkey:'6'.repeat(64)}}).catch((e:Error) => e.message);
      const pin = {pubkey:alternate,relays:['wss://exact.example.org']};
      const result = await api.registry.call(selector,'search',{query:'proof'},{server:pin,cache:'no-store',timeoutMs:5000});
      const has = await api.registry.has(selector);
      const pinned = await api.registry.has(selector,{server:pin});
      const other = await api.registry.has(selector,{server:{pubkey}});
      const selected = (await api.registry.describe(selector)).selected;
      await api.close(pin);
      return {initial,discovered,listed,mismatched,wrongHash,unavailable,result,has,pinned,other,selected,afterClose:await api.registry.has(selector)};
    },{pubkey,alternate,schemaHash,modern});
    expect(observation).toMatchObject({
      initial:false,discovered:[{pubkey},{pubkey:alternate}],listed:[{schemaHashes:[schemaHash]}],
      mismatched:'schema mismatch',wrongHash:'schema mismatch',unavailable:'provider unavailable',
      result:{accepted:true},has:true,pinned:true,other:false,selected:{pubkey:alternate},afterClose:false,
    });
    expect(observation.listed[0].selected).toBeUndefined();
    const captured = await page.evaluate(() => {
      const {requests,reads} = (window as any).__cvm;
      return {requests:requests.map((row:any)=>JSON.parse(row.message)),reads};
    });
    expect(captured.requests.map(({type}:{type:string})=>type)).toEqual(['cvm.request','cvm.close']);
    const execution = captured.requests[0];
    expect(execution.server).toEqual({pubkey:alternate,relays:['wss://exact.example.org']});
    expect(JSON.parse(execution.message)).toMatchObject({method:'tools/call',params:{name:'search',arguments:{query:'proof'}}});
    expect(execution.options.timeoutMs).toBeLessThanOrEqual(5000);
    expect(captured.reads.every(({id,operation}:{id:string;operation:object}) =>
      id !== 'guest-carrier' && !('tool' in operation) && !('args' in operation))).toBe(true);
  });
}

test('registry lookup consumes the execution deadline and payment gates never replay', async ({page}) => {
  const guest = await open(page,true,true,true);
  await page.evaluate(() => {(window as any).__cvm.directoryDelay = 100;});
  const expired = await guest.evaluate(async schemaHash => (window as any).napplet.cvm.registry.call(
    {schemaHash},'search',{}, {timeoutMs:30}).catch((error:Error)=>error.message),schemaHash);
  expect(expired).toBe('relay timeout');
  expect(await page.evaluate(()=>(window as any).__cvm.requests)).toEqual([]);
  await page.evaluate(() => {(window as any).__cvm.nativeError = 'payment required';});
  const denied = await guest.evaluate(async schemaHash => (window as any).napplet.cvm.registry.call(
    {schemaHash},'search',{}, {timeoutMs:1000}).catch((error:Error)=>error.message),schemaHash);
  expect(denied).toBe('payment required');
  const requests = await page.evaluate(()=>(window as any).__cvm.requests.map((row:any)=>JSON.parse(row.message)));
  expect(requests).toHaveLength(1);
  expect(requests[0].options.timeoutMs).toBeLessThanOrEqual(900);
  expect(requests[0].server.pubkey).toBe(pubkey);
});

test('a reviewed directory grant keeps reachability scoped to one guest', async ({page,context}) => {
  const second = await context.newPage();
  const a = await open(page,true,true,true);
  const b = await open(second,true,true,true);
  await a.evaluate(pubkey => (window as any).napplet.cvm.listTools({pubkey}),pubkey);
  const has = (frame:typeof a) => frame.evaluate(schemaHash =>
    (window as any).napplet.cvm.registry.has({schemaHash}),schemaHash);
  expect(await has(a)).toBe(true);
  expect(await has(b)).toBe(false);
  expect(await second.evaluate(()=>(window as any).__cvm.reads)).toEqual([]);
});


test('closing a provider during registry lookup prevents later execution', async ({page}) => {
  const guest = await open(page,true,true,true);
  await page.evaluate(() => {(window as any).__cvm.holdDirectory = true;});
  await guest.evaluate(({pubkey,schemaHash}) => {
    const api = (window as any).napplet.cvm;
    (window as any).__outcome = api.registry.call({schemaHash},'search',{}, {server:{pubkey}})
      .catch((error:Error)=>error.message);
  },{pubkey,schemaHash});
  await expect.poll(() => page.evaluate(()=>(window as any).__cvm.reads.length),{intervals:[10]}).toBe(1);
  await guest.evaluate(pubkey => (window as any).napplet.cvm.close({pubkey}),pubkey);
  await page.evaluate(() => (window as any).__cvm.releaseDirectory());
  expect(await guest.evaluate(()=>(window as any).__outcome)).toBe('session closed');
  expect(await page.evaluate(()=>(window as any).__cvm.requests.map((row:any)=>JSON.parse(row.message).type))).toEqual(['cvm.close']);
});


test('an unpinned registry call reopens the selected provider for events after Close', async ({page}) => {
  const guest = await open(page,true,true,true);
  await guest.evaluate(async pubkey => {
    const api = (window as any).napplet.cvm;
    api.onEvent(() => { document.body.dataset.progress = String(Number(document.body.dataset.progress ?? 0) + 1); });
    await api.close({pubkey});
  },pubkey);
  await page.evaluate(() => {
    const control = (window as any).__cvm;
    control.event();
    control.nativeProgress = true;
  });
  await guest.evaluate(schemaHash => (window as any).napplet.cvm.registry.call({schemaHash},'search'),schemaHash);
  await expect(guest.locator('body')).toHaveAttribute('data-progress','1');
});


test('older-format CVM can read the directory while Shell readiness is withheld', async ({page}) => {
  await page.addInitScript(() => {
    if (window !== top) return;
    window.addEventListener('message', event => {
      if (event.source === document.querySelector('iframe')?.contentWindow && event.data?.type === 'shell.ready') {
        event.stopImmediatePropagation();
      }
    });
  });
  const guest = await open(page,true,false,true,false);
  const result = await guest.evaluate(async () => {
    const {cvm,shell} = (window as any).napplet;
    return {servers:await cvm.discover(), services:shell.services};
  });
  expect(result).toMatchObject({servers:[{pubkey},{pubkey:alternate}],services:[]});
});
