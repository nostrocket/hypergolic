import {parseOffer, type NeighborOffer} from './catalog-types.ts';

/** Wire operations defined by NAP-NEIGHBOR. Transport maintenance messages stay host-only. */
export const neighborOperations = new Set([
  'neighbor.info', 'neighbor.list', 'neighbor.peers', 'neighbor.create', 'neighbor.invite',
  'neighbor.leave', 'neighbor.setOffer', 'neighbor.mute',
]);

export type NeighborRequest =
  | {type: 'neighbor.info' | 'neighbor.list'; id: string}
  | {type: 'neighbor.peers' | 'neighbor.leave'; id: string; neighborhood: string}
  | {type: 'neighbor.create'; id: string; request: {name: string; autoAccept?: boolean}}
  | {type: 'neighbor.invite'; id: string; neighborhood: string; candidates?: string[]}
  | {type: 'neighbor.setOffer'; id: string; neighborhood: string; offer: NeighborOffer}
  | {type: 'neighbor.mute'; id: string; neighborhood: string; author: string; muted: boolean};

const invalid = (): never => { throw new Error('invalid'); };
function text(value: unknown, limit = 128): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) return invalid();
  return value;
}
function shape(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const allowed = new Set(keys);
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.has(key))) return invalid();
  return value as Record<string, unknown>;
}
function flag(value: unknown): boolean { return typeof value === 'boolean' ? value : invalid(); }
function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 64) return invalid();
  return [...new Set(value.map(v => text(v)))];
}
export function parseNeighborRequest(row: Record<string, unknown>): NeighborRequest {
  const id = text(row.id), type = row.type;
  switch (type) {
    case 'neighbor.info':
    case 'neighbor.list':
      shape(row, ['type', 'id']);
      return {type, id};
    case 'neighbor.create': {
      shape(row, ['type', 'id', 'request']);
      const request = shape(row.request, ['name', 'autoAccept']);
      return {type, id, request: {name: text(request.name),
        ...(request.autoAccept === undefined ? {} : {autoAccept: flag(request.autoAccept)})}};
    }
    case 'neighbor.peers':
    case 'neighbor.leave':
      shape(row, ['type', 'id', 'neighborhood']);
      return {type, id, neighborhood: text(row.neighborhood)};
    case 'neighbor.invite':
      shape(row, ['type', 'id', 'neighborhood', 'candidates']);
      return {type, id, neighborhood: text(row.neighborhood),
        ...(row.candidates === undefined ? {} : {candidates: strings(row.candidates)})};
    case 'neighbor.setOffer':
      shape(row, ['type', 'id', 'neighborhood', 'offer']);
      return {type, id, neighborhood: text(row.neighborhood), offer: parseOffer(row.offer, [])};
    case 'neighbor.mute': {
      shape(row, ['type', 'id', 'neighborhood', 'author', 'muted']);
      const author = text(row.author, 64);
      if (!/^[a-fA-F0-9]{64}$/.test(author)) return invalid();
      return {type, id, neighborhood: text(row.neighborhood), author: author.toLowerCase(), muted: flag(row.muted)};
    }
    default: throw new Error('unsupported');
  }
}
