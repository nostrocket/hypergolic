import {
  captureMcp, captureOptions, captureServer, CvmError, cvmObject, cvmRecord,
  type CvmClose, type CvmOperation, type CvmRequest, type CvmServer,
} from '../../src/cvm/cvm-contract';
import {CVM_DIRECTORY_READ, CVM_DIRECTORY_READ_LIMIT_MS, type CvmDirectoryOperation} from '../../src/cvm/cvm-directory-bridge';
import {RequestHistory} from '../../src/runtime/request-history';

type Reply = Readonly<Record<string, unknown>>;
type DirectoryRead = (message: {type: typeof CVM_DIRECTORY_READ; id: string; operation: CvmDirectoryOperation; timeoutMs: number}, timeoutMs: number) => Promise<unknown>;

const reachableMs = 2 * 60_000;
const reachableLimit = 16;

function advertisedProviders(value: unknown): CvmServer[] {
  if (!Array.isArray(value)) throw new CvmError('invalid request');
  return value.map(captureServer);
}

function captureEntry(value: unknown) {
  const row = cvmRecord(value, ['family', 'schemaHashes', 'tools', 'providers']);
  if (!Array.isArray(row.tools) || !Array.isArray(row.schemaHashes)) throw new CvmError('invalid message');
  return {family: row.family, tools: row.tools as unknown[], schemaHashes: row.schemaHashes as unknown[],
    providers: advertisedProviders(row.providers)};
}

