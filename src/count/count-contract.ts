import { NATIVE_RELAY_REQUEST_BYTES, parseQueryFilters, type QueryFilter } from '../network/relay-query-contract.ts';
import { encryptedEventKind } from '../security/encrypted-event.ts';
import { text, utf8Bytes } from '../storage/codec.ts';

export type CountOptions = Readonly<{approximate: boolean; hll: boolean}>;
export type CountRequest = Readonly<{type: 'count.query'; id: string; filters: readonly QueryFilter[]; options: CountOptions}>;
const errors = ['invalid-filter', 'unsupported-filter', 'too-expensive', 'exact-count-unavailable',
  'count-unavailable', 'relay-refused', 'policy-denied', 'timeout', 'unsupported'] as const;
export type CountResult = Readonly<{ok: true; count: number; approximate?: true; hll?: string}>
  | Readonly<{ok: false; error: typeof errors[number]}>;

type Failure = Extract<CountResult,{ok:false}>;
export class CountRequestError extends Error {
  readonly code: Failure['error'];
  constructor(code: Failure['error']) { super(code); this.code = code; }
}
function record(input: unknown): input is Record<string,unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input) && Object.getPrototypeOf(input) === Object.prototype;
}

export function parseCountRequest(input: unknown): CountRequest {
  if (!record(input) || input.type !== 'count.query' || !Object.hasOwn(input,'filters') ||
      Object.keys(input).some(key => !['type','id','filters','options'].includes(key))) throw new CountRequestError('invalid-filter');
  const options = Object.hasOwn(input,'options') ? input.options : {};
  if (!record(options) || Object.entries(options).some(([key,value]) =>
      !['approximate','hll'].includes(key) || typeof value !== 'boolean')) throw new CountRequestError('invalid-filter');
  let filters: readonly QueryFilter[];
  let id: string;
  try {
    id = text(input.id,128);
    // NIP-45 takes the supplied filters as a single OR query. Do not inject a REQ page size.
    filters = parseQueryFilters(input.filters,Number.MAX_SAFE_INTEGER,4,false,null);
  } catch { throw new CountRequestError('invalid-filter'); }
  for (const filter of filters) {
    if (filter.limit !== undefined) throw new CountRequestError('unsupported-filter');
    if (!Array.isArray(filter.kinds) || filter.kinds.some(encryptedEventKind)) throw new CountRequestError('policy-denied');
    if (!('ids' in filter || 'authors' in filter || Object.keys(filter).some(key => key.startsWith('#'))))
      throw new CountRequestError('too-expensive');
  }
  return {type:'count.query', id, filters, options:{approximate:options.approximate === true, hll:options.hll === true}};
}

export function countWire(subscription: string, request: CountRequest): string {
  const wire = JSON.stringify(['COUNT',subscription,...request.filters]);
  if (utf8Bytes(wire) > NATIVE_RELAY_REQUEST_BYTES) throw new CountRequestError('too-expensive');
  return wire;
}

export function unavailableCount(options: CountOptions): CountResult {
  return {ok: false, error: options.approximate ? 'count-unavailable' : 'exact-count-unavailable'};
}

/** NIP-45 explicitly allows probabilistic counts without an approximate marker. */
export function readCountReply(frame: unknown, subscription: string, options: CountOptions): CountResult {
  if (!Array.isArray(frame) || frame.length !== 3 || frame[1] !== subscription) return unavailableCount(options);
  if (frame[0] === 'CLOSED' && typeof frame[2] === 'string') return {ok:false,error:'relay-refused'};
  const body: unknown = frame[2];
  if (frame[0] !== 'COUNT' || !record(body) || typeof body.count !== 'number' ||
      !Number.isSafeInteger(body.count) || body.count < 0 || body.limited === true ||
      (Object.hasOwn(body,'approximate') && typeof body.approximate !== 'boolean')) return unavailableCount(options);
  const estimated = body.approximate !== false;
  if (estimated && !options.approximate) return {ok:false,error:'exact-count-unavailable'};
  return success(body.count, estimated, body.hll, options);
}

function success(count: number, approximate: boolean, sketch: unknown, options: CountOptions): CountResult {
  const hll = options.hll && typeof sketch === 'string' && /^[0-9a-f]{512}$/i.test(sketch) ? sketch.toLowerCase() : undefined;
  return {ok:true, count, ...(approximate ? {approximate:true} : {}), ...(hll ? {hll} : {})};
}

/** Enforce the guest-visible result and accuracy options after crossing the native boundary. */
export function projectCountResult(input: unknown, request: CountRequest): CountResult {
  const {id, options} = request;
  if (!record(input) || input.type !== 'count.query.result' || input.id !== id) return unavailableCount(options);
  if (input.ok === false) {
    const error = errors.find(value => value === input.error);
    return error ? {ok:false, error} : unavailableCount(options);
  }
  const {count, approximate} = input;
  if (input.ok !== true || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 ||
      (approximate !== undefined && approximate !== true) || (approximate && !options.approximate)) return unavailableCount(options);
  return success(count, approximate === true, input.hll, options);
}
