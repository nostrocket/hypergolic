import {base64} from '@scure/base';
import type {Access} from '../storage/connection.ts';
import type {TrustedApp} from '../storage/ports.ts';
import {changeTree, leafName, MAX_ENTRIES, mkdir, OWNER, parentName, readTree, type Entry} from './document-tree.ts';

export type DocumentOwner = TrustedApp & {readonly fsProfile?: 'documents-tree-v1'};
export const DIRECTORY = '/Documents';
const CHUNK = 128 * 1024;
export const MAX_FILE = 2 * 1024 * 1024;
export const FILE_OPERATIONS = ['info', 'list', 'stat', 'read', 'write', 'pickFile', 'pickSaveFile','pickFiles','pickDirectory','mkdir','move','remove','watch','unwatch'] as const;
const permissions = ['read', 'list', 'write', 'create'];
type Row = {name: string; bytes: Uint8Array; revision: number | string; modified: number};
type Failure = {error: string};
type Fields = Record<string, unknown>;
const record = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const uint = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
function keys(input: Fields, allowed: string[]): boolean {
  const fields = new Set(allowed);
  return Object.keys(input).every(key => fields.has(key));
}
export function virtualName(path: unknown): string | Failure {
  if (typeof path !== 'string' || path.length > 300 || !path.startsWith('/') || /[\\\p{Cc}\p{Cf}]/u.test(path)) return {error:'invalid-path'};
  if (path === '/') return '';
  const parts = path.normalize('NFC').split('/').slice(1);
  if (parts.some(part => !part || part === '.' || part === '..' || /^[a-z]:/i.test(part))) return {error:'invalid-path'};
  if (parts[0] !== 'Documents') return {error:'not-found'};
  return parts.slice(1).join('/');
}
function decode(data: unknown): Uint8Array | Failure {
  if (typeof data !== 'string') return {error:'invalid-data'};
  if (data.length > Math.ceil(CHUNK / 3) * 4) return {error:'too-large'};
  try {
    const binary = base64.decode(data);
    if (binary.length > CHUNK) return {error:'too-large'};
    if (base64.encode(binary) !== data) return {error:'invalid-data'};
    return binary;
  } catch { return {error:'invalid-data'}; }
}
function metadata(entry: Entry) {
  return {path:DIRECTORY + '/' + entry.name, name:leafName(entry.name), kind:entry.kind, modifiedAt:entry.modified,
    ...(entry.kind === 'file' ? {size:entry.size} : {})};
}

export async function documentOperation(io: Access, owner: DocumentOwner, input: Fields): Promise<Fields> {
  const scope = [owner.user, owner.publisher, owner.appId];
  const expanded = owner.fsProfile === 'documents-tree-v1';
  const grants = expanded ? [...permissions,'delete','watch'] : permissions;
  const root = {path:DIRECTORY, name:'Documents', permissions:grants};
  if (input.type === 'fs.info') return {info:{roots:[root], limits:{maxReadBytes:CHUNK, maxWriteBytes:CHUNK, maxWatchCount:expanded ? 8 : 0}}};
  const type = String(input.type);
  const treeMethod = ['fs.__pickerEntries','fs.mkdir','fs.move','fs.remove'].includes(type);
  if ((!expanded || !treeMethod) && !['fs.read','fs.write','fs.list','fs.stat'].includes(type)) return {error:'unsupported'};
  const allowed = type === 'fs.move' ? ['id','type','fromPath','toPath'] : ['id','type','path'];
  if (['fs.read','fs.write','fs.mkdir'].includes(type)) allowed.push('options');
  if (type === 'fs.write') allowed.push('data');
  if (type === 'fs.remove') allowed.push('recursive');
  if (!keys(input,allowed)) return {error:'invalid-data'};
  const options = input.options === undefined ? {} : input.options;
  if (!record(options)) return {error:'invalid-data'};
  const name = virtualName(type === 'fs.move' ? input.fromPath : input.path);
  if (typeof name !== 'string') return name;
  if (!expanded && name.includes('/')) return {error:'not-found'};
  if (!name && treeMethod && type !== 'fs.__pickerEntries') return {error:'policy-denied'};
  if (type === 'fs.list' && input.path === '/') return {entries:[{path:DIRECTORY,name:'Documents',kind:'directory'}]};
  const tree = await readTree(io,scope);
  if (type === 'fs.__pickerEntries') return {entries:[...tree.values()].map(metadata)};
  if (type === 'fs.mkdir') {
    if (!keys(options,['recursive']) || (options.recursive !== undefined && typeof options.recursive !== 'boolean')) return {error:'invalid-data'};
    return mkdir(io,scope,tree,name,options.recursive === true);
  }
  if (type === 'fs.move') {
    const target = virtualName(input.toPath);
    if (typeof target !== 'string') return target;
    if (!target) return {error:'policy-denied'};
    return changeTree(io,scope,tree,name,target,false);
  }
  if (type === 'fs.remove') {
    if (input.recursive !== undefined && typeof input.recursive !== 'boolean') return {error:'invalid-data'};
    return changeTree(io,scope,tree,name,undefined,input.recursive === true);
  }
  const entry = tree.get(name);
  if (entry?.kind === 'directory' && !expanded) return {error:'not-found'};
  if (!name || entry?.kind === 'directory') {
    if (type === 'fs.stat') {
      const permissions = input.path === '/' ? (expanded ? ['list','watch'] : ['list']) : grants;
      return {metadata:{path:name ? DIRECTORY + '/' + name : input.path,kind:'directory',permissions}};
    }
    if (type !== 'fs.list') return {error:'not-a-file'};
    const entries = [...tree.values()].filter(row => parentName(row.name) === name && (expanded || row.kind === 'file'));
    return {entries:entries.map(metadata)};
  }
  const [row] = entry ? await io.all<Row>('SELECT * FROM documents WHERE ' + OWNER + ' AND name = ?', ...scope, name) : [];
  if (type === 'fs.write') {
    const parent = parentName(name);
    if (parent && !tree.has(parent)) return {error:'not-found'};
    if (parent && tree.get(parent)?.kind !== 'directory') return {error:'not-a-directory'};
    if (!row && tree.size >= MAX_ENTRIES) return {error:'quota-exceeded'};
    return writeDocument(io,scope,name,row,options,input.data);
  }
  if (!row || !entry) return {error:'not-found'};
  if (type === 'fs.stat') {
    const {name: _name, ...file} = metadata(entry);
    return {metadata:{...file,revision:String(row.revision),permissions:expanded ? ['read','write','delete','watch'] : ['read','write']}};
  }
  if (type === 'fs.list') return {error:'not-a-directory'};
  const {offset = 0, length = CHUNK} = options;
  if (!keys(options,['offset','length']) || !uint(offset) || !uint(length)) return {error:'invalid-data'};
  if (length > CHUNK) return {error:'too-large'};
  const bytes = row.bytes.subarray(offset, offset + length);
  return {result:{data:base64.encode(bytes),offset,bytesRead:bytes.length,eof:offset + bytes.length >= row.bytes.length,size:row.bytes.length}};
}

