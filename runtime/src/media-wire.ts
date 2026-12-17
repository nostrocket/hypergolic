declare const __MEDIA_PREVIEW__: boolean;
const listeningActions = ['observe', 'rate-1', 'rate-1.25', 'rate-1.5', 'rate-2',
  'cancel-next', 'sleep-off', 'sleep-15', 'sleep-30', 'sleep-60', 'sleep-end'] as const;
type PreviewCommand = Readonly<{type: 'media.experimental.listening'; sessionId: string; action: typeof listeningActions[number]}>;
type NextSource = Readonly<{url:string; title:string; artist:string; position:number; rate:number}>;
type ListeningPlan = Readonly<{revision:string; mode:'play'|'save'|'wifi'|'remove'; items:NextSource[]; independent?:true}>;
export type SaveStatus = Readonly<{
  revision:string; state:'working'|'interrupted'|'completed'|'cancelled'; completed:number; index:number; savedMask?:number;
}>;
type SaveReceipt = Readonly<{type:'media.experimental.saveStatus.result'; id:string}> & SaveStatus;
type ListeningSnapshot = Readonly<{type: 'media.experimental.snapshot'; sessionId: string;
  revision?:string; index?:number; waiting?:boolean; ready: boolean; rate: number; sleep: string; saved: boolean; download: number; fast: boolean}>;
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
type Recovery = Readonly<{type:'media.experimental.feedDirectory'; id:string; directory:string}>
  | Readonly<{type:'media.experimental.unavailable'; id:string}>
  | Readonly<{type:'media.experimental.recovered'; id:string; revision:string; index:number; position:number}>;
export type MediaEvent = SaveReceipt | Recovery | Readonly<{type: 'media.session.create.result'; id: string; sessionId: string; owner: MediaOwner}>
  | Readonly<{type: 'media.session.create.result'; id: string; error: string}>
  | StateMessage | ActionsMessage | CommandMessage | ListeningSnapshot
  | Readonly<{type: 'media.controls'; sessionId: string; controls: readonly MediaAction[]}>
  | Readonly<{type: 'media.session.ended'; sessionId: string; reason?: MediaReason}>;
export type MediaRequest = Readonly<{type:'media.experimental.feedBase'; id:string; url:string}>
  | Readonly<{type:'media.experimental.recover'|'media.experimental.saveStatus'|'media.experimental.cancelSave'; id:string; revision:string}> | Readonly<{type: 'media.session.create'; id: string; owner: 'shell'; url: string; plan?: ListeningPlan; live?: true; format?: 'mp3' | 'm4a' | 'aac' | 'detect'; metadata?: MediaMetadata}>
  | Readonly<{type: 'media.session.create'; id: string; owner: 'napplet'; metadata?: MediaMetadata; capabilities?: readonly MediaAction[]}>
  | Readonly<{type: 'media.session.destroy'; sessionId: string}>
  | Readonly<{type: 'media.session.update'; sessionId: string; metadata: MediaMetadata}>
  | StateMessage | ActionsMessage | CommandMessage | PreviewCommand;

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
// This separate, opt-in extension field is never inferred from NAP queue metadata.
function reviewedPlan(input: unknown, first: string): ListeningPlan | null {
  const plan = record(input);
  if (!plan || !Array.isArray(plan.items) || plan.items.length < 1 || plan.items.length > 4 ||
      !text(plan.revision, 32) || !/^[a-f0-9]{32}$/.test(plan.revision)) return null;
  const mode = plan.mode;
  if (mode !== 'play' && mode !== 'save' && mode !== 'wifi' && mode !== 'remove') return null;
  if (mode === 'remove' && plan.items.length !== 1) return null;
  const independent = plan.independent;
  if (independent !== undefined && (independent !== true || (mode !== 'save' && mode !== 'wifi'))) return null;
  const items: NextSource[] = [];
  for (const raw of plan.items) {
    const item = record(raw);
    if (!item || !text(item.url, 4096) || !/^https:\/\//i.test(item.url) ||
        !text(item.title, 256) || !text(item.artist, 256) ||
        !number(item.position, 43200) || !number(item.rate, 2) || ![1,1.25,1.5,2].includes(item.rate) ||
        items.some(previous => previous.url === item.url)) return null;
    items.push({url:item.url, title:item.title, artist:item.artist, position:item.position, rate:item.rate});
  }
  return items[0]?.url === first ? {revision:plan.revision, mode, items, ...(independent && {independent})} : null;
}

