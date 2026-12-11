import type {Access} from '../storage/connection.ts';

export const OWNER = 'user = ? AND publisher = ? AND app = ?';
export const MAX_ENTRIES = 128;
export type Entry = {name: string; kind: 'file' | 'directory'; size: number; modified: number};
export const parentName = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf('/')));
export const leafName = (name: string) => name.slice(name.lastIndexOf('/') + 1);

export async function readTree(io: Access, scope: string[]) {
  const entries = await io.all<Entry>(
    "SELECT name, 'file' AS kind, length(bytes) AS size, modified FROM documents WHERE " + OWNER +
    " UNION ALL SELECT name, 'directory' AS kind, 0 AS size, modified FROM document_directories WHERE " + OWNER +
    ' ORDER BY name', ...scope, ...scope);
  return new Map(entries.map(row => [row.name,row]));
}

// The database wraps each operation in BEGIN IMMEDIATE and checks the account
// lease before each statement and before commit. Names use literal comparisons.
export async function mkdir(io: Access, scope: string[], tree: Map<string, Entry>, name: string, recursive: boolean) {
  if (tree.has(name)) return {error:'already-exists'};
  const missing: string[] = [];
  for (let current = name; current; current = parentName(current)) {
    const entry = tree.get(current);
    if (entry?.kind === 'directory') break;
    if (entry) return {error:'not-a-directory'};
    if (current !== name && !recursive) return {error:'not-found'};
    missing.push(current);
  }
  if (tree.size + missing.length > MAX_ENTRIES) return {error:'quota-exceeded'};
  const modified = Date.now();
  const values = missing.map(() => '(?,?,?,?,?)').join(',');
  await io.run('INSERT INTO document_directories (user,publisher,app,name,modified) VALUES ' + values,
    ...missing.flatMap(directory => [...scope, directory, modified]));
  return {};
}

export async function changeTree(io: Access, scope: string[], tree: Map<string, Entry>, name: string,
  destination: string | undefined, recursive: boolean) {
  if (!tree.has(name)) return {error:'not-found'};
  const subtree = [...tree.values()].filter(row => row.name === name || row.name.startsWith(name + '/'));
  if (destination === undefined) {
    if (subtree.length > 1 && !recursive) return {error:'conflict'};
  } else {
    if (tree.has(destination)) return {error:'already-exists'};
    if (destination.startsWith(name + '/')) return {error:'conflict'};
    const parent = parentName(destination);
    if (parent && !tree.has(parent)) return {error:'not-found'};
    if (parent && tree.get(parent)?.kind !== 'directory') return {error:'not-a-directory'};
    if (subtree.some(row => '/Documents/'.length + destination.length + row.name.length - name.length > 300)) return {error:'invalid-path'};
  }
  const names = subtree.map(row => row.name);
  const filter = ' WHERE ' + OWNER + ' AND name IN (' + names.map(() => '?').join(',') + ')';
  function changeTable(table: 'documents' | 'document_directories') {
    if (destination === undefined) return io.run('DELETE FROM ' + table + filter, ...scope, ...names);
    return io.run('UPDATE ' + table + ' SET name = ? || substr(name,length(?) + 1)' + filter,
      destination, name, ...scope, ...names);
  }
  // Both statements share the same write transaction and account lease.
  await changeTable('documents');
  await changeTable('document_directories');
  return {};
}