async function writeDocument(io: Access, scope: string[], name: string, row: Row | undefined, options: Fields, data: unknown): Promise<Fields> {
  const {mode = 'replace', offset, ifRevision, ifAbsent} = options;
  if (!keys(options,['mode','offset','ifRevision','ifAbsent']) ||
      (mode !== 'replace' && mode !== 'append' && mode !== 'patch') ||
      (mode === 'patch' ? !uint(offset) : offset !== undefined) ||
      (ifAbsent !== undefined && typeof ifAbsent !== 'boolean') || (ifRevision !== undefined && typeof ifRevision !== 'string')) return {error:'invalid-data'};
  if ((ifAbsent && row) || (ifRevision !== undefined && (!row || String(row.revision) !== ifRevision))) return {error:'conflict'};
  const incoming = decode(data);
  if (!(incoming instanceof Uint8Array)) return incoming;
  const previous = row?.bytes.length ?? 0;
  const start = mode === 'append' ? previous : typeof offset === 'number' ? offset : 0;
  const size = mode === 'replace' ? incoming.length : Math.max(previous,start + incoming.length);
  if (size > MAX_FILE) return {error:'too-large'};
  const [usage] = await io.all<{files:number; total:number}>(
    'SELECT count(*) AS files, coalesce(sum(length(bytes)),0) AS total FROM documents WHERE ' + OWNER, ...scope);
  if (!usage || (!row && usage.files >= 128) || usage.total - previous + size > MAX_FILE * 4) return {error:'quota-exceeded'};
  const bytes = new Uint8Array(size);
  if (row && mode !== 'replace') bytes.set(row.bytes);
  bytes.set(incoming,start);
  await io.run("INSERT INTO documents (user,publisher,app,name,bytes,revision,modified) VALUES (?,?,?,?,?,('r'||hex(randomblob(16))),?) ON CONFLICT(user,publisher,app,name) DO UPDATE SET bytes=excluded.bytes,revision=excluded.revision,modified=excluded.modified", ...scope, name, bytes, Date.now());
  return {result:{bytesWritten:incoming.length,size}};
}

/** Called only with bytes selected by the shell-owned platform picker. */
export async function importDocument(io: Access, owner: TrustedApp, name: string, data: Uint8Array): Promise<Fields> {
  if (!name || name.includes('/') || virtualName(DIRECTORY + '/' + name) !== name) return {error:'invalid-path'};
  if (data.length > MAX_FILE) return {error:'too-large'};
  const scope = [owner.user, owner.publisher, owner.appId];
  const tree = await readTree(io, scope);
  if (tree.size >= MAX_ENTRIES || [...tree.values()].reduce((total,row) => total + row.size, data.length) > MAX_FILE * 4) return {error:'quota-exceeded'};
  const names = new Set(tree.keys());
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0,dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  let available = name;
  for (let index = 2; names.has(available); index++) available = base + ' (' + index + ')' + extension;
  const path = DIRECTORY + '/' + available;
  if (virtualName(path) !== available) return {error:'invalid-path'};
  await io.run("INSERT INTO documents (user,publisher,app,name,bytes,revision,modified) VALUES (?,?,?,?,?,('r'||hex(randomblob(16))),?)",
    ...scope,available,data,Date.now());
  return {path,name:available};
}
