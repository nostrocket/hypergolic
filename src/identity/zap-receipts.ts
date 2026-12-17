import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils.js';
import {bech32} from '@scure/base';
import type {NostrEvent} from 'nostr-tools/pure';
import type {RelayQueryService} from '../network/native-relay-query.ts';
import {parseQueryFilters, verifyQueryEvent} from '../network/relay-query-contract.ts';
import type {PublishedHttpsFetch} from '../napplets/published-source.ts';
import {publicKey, utf8Bytes} from '../storage/codec.ts';
import {IdentityDataError, profileFilters, profileFromEvents, verifiedIdentityEvents} from './identity-contract.ts';

const WORDS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const UNITS: Readonly<Record<string, bigint>> = {'': 100_000_000_000n, m: 100_000_000n, u: 100_000n, n: 100n};
export type ZapReceipt = Readonly<{eventId: string; sender: string; amount: number; content?: string}>;

export function lightningAddressUrl(address: string): string {
  const match = /^([a-z0-9_.-]{1,64})@([a-z0-9.-]{1,253})$/i.exec(address);
  const name = match?.[1], domain = match?.[2]?.toLowerCase();
  const labels = domain?.split('.') ?? [];
  if (!name || name === '.' || name === '..' || !domain || labels.length < 2 ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      !/^[a-z]/.test(labels.at(-1)!)) throw new IdentityDataError('identity zap wallet unavailable');
  return 'https://' + domain + '/.well-known/lnurlp/' + encodeURIComponent(name);
}

function invoiceFields(invoice: string): {amount: number; descriptionHash: string} {
  const decoded = bech32.decode(invoice as `${string}1${string}`, 4096);
  const match = /^lnbc([1-9][0-9]{0,14})([munp]?)$/.exec(decoded.prefix);
  if (!match || decoded.words.length < 111) throw Error('invalid zap invoice');
  const amountBase = BigInt(match[1]!), unit = match[2]!;
  if (unit === 'p' && amountBase % 10n !== 0n) throw Error('invalid fractional millisatoshi');
  const amount = unit === 'p' ? amountBase / 10n : amountBase * UNITS[unit]!;
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('invalid zap amount');
  const fields = decoded.words.slice(7, -104);
  let offset = 0;
  let descriptionHash: string | undefined;
  while (offset < fields.length) {
    if (fields.length - offset < 3) throw Error('invalid zap invoice tag');
    const tag = WORDS[fields[offset++]!]!;
    const count = fields[offset++]! * 32 + fields[offset++]!;
    if (count > fields.length - offset) throw Error('invalid zap invoice tag size');
    if (tag === 'h') {
      if (count !== 52 || descriptionHash) throw Error('invalid zap description hash');
      descriptionHash = bytesToHex(bech32.fromWords(fields.slice(offset, offset + count)));
    }
    offset += count;
  }
  if (!descriptionHash) throw Error('missing zap description hash');
  return {amount: Number(amount), descriptionHash};
}

function one(event: NostrEvent, name: string): string | undefined {
  const rows = event.tags.filter(tag => tag[0] === name);
  if (rows.length > 1 || rows.length === 1 && !rows[0]?.[1]) throw Error('invalid zap tags');
  return rows[0]?.[1];
}

function validTarget(request: NostrEvent, receipt: NostrEvent): boolean {
  const event = one(request, 'e'), address = one(request, 'a');
  if (event !== one(receipt, 'e') || address !== one(receipt, 'a')) return false;
  if (event && !/^[0-9a-f]{64}$/.test(event)) return false;
  if (address && !/^3[0-9]{4}:[0-9a-f]{64}:.*$/s.test(address)) return false;
  return true;
}

function projectZapReceipt(receipt: NostrEvent, user: string, provider: string, endpoint: string): ZapReceipt | null {
  try {
    if (receipt.kind !== 9735 || receipt.pubkey !== provider || one(receipt, 'p') !== user) return null;
    const description = one(receipt, 'description'), invoice = one(receipt, 'bolt11');
    if (!description || !invoice || utf8Bytes(description) > 4096 || receipt.content !== '') return null;
    const fields = invoiceFields(invoice);
    if (fields.descriptionHash !== bytesToHex(sha256(utf8ToBytes(description)))) return null;
    const filters = parseQueryFilters([{kinds: [9734], '#p': [user], limit: 1}]);
    const request = verifyQueryEvent(JSON.parse(description), filters);
    if (one(request, 'p') !== user || !validTarget(request, receipt)) return null;
    const anonymous = request.tags.filter(tag => tag[0] === 'anon');
    if (anonymous.length > 1 || anonymous.some(tag => tag.length > 2)) return null;
    const sender = one(receipt, 'P'), amount = one(request, 'amount'), lnurl = one(request, 'lnurl');
    if ((sender && sender !== request.pubkey) || (amount && amount !== String(fields.amount))) return null;
    if (lnurl) {
      const decoded = bech32.decode(lnurl as `${string}1${string}`, 2048);
      if (decoded.prefix !== 'lnurl' || new TextDecoder('utf-8', {fatal: true}).decode(bech32.fromWords(decoded.words)) !== endpoint) return null;
    }
    // The request key is ephemeral for an anonymous zap. Never label it as a person or include their comment.
    if (anonymous.length) return Object.freeze({eventId: receipt.id, sender: 'anonymous', amount: fields.amount});
    return Object.freeze({eventId: receipt.id, sender: request.pubkey, amount: fields.amount,
      ...(request.content ? {content: request.content} : {})});
  } catch { return null; }
}

export function createZapReceiptReader(queries: RelayQueryService, fetchWallet: PublishedHttpsFetch) {
  return async (user: string, signal: AbortSignal, active: () => void): Promise<readonly ZapReceipt[]> => {
    if (!queries.queryDetailed) throw new IdentityDataError('identity zap receipts unavailable');
    const profile = profileFilters(user);
    const lookup = await queries.queryDetailed(profile, signal, active, {timeoutMs: 5_000, completeRelays: true});
    active();
    if (lookup.incomplete) throw new IdentityDataError('identity zap wallet lookup incomplete');
    const address = profileFromEvents(verifiedIdentityEvents(lookup.events.map(row => row.event), profile))?.lud16;
    if (!address) throw new IdentityDataError('identity zap wallet unavailable');
    const endpoint = lightningAddressUrl(address);
    const response = await fetchWallet(endpoint, {method: 'GET', redirect: 'manual', cache: 'no-store', credentials: 'omit', signal});
    active();
    if (!response.ok) throw new IdentityDataError('identity zap wallet unavailable');
    const body = await response.arrayBuffer();
    active();
    if (body.byteLength > 16_384) throw new IdentityDataError('invalid identity zap wallet');
    const wallet: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(body));
    if (!wallet || typeof wallet !== 'object' || !('allowsNostr' in wallet) || wallet.allowsNostr !== true ||
      !('nostrPubkey' in wallet)) throw new IdentityDataError('identity zap wallet unavailable');
    const provider = publicKey(wallet.nostrPubkey);
    const filters = parseQueryFilters([{authors: [provider], kinds: [9735], '#p': [user], limit: 16}]);
    const receipts = await queries.queryDetailed(filters, signal, active, {timeoutMs: 6_000, completeRelays: true});
    active();
    if (receipts.incomplete) throw new IdentityDataError('identity zap receipts lookup incomplete');
    const verified = verifiedIdentityEvents(receipts.events.map(row => row.event), filters);
    return Object.freeze(verified.flatMap(receipt => {
      const result = projectZapReceipt(receipt, user, provider, endpoint);
      return result ? [result] : [];
    }));
  };
}
