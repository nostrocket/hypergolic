const actions = ['play', 'pause', 'stop', 'next', 'prev', 'seek', 'volume'] as const;
const reasons = ['user', 'ended', 'error', 'preempted', 'focus-lost', 'focus-gained', 'destroyed', 'backend-exited', 'policy'] as const;
const statuses = ['paused', 'buffering', 'playing', 'stopped'] as const;
const createFields = new Set(['type', 'id', 'owner', 'source', 'sessionId', 'metadata', 'context', 'capabilities', 'autoplay', 'live', 'queue', 'queueIndex', 'aspectRatio', 'loop']);

export type MediaAction = typeof actions[number];
export type MediaReason = typeof reasons[number];
export type MediaOwner = 'shell' | 'napplet';
export type MediaCommand = Readonly<{action: MediaAction; value?: number; reason?: MediaReason}>;
export type MediaState = Readonly<{status: typeof statuses[number]; position?: number; duration?: number; volume?: number; reason?: MediaReason}>;
export type MediaMetadata = Readonly<{
  title?: string; artist?: string; album?: string; duration?: number; mediaType?: 'audio' | 'video';
  artwork?: Readonly<{url?: string; hash?: string}>;
}>;
type StateMessage = Readonly<{type: 'media.state'; sessionId: string}> & MediaState;
type CommandMessage = Readonly<{type: 'media.command'; sessionId: string}> & MediaCommand;
type ActionsMessage = Readonly<{type: 'media.capabilities'; sessionId: string; actions: readonly MediaAction[]}>;
export type MediaEvent = Readonly<{type: 'media.session.create.result'; id: string; sessionId: string; owner: MediaOwner}>
  | Readonly<{type: 'media.session.create.result'; id: string; error: string}>
  | StateMessage | ActionsMessage | CommandMessage
  | Readonly<{type: 'media.controls'; sessionId: string; controls: readonly MediaAction[]}>
  | Readonly<{type: 'media.session.ended'; sessionId: string; reason?: MediaReason}>;
export type MediaRequest = Readonly<{type: 'media.session.create'; id: string; owner: 'shell'; url: string; live?: true; format?: 'mp3' | 'm4a' | 'aac'; metadata?: MediaMetadata}>
  | Readonly<{type: 'media.session.create'; id: string; owner: 'napplet'; metadata?: MediaMetadata; capabilities?: readonly MediaAction[]}>
  | Readonly<{type: 'media.session.destroy'; sessionId: string}>
  | Readonly<{type: 'media.session.update'; sessionId: string; metadata: MediaMetadata}>
  | StateMessage | ActionsMessage | CommandMessage;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function text(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && value.length <= maxBytes && !/[\u0000-\u001f\u007f]/.test(value) &&
    new TextEncoder().encode(value).length <= maxBytes;
}
function number(value: unknown, max = Infinity): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
}
export function mediaRequestId(value: unknown): string | null {
  return typeof value === 'string' && /^[!-~]{1,128}$/.test(value) ? value : null;
}
function sessionId(value: unknown): value is string {
  return typeof value === 'string' && /^media-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}
