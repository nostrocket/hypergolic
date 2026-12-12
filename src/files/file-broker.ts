import {base64} from '@scure/base';
import type {ShellDatabase} from '../storage/database.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {DIRECTORY, MAX_FILE, FILE_OPERATIONS, virtualName} from './documents.ts';
import {DEVICE_FILE,filePicker} from './file-picker.ts';
import {announceFileChange} from './file-watches.ts';
import {leafName} from './document-tree.ts';

export type DeviceFile = {name:string; data:string} | {error:string};
const pickers = new Set(['pickFile','pickSaveFile','pickDirectory','pickFiles']);

export async function dispatchFile(database: ShellDatabase, registration: NativeRegistration, request: Record<string,unknown>,
  active: () => void, browse?: () => Promise<DeviceFile>, title = registration.appId) {
  const operation = String(request.type).slice(3);
  if (!FILE_OPERATIONS.some(method => method === operation)) return {error:'unsupported'};
  if (!database.document) return {error:'io-error'};
  const owner = {...registration,assertActive:active};
  if (!pickers.has(operation)) {
    const result = await database.document(owner,request);
    active();
    if (!result.error) {
      if (operation === 'move') {
        announceFileChange(database,registration,request.fromPath,true);
        announceFileChange(database,registration,request.toPath,true);
      } else if (operation === 'write' || operation === 'mkdir' || operation === 'remove') {
        announceFileChange(database,registration,request.path,operation === 'remove');
      }
    }
    return result;
  }
  const tree = registration.fsProfile === 'documents-tree-v1';
  const directory = operation === 'pickDirectory';
  const multiple = operation === 'pickFiles';
  const save = operation === 'pickSaveFile';
  if (!tree && (directory || multiple)) return {error:'unsupported'};
  if (Object.keys(request).some(key => !['type','id','options'].includes(key)) ||
      (request.options !== undefined && (!request.options || typeof request.options !== 'object' || Array.isArray(request.options)))) return {error:'invalid-data'};
  const options = request.options as {suggestedName?: unknown; permissions?: unknown} | undefined;
  const permissions = options?.permissions ?? (directory ? ['read','list'] : save ? ['write','create'] : ['read']);
  const offered = new Set(directory ? ['list','read','write','create','delete','watch'] : save ? ['write','create'] : ['read']);
  if (!Array.isArray(permissions) || !permissions.every(p => offered.has(p))) return {error:'permission-denied'};
  const {entries} = await database.document(owner,{type:tree ? 'fs.__pickerEntries' : 'fs.list',path:DIRECTORY});
  if (!Array.isArray(entries)) return {error:'io-error'};
  const names: string[] = entries.flatMap(entry => entry.kind === (directory ? 'directory' : 'file') ? [entry.path.slice(DIRECTORY.length + 1)] : []);
  if (directory) names.unshift('/');
  const hint = options?.suggestedName;
  const suggestedName = typeof hint === 'string' && !hint.includes('/') && validName(hint) ? hint : 'Untitled.txt';
  const selection = await filePicker.choose({app:title,deviceFiles:operation === 'pickFile' && !!browse,save,directory,multiple,names,suggestedName},active);
  active();
  if (selection === null) return {error:'cancelled'};
  if (selection === DEVICE_FILE) {
    if (operation !== 'pickFile' || !browse || !database.importDocument) return {error:'unsupported'};
    const selected = await browse();
    active();
    if ('error' in selected) return {error:selected.error};
    if (selected.data.length > Math.ceil(MAX_FILE / 3) * 4) return {error:'too-large'};
    const stored = await database.importDocument(owner,selected.name.normalize('NFC'),base64.decode(selected.data));
    if (stored.error) return {error:stored.error};
    announceFileChange(database,registration,stored.path);
    return {result:{entries:[{path:stored.path,name:stored.name,kind:'file',permissions}]}};
  }
  const chosen = Array.isArray(selection) ? selection : [selection];
  if (!chosen.length || chosen.length > (multiple ? 128 : 1) || new Set(chosen).size !== chosen.length) return {error:'invalid-data'};
  const allowedNames = new Set(names);
  const results = [];
  for (const name of chosen) {
    if (!save && !allowedNames.has(name)) return {error:'not-found'};
    const root = directory && name === '/';
    if (!root && (!validName(name) || (!tree && name.includes('/')))) return {error:'invalid-path'};
    const path = root ? DIRECTORY : DIRECTORY + '/' + name;
    const kind = directory ? 'directory' : 'file';
    const current = await database.document(owner,{type:'fs.stat',path});
    const metadata = current.metadata as {kind: string} | undefined;
    if (!metadata && (!save || current.error !== 'not-found')) return {error:current.error ?? 'not-found'};
    if (metadata && metadata.kind !== kind) return {error:directory ? 'not-a-directory' : 'not-a-file'};
    if (save && !metadata) {
      const parent = await database.document(owner,{type:'fs.stat',path:path.slice(0,path.lastIndexOf('/'))});
      if ((parent.metadata as {kind?:string} | undefined)?.kind !== 'directory') return {error:'not-a-directory'};
    }
    results.push({path,name:root ? 'Documents' : leafName(name),kind,permissions});
  }
  active();
  return {result:{entries:results}};
}
function validName(name: string) { return !!name && virtualName(DIRECTORY + '/' + name) === name; }