function create(message: Record<string, unknown>): MediaRequest | null {
  const id = mediaRequestId(message.id);
  const details = metadata(message.metadata);
  const capabilities = list(message.capabilities);
  if (!id || !owner(message.owner) || !Object.keys(message).every(key => createFields.has(key) || (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && key === "experimentalPlan")) ||
      message.sessionId !== undefined && !text(message.sessionId, 256) ||
      message.live !== undefined && typeof message.live !== 'boolean' ||
      message.autoplay !== undefined && typeof message.autoplay !== 'boolean' ||
      message.metadata !== undefined && !details || message.capabilities !== undefined && !capabilities ||
      message.queue !== undefined && (!Array.isArray(message.queue) || message.queue.length > 96)) return null;
  const base = {type: 'media.session.create' as const, id, ...(details && {metadata: details})};
  if (message.owner === 'napplet') {
    if (message.experimentalPlan !== undefined) return null;
    // A guest's source and context carry no authority and never reach a fetcher.
    return {...base, owner: 'napplet', ...(capabilities && {capabilities})};
  }
  const source = record(message.source);
  const live = message.live === true;
  // The pinned source contract permits a URL without a MIME hint. For opaque
  // audio URLs the approved native reader still has to verify the bytes.
  const format = !live && source && (audioFormat(source.mimeType, source.url) ??
    (details?.mediaType === 'audio' && source.mimeType === undefined ? 'detect' : undefined));
  if (!source || !text(source.url, 8192) || !source.url ||
      Object.keys(source).some(key => key !== 'url' && key !== 'mimeType') ||
      source.mimeType !== undefined && !format && source.mimeType !== (live ? 'audio/mpeg' : 'video/mp4') ||
      details?.mediaType !== undefined && details.mediaType !== (live || format ? 'audio' : 'video')) return null;
  const plan = typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && format && reviewedPlan(message.experimentalPlan, source.url);
  if (message.experimentalPlan !== undefined && !plan) return null;
  return {...base, owner: 'shell', url: source.url, ...(plan && {plan}), ...(live && {live: true as const}), ...(format && {format})};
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
// Native filters both endpoints. Refuse to forward credential-shaped path
// segments or to deliver a malformed receipt even on the legacy wire.
function publicFeedLocation(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 &&
    /^https:\/\/[a-zA-Z0-9.-]+(?::443)?\/[a-zA-Z0-9._/-]*$/.test(value) &&
    !/(?:token|secret|private|member|patreon|premium|signed|auth|passkey|access.key|[a-f0-9]{24}|[a-z0-9_-]{35}|\/\.{1,2}(?:\/|$))/i.test(value);
}

export function projectMediaRequest(value: unknown): MediaRequest | null {
  const row = record(value);
  if (!row) return null;
  if (row.type === 'media.session.create') return create(row);
  if (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && row.type === 'media.experimental.feedBase') {
    const id = mediaRequestId(row.id);
    return id && Object.keys(row).length === 3 && publicFeedLocation(row.url)
      ? {type:row.type, id, url:row.url} : null;
  }
  if (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ &&
      (row.type === 'media.experimental.recover' || row.type === 'media.experimental.saveStatus' || row.type === 'media.experimental.cancelSave')) {
    const id = mediaRequestId(row.id);
    return id && Object.keys(row).length === 3 && typeof row.revision === 'string' && /^[a-f0-9]{32}$/.test(row.revision)
      ? {type:row.type, id, revision: row.revision} : null;
  }
  const id = row.sessionId;
  if (!sessionId(id)) return null;
  switch (row.type) {
    case 'media.experimental.listening': {
      if (!(typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__) || Object.keys(row).length !== 3) return null;
      const action = listeningActions.find(entry => row.action === entry);
      return action ? {type: row.type, sessionId: id, action} : null;
    }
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
  if (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && row.type === 'media.experimental.unavailable') {
    const id = mediaRequestId(row.id);
    return id && Object.keys(row).length === 2 ? {type:row.type, id} : null;
  }
  if (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && row.type === 'media.experimental.feedDirectory') {
    const id = mediaRequestId(row.id);
    const value = row.directory;
    return id && Object.keys(row).length === 3 && (value === '' || (publicFeedLocation(value) && value.endsWith('/')))
      ? {type:row.type, id, directory:value} : null;
  }
  if (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && row.type === 'media.experimental.recovered') {
    const id = mediaRequestId(row.id);
    const {revision, index, position} = row;
    return id && Object.keys(row).length === 5 && typeof revision === 'string' && /^[a-f0-9]{32}$/.test(revision) &&
      number(index, 3) && Number.isInteger(index) && number(position, 43200)
      ? {type: row.type, id, revision, index, position} : null;
  }
  if (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && row.type === 'media.experimental.saveStatus.result') {
    const id = mediaRequestId(row.id);
    const {revision, state, completed, index, savedMask} = row;
    if (!id || Object.keys(row).length !== (Object.hasOwn(row, 'savedMask') ? 7 : 6) ||
        typeof revision !== 'string' || !/^[a-f0-9]{32}$/.test(revision) ||
        (state !== 'working' && state !== 'interrupted' && state !== 'completed' && state !== 'cancelled') ||
        !number(completed, 4) || !Number.isInteger(completed) || !number(index, 3) || !Number.isInteger(index)) return null;
    const perItem = state !== 'working' && number(savedMask, 15) && Number.isInteger(savedMask) ? {savedMask} : {};
    return {type:row.type, id, revision, state, completed, index, ...perItem};
  }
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
    case 'media.experimental.snapshot': {
      if (!(typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__)) return null;
      const {ready, rate, sleep, saved, download, fast} = row;
      if (typeof ready !== 'boolean' || typeof saved !== 'boolean' || typeof fast !== 'boolean' ||
        typeof rate !== 'number' || ![1, 1.25, 1.5, 2].includes(rate) ||
        typeof sleep !== 'string' || !['off', '15', '30', '60', 'end'].includes(sleep) ||
        typeof download !== 'number' || !Number.isInteger(download) || download < -1 || download > 100) return null;
      const {revision, index, waiting} = row;
      const snapshot = {type: 'media.experimental.snapshot' as const, sessionId: id, ready, rate, sleep, saved, download, fast};
      if (revision === undefined) return snapshot;
      if (!text(revision,32) || !/^[a-f0-9]{32}$/.test(revision) || !number(index,3) ||
          !Number.isInteger(index) || typeof waiting !== 'boolean') return null;
      return {...snapshot, revision, index, waiting};
    }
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