function owner(value: unknown): value is MediaOwner {
  return value === 'shell' || value === 'napplet';
}
function mediaReason(value: unknown): MediaReason | undefined {
  return reasons.find(reason => reason === value);
}
function list(value: unknown): readonly MediaAction[] | null {
  if (!Array.isArray(value) || value.length > actions.length || new Set(value).size !== value.length ||
      !value.every(action => actions.includes(action))) return null;
  return value as MediaAction[];
}
function metadata(value: unknown): MediaMetadata | null {
  const row = record(value);
  if (!row) return null;
  const {title, artist, album, duration, mediaType} = row;
  const artwork = record(row.artwork);
  if (title !== undefined && !text(title, 256) || artist !== undefined && !text(artist, 256) ||
      album !== undefined && !text(album, 256) || duration !== undefined && !number(duration) ||
      mediaType !== undefined && mediaType !== 'audio' && mediaType !== 'video' ||
      row.artwork !== undefined && !artwork) return null;
  const url = artwork?.url;
  const hash = artwork?.hash;
  if (url !== undefined && !text(url, 8192) || hash !== undefined && !text(hash, 128)) return null;
  return {
    ...(title !== undefined && {title}), ...(artist !== undefined && {artist}), ...(album !== undefined && {album}),
    ...(duration !== undefined && {duration}), ...(mediaType !== undefined && {mediaType}),
    ...(artwork && {artwork: {...(url !== undefined && {url}), ...(hash !== undefined && {hash})}}),
  };
}
function create(message: Record<string, unknown>): MediaRequest | null {
  const id = mediaRequestId(message.id);
  const details = metadata(message.metadata);
  const capabilities = list(message.capabilities);
  if (!id || !owner(message.owner) || !Object.keys(message).every(key => createFields.has(key)) ||
      message.sessionId !== undefined && !text(message.sessionId, 256) ||
      message.live !== undefined && typeof message.live !== 'boolean' ||
      message.autoplay !== undefined && typeof message.autoplay !== 'boolean' ||
      message.metadata !== undefined && !details || message.capabilities !== undefined && !capabilities ||
      message.queue !== undefined && (!Array.isArray(message.queue) || message.queue.length > 96)) return null;
  const base = {type: 'media.session.create' as const, id, ...(details && {metadata: details})};
  if (message.owner === 'napplet') {
    // A guest's source and context carry no authority and never reach a fetcher.
    return {...base, owner: 'napplet', ...(capabilities && {capabilities})};
  }
  const source = record(message.source);
  const live = message.live === true;
  const format = !live && source && audioFormat(source.mimeType, source.url);
  if (!source || !text(source.url, 8192) || !source.url ||
      Object.keys(source).some(key => key !== 'url' && key !== 'mimeType') ||
      source.mimeType !== undefined && !format && source.mimeType !== (live ? 'audio/mpeg' : 'video/mp4') ||
      details?.mediaType !== undefined && details.mediaType !== (live || format ? 'audio' : 'video')) return null;
  return {...base, owner: 'shell', url: source.url, ...(live && {live: true as const}), ...(format && {format})};
}
function audioFormat(mimeType: unknown, url: unknown): 'mp3' | 'm4a' | 'aac' | undefined {
  if (mimeType === 'audio/mpeg' || mimeType === 'audio/mp3') return 'mp3';
  if (mimeType === 'audio/mp4' || mimeType === 'audio/m4a' || mimeType === 'audio/x-m4a') return 'm4a';
  if (mimeType === 'audio/aac') return 'aac';
  if (mimeType !== undefined || typeof url !== 'string') return;
  const extension = /\.(mp3|m4a|aac)(?:\?|$)/i.exec(url)?.[1]?.toLowerCase();
  if (extension === 'mp3' || extension === 'm4a' || extension === 'aac') return extension;
}
function state(row: Record<string, unknown>, sessionId: string): StateMessage | null {
  const status = statuses.find(value => value === row.status);
  const {position, duration, volume} = row;
  if (!status || position !== undefined && !number(position) || duration !== undefined && !number(duration) ||
      volume !== undefined && !number(volume, 1)) return null;
  const reason = mediaReason(row.reason);
  return {type: 'media.state', sessionId, status,
    ...(position !== undefined && {position}), ...(duration !== undefined && {duration}),
    ...(volume !== undefined && {volume}), ...(reason && {reason})};
}
function command(row: Record<string, unknown>, sessionId: string): CommandMessage | null {
  const action = actions.find(value => value === row.action);
  const value = row.value;
  if (!action || (action === 'seek' || action === 'volume' ? !number(value, action === 'volume' ? 1 : Infinity) : value !== undefined)) return null;
  const reason = mediaReason(row.reason);
  return {type: 'media.command', sessionId, action, ...(typeof value === 'number' && {value}), ...(reason && {reason})};
}
export function projectMediaRequest(value: unknown): MediaRequest | null {
  const row = record(value);
  if (!row) return null;
  if (row.type === 'media.session.create') return create(row);
  const id = row.sessionId;
  if (!sessionId(id)) return null;
  switch (row.type) {
    case 'media.session.destroy': return {type: row.type, sessionId: id};
    case 'media.session.update': {
      const details = metadata(row.metadata);
      return details && {type: row.type, sessionId: id, metadata: details};
    }
    case 'media.command': return command(row, id);
    case 'media.state': return state(row, id);
    case 'media.capabilities': {
      const actions = list(row.actions);
      return actions && {type: row.type, sessionId: id, actions};
    }
    default: return null;
  }
}
export function mediaEvent(value: unknown): MediaEvent | null {
  const row = record(value);
  if (!row) return null;
  if (row.type === 'media.session.create.result') {
    const id = mediaRequestId(row.id);
    if (!id) return null;
    if (text(row.error, 256)) return {type: row.type, id, error: row.error};
    if (sessionId(row.sessionId) && owner(row.owner)) return {type: row.type, id, sessionId: row.sessionId, owner: row.owner};
    return null;
  }
  const id = row.sessionId;
  if (!sessionId(id)) return null;
  switch (row.type) {
    case 'media.session.ended': {
      const reason = mediaReason(row.reason);
      return {type: row.type, sessionId: id, ...(reason && {reason})};
    }
    case 'media.controls': {
      const controls = list(row.controls);
      return controls && {type: row.type, sessionId: id, controls};
    }
    case 'media.capabilities': {
      const actions = list(row.actions);
      return actions && {type: row.type, sessionId: id, actions};
    }
    case 'media.state': return state(row, id);
    case 'media.command': return command(row, id);
    default: return null;
  }
}
