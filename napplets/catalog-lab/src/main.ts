import {intent} from '@napplet/sdk';
import './style.css';

type Role = {archetype:string; intents:{intent:string; convention:string}[]};
type Snapshot = {napplets:{identity:{dTag:string; aggregateHash:string}; archetypes:Role[]}[]; handlers:unknown[]};
const guest = window as Window & {napplet?:{catalog?:{get():Promise<Snapshot>}}};
function element<T extends HTMLElement>(id:string) { return document.getElementById(id) as T; }
const options = element<HTMLSelectElement>('action');
const refresh = element<HTMLButtonElement>('refresh');
const buttons = {choose:element<HTMLButtonElement>('choose'), default:element<HTMLButtonElement>('default')};
const actions = new Map<string,{archetype:string; action:string; convention:string}>();
const describe = (error:unknown) => error instanceof Error ? error.message : 'Request unavailable';
let closed = false;
window.addEventListener('pagehide', () => {closed = true;}, {once:true});

function displaySnapshot(snapshot:Snapshot) {
  if (closed) return;
  element('snapshot').textContent = JSON.stringify(snapshot, null, 2);
  for (const app of snapshot.napplets) for (const role of app.archetypes) for (const descriptor of role.intents) {
    const key = JSON.stringify([role.archetype, descriptor.convention]);
    if (actions.has(key)) continue;
    actions.set(key, {archetype:role.archetype, action:descriptor.intent, convention:descriptor.convention});
    options.add(new Option(role.archetype + ' · ' + descriptor.convention, key));
  }
  buttons.choose.disabled = buttons.default.disabled = actions.size === 0;
  element('status').textContent = snapshot.napplets.length + ' verified applications available.';
}

refresh.addEventListener('click', async () => {
  refresh.disabled = true;
  actions.clear(); options.replaceChildren();
  buttons.choose.disabled = buttons.default.disabled = true;
  element('snapshot').textContent = '';
  element('status').textContent = 'Reading verified applications…';
  try {
    if (!guest.napplet?.catalog) throw Error('Catalog access is unavailable.');
    const snapshot = await guest.napplet.catalog.get();
    displaySnapshot(snapshot);
  } catch (error) { if (!closed) element('status').textContent = describe(error); }
  finally {if (!closed) refresh.disabled = false;}
});

for (const handler of ['choose','default'] as const) buttons[handler].addEventListener('click', async () => {
  const action = actions.get(options.value);
  if (!action) return;
  try {
    const payload:unknown = JSON.parse(element<HTMLTextAreaElement>('payload').value);
    element('result').textContent = 'Waiting for Intent review…';
    const result = await intent.invoke({...action, handler, payload});
    if (!closed) element('result').textContent = JSON.stringify(result, null, 2);
  } catch (error) { if (!closed) element('result').textContent = describe(error); }
});