export function createCvmDirectoryRouter(
  read: DirectoryRead,
  native: (request: CvmOperation) => Promise<Reply>,
  live: () => boolean,
  reopenProvider: (pubkey: string) => void,
) {
  const registryCalls = new RequestHistory(1024);
  const reachable = new Map<string, {server: CvmServer; until: number}>();
  let closeRevision = 0;
  const invalidate = () => {
    reachable.clear();
    closeRevision++;
  };
  const onVisibility = () => { if (document.hidden) invalidate(); };
  document.addEventListener('visibilitychange', onVisibility);

  function recent(providers: readonly CvmServer[], pin?: CvmServer): CvmServer | undefined {
    for (const [pubkey, row] of reachable) {
      if (row.until <= performance.now()) reachable.delete(pubkey);
    }
    return providers.find(provider => {
      const known = reachable.get(provider.pubkey)?.server;
      return known && (!pin || pin.pubkey === provider.pubkey &&
        (pin.relays === undefined || JSON.stringify(pin.relays) === JSON.stringify(known.relays)));
    });
  }

  async function requestNative(request: CvmRequest | CvmClose): Promise<Reply> {
    if (request.type === 'cvm.close') {
      closeRevision++;
      reachable.delete(request.server.pubkey);
    }
    const revision = closeRevision;
    const reply = await native(request);
    if (request.type === 'cvm.request' && request.message.id !== undefined && request.message.method !== undefined &&
        reply.error === undefined && reply.message !== undefined && live() && revision === closeRevision && !document.hidden) {
      try {
        const message = captureMcp(reply.message);
        if (message.id === request.message.id && message.result !== undefined) {
          const pubkey = request.server.pubkey;
          reachable.delete(pubkey);
          if (reachable.size >= reachableLimit) reachable.delete(reachable.keys().next().value!);
          reachable.set(pubkey, {server: request.server, until: performance.now() + reachableMs});
        }
      } catch { /* Only a correlated authenticated result establishes reachability. */ }
    }
    return reply;
  }

  async function directory(operation: CvmDirectoryOperation, deadline: number): Promise<Reply> {
    const id = crypto.randomUUID();
    const started = performance.now();
    const readDeadline = Math.min(deadline, started + CVM_DIRECTORY_READ_LIMIT_MS);
    const timeoutMs = Math.floor(readDeadline - started);
    if (timeoutMs < 1) throw new CvmError('relay timeout');
    let raw: unknown;
    try {
      raw = await read({type: CVM_DIRECTORY_READ, id, operation: {...operation, id}, timeoutMs}, timeoutMs + 200);
    } catch {
      if (!live()) throw new CvmError('session closed');
      throw new CvmError(performance.now() >= readDeadline ? 'relay timeout' : 'policy denied');
    }
    if (!live()) throw new CvmError('session closed');
    if (performance.now() >= readDeadline) throw new CvmError('relay timeout');
    const receipt = cvmRecord(raw, ['type', 'id'], ['response', 'error']);
    if (receipt.type !== CVM_DIRECTORY_READ + '.result' || receipt.id !== id) throw new CvmError('invalid message');
    const type = operation.type + '.result';
    if (typeof receipt.error === 'string') return {type, id: operation.id, error: receipt.error};
    const response = cvmRecord(receipt.response, ['type', 'id'],
      ['servers', 'entries', 'entry', 'providers']);
    if (response.type !== type || response.id !== id) throw new CvmError('invalid message');
    return {...response, type, id: operation.id};
  }

  function withSelection(value: unknown, pin?: CvmServer) {
    const entry = captureEntry(value);
    const selected = recent(entry.providers, pin);
    return {...entry, ...(selected ? {selected: pin?.relays === undefined ? selected : pin} : {})};
  }

  async function call(request: CvmDirectoryOperation, received: number): Promise<Reply> {
    const directoryDeadline = received + CVM_DIRECTORY_READ_LIMIT_MS;
    const base = {type: request.type + '.result', id: request.id};
    if (request.type === 'cvm.discover') return directory(request, directoryDeadline);
    if (request.type === 'cvm.registry.list') {
      const response = await directory(request, directoryDeadline);
      if ('error' in response) return response;
      const {entries} = response;
      if (!Array.isArray(entries)) throw new CvmError('invalid message');
      return {...base, entries: entries.map(entry => withSelection(entry))};
    }

    const row = cvmRecord(request, ['type', 'id', 'selector'], ['tool', 'args', 'options']);
    const selector = cvmRecord(row.selector, [], ['family', 'schemaHash']);
    const options = cvmRecord(row.options ?? {}, [], ['server', 'timeoutMs', 'initialize', 'payment', 'cache']);
    const {server, cache: _cache, ...requestOptions} = options;
    const pin = server === undefined ? undefined : captureServer(server);
    if (request.type === 'cvm.registry.has' && !recent([...reachable.values()].map(row => row.server), pin)) {
      return {...base, has: false};
    }
    if (request.type === 'cvm.registry.has' || request.type === 'cvm.registry.describe') {
      const response = await directory(request, directoryDeadline);
      if ('error' in response) return response;
      return request.type === 'cvm.registry.has'
        ? {...base, has: recent(advertisedProviders(response.providers), pin) !== undefined}
        : {...base, entry: withSelection(response.entry, pin)};
    }

    if (registryCalls.claim(request.id)) throw new CvmError('policy denied');
    const nativeOptions = captureOptions(requestOptions);
    const deadline = received + nativeOptions.timeoutMs;
    const revision = closeRevision;
    const describe = {type: 'cvm.registry.describe' as const, id: request.id, selector,
      ...(pin ? {options: {server: pin}} : {})};
    const description = await directory(describe, deadline);
    if ('error' in description) return {...base, error: description.error};
    const entry = captureEntry(description.entry);
    const schemaHashes = new Set(entry.schemaHashes);
    if (!entry.tools.some(tool => {
          const candidate = cvmRecord(tool, ['name', 'schemaHash', 'inputSchema'], ['description', 'outputSchema']);
          return candidate.name === row.tool && schemaHashes.has(candidate.schemaHash) &&
            (selector.schemaHash === undefined || candidate.schemaHash === selector.schemaHash);
        }) || selector.schemaHash !== undefined && (entry.tools.length !== 1 || entry.schemaHashes.length !== 1) ||
        selector.schemaHash === undefined && entry.family !== selector.family) {
      throw new CvmError('schema mismatch');
    }
    const provider = pin ? entry.providers.find(candidate => candidate.pubkey === pin.pubkey) :
      recent(entry.providers) ?? entry.providers[0];
    if (!provider) throw new CvmError('provider unavailable');
    if (revision !== closeRevision) throw new CvmError('session closed');
    const args = row.args === undefined ? {} : {arguments: cvmObject(row.args)};
    const message = captureMcp({
      jsonrpc: '2.0', id: crypto.randomUUID(), method: 'tools/call',
      params: {name: row.tool, ...args},
    });
    const timeoutMs = Math.floor(deadline - performance.now());
    if (timeoutMs < 1) throw new CvmError('relay timeout');
    reopenProvider(provider.pubkey);
    const reply = await requestNative({
      type: 'cvm.request', id: crypto.randomUUID(), server: pin?.relays === undefined ? provider : pin,
      message, options: {...nativeOptions, timeoutMs},
    });
    if (typeof reply.error === 'string') return {...base, error: reply.error};
    const mcp = captureMcp(reply.message);
    if (mcp.id !== message.id || mcp.method !== undefined) throw new CvmError('invalid message');
    if (mcp.error) return {...base, error: mcp.error.message || 'MCP request failed'};
    return {...base, result: mcp.result};
  }

  return {
    call: (request: CvmOperation, received: number): Promise<Reply> => request.type === 'cvm.request' || request.type === 'cvm.close'
      ? requestNative(request) : call(request, received),
    close() {
      document.removeEventListener('visibilitychange', onVisibility);
      invalidate();
    },
  };
}
