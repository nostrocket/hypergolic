import type {NeighborCatalog} from '../neighbor/catalog.ts';
import type {NeighborLinkState} from '../neighbor/native.ts';
import type {EncounterStatus} from '../neighbor/encounter-session.ts';

export type Directory = Awaited<ReturnType<NeighborCatalog['management']>>;
export type Room = Directory['rooms'][number];
export type Phone = Directory['peers'][number];
export type Usage = Awaited<ReturnType<NeighborCatalog['storageUsage']>>;
export type NearbyLink = NeighborLinkState & {endedSession?: string};
export function observeNearbyLink(previous: NearbyLink | null, next: NeighborLinkState): NearbyLink {
  if (next.phase !== 'idle' || !previous) return next;
  if (previous.phase === 'idle' && next.detail !== previous.detail) return next;
  const endedSession = previous.phase === 'idle' ? previous.endedSession : previous.session;
  return endedSession ? {...next, endedSession} : next;
}

/** An initial idle read or the end of a previous search cannot fail the current invitation. */
export function endedInviteLink(link: NearbyLink | null, session: string | undefined, role: 'sender' | 'receiver'): Failure | null {
  if (!session || link?.phase !== 'idle' || link.endedSession !== session) return null;
  const reason = classifyLinkDetail(link.detail);
  if (reason && reason.fix !== 'retry') return reason;
  return role === 'sender' ? failure('Bluetooth pairing stopped. Make a new code.', 'newcode')
    : failure('Bluetooth pairing stopped. Ask the other phone for a new code.', 'scan');
}
export function receiverView(link: NearbyLink | null, session: string | undefined, phase: string | undefined) {
  const ended = encounterProblem('receiver', phase) ?? (phase === 'received' ? null : endedInviteLink(link, session, 'receiver'));
  return {
    link: link?.session === session ? link : null,
    ended,
    canJoin: !ended || ended.fix === 'settings' || ended.fix === 'bluetooth',
  };
}

export type LinkMode = 'bluetooth' | 'fips';

export function receivedEncounterTicket(directory: Directory | null, status: EncounterStatus | null, issuer: string) {
  if (status?.role !== 'receiver' || status.phase !== 'received' || !status.ticketToken) return undefined;
  return directory?.invitations.find(row => row.peerKey === issuer && row.token === status.ticketToken);
}

/** Pages of the Nearby settings room. Sheets, dialogs and the invite flow overlay these. */
export type Page =
  | {name: 'hub'}
  | {name: 'neighborhood'; channelKey: string}
  | {name: 'phone'; peerKey: string}
  | {name: 'connect'}
  | {name: 'search'; mode: LinkMode}
  | {name: 'updates'};

export const hubPage: Page = {name: 'hub'};
export const searchTimeoutMs = 20_000;

export function backPage(page: Page): Page {
  return page.name === 'search' ? {name: 'connect'} : hubPage;
}

/** A page for a neighborhood or phone that was left or forgotten falls back to the hub. */
export function livePage(page: Page, directory: Directory | null): Page {
  if (!directory) return page;
  if (page.name === 'neighborhood' && !directory.rooms.some(room => room.channelKey === page.channelKey)) return hubPage;
  if (page.name === 'phone' && !directory.peers.some(peer => peer.peerKey === page.peerKey)) return hubPage;
  return page;
}

export function phoneName(phone: {name: string; peerKey: string}): string {
  // Phones do not exchange display names, so unnamed phones are told apart by a short key suffix.
  return phone.name === 'Nearby phone' ? `Nearby phone ${phone.peerKey.slice(0, 4).toUpperCase()}` : phone.name;
}

const transportNames = {bluetooth: 'Bluetooth', fips: 'FIPS over Bluetooth', wifi: 'Wi-Fi'} as const;
export function transportName(transport: NeighborLinkState['transport']): string {
  return transport ? transportNames[transport] : 'Bluetooth';
}

export function connectionLine(link: NeighborLinkState | null, phones: readonly Phone[]): string {
  if (!link || link.phase === 'idle') return 'Not connected';
  if (link.phase !== 'connected') return 'Connecting…';
  const phone = phones.find(row => row.session === link.session);
  return `Connected to ${phone ? phoneName(phone) : 'a nearby phone'} · ${transportName(link.transport)}`;
}

/** Members include this phone. "Nearby" counts the other members currently reachable. */
export function memberCount(room: Room): number {
  return room.carriers.length + 1;
}
export function roomSubtitle(room: Room): string {
  const members = memberCount(room);
  const count = `${members} ${members === 1 ? 'member' : 'members'}`;
  return room.reachable > 0 ? `${count} · ${room.reachable} nearby` : count;
}

export function phoneStatus(phone: Phone): string {
  return phone.session ? 'Connected now' : 'Not nearby';
}

export function formatCountdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function leaveBody(usage: Usage[string] | undefined): string {
  const tail = 'Other members keep their copies. You’ll need a new invite to rejoin.';
  if (!usage) return `Deletes this neighborhood’s events and files from this phone. ${tail}`;
  const events = `${usage.events} ${usage.events === 1 ? 'event' : 'events'}`;
  return `Deletes ${events} and ${formatBytes(usage.fileBytes)} of files from this phone. ${tail}`;
}

export const forgetBody = 'Removes its name and pairing key from this phone. You stay in your neighborhoods.';
export const turnOffBody = 'Deletes Nearby events and files stored on this phone.';

/** What a sender can tell about the phone that took its invitation. */
export type Outcome = 'delivered' | 'joined' | 'declined';
export function inviteOutcome(room: Room | undefined, peerKey: string | undefined): Outcome {
  if (!room || !peerKey) return 'delivered';
  if (room.carriers.includes(peerKey)) return 'joined';
  // The ticket leaves the pending list only when the other phone's decision arrives.
  return room.invited.includes(peerKey) ? 'delivered' : 'declined';
}

export type Fix = 'settings' | 'bluetooth' | 'retry' | 'qr' | 'scan' | 'newcode';
export interface Failure {message: string; fix: Fix; label: string}
const fixes: Record<Fix, string> = {
  settings: 'Open settings', bluetooth: 'Turn on', retry: 'Try again', qr: 'Show QR instead', scan: 'Scan again', newcode: 'New code',
};
export function failure(message: string, fix: Fix): Failure {
  return {message, fix, label: fixes[fix]};
}

/** Maps native detail text to a cause and a fix. Anything unrecognized is a retryable connection failure. */
export function classifyLinkDetail(detail: string): Failure | null {
  if (!detail) return null;
  if (/bluetooth.*(unavailable|off|disabled)|turn on bluetooth/i.test(detail)) return failure('Bluetooth is off.', 'bluetooth');
  if (/permission|denied|not allowed|allow .* to use bluetooth/i.test(detail)) return failure('Nearby devices access is off.', 'settings');
  if (/expired|closed|ended|failed|lost|unavailable/i.test(detail)) return failure('The connection ended.', 'retry');
  return null;
}

/** The other phone's progress as a problem the person can act on; quiet phases return null. */
export function encounterProblem(role: 'sender' | 'receiver', phase: string | undefined): Failure | null {
  if (role === 'sender') {
    if (phase === 'expired') return failure('This code expired.', 'newcode');
    if (phase === 'rejected') return failure('That code couldn’t be used.', 'newcode');
    return null;
  }
  if (phase === 'expired') return failure('This invite has expired. Ask them for a new code.', 'scan');
  if (phase === 'rejected') return failure('This invite is no longer available. Ask them for a new code.', 'scan');
  if (phase === 'mismatch') return failure('This code is from a different phone.', 'scan');
  if (phase === 'unconfirmed') return failure('Couldn’t confirm the invite arrived. Check Invitations on the Nearby page, or scan again.', 'scan');
  return null;
}

/** A failure that already names its cause and the way to fix it. */
export class NearbyError extends Error {
  readonly failure: Failure;
  constructor(value: Failure) { super(value.message); this.failure = value; }
}
export function asFailure(reason: unknown, fallback: Failure): Failure {
  return reason instanceof NearbyError ? reason.failure : fallback;
}

export function otherPhone(directory: Directory | null, peerKey: string | undefined): string {
  const saved = directory?.peers.find(peer => peer.peerKey === peerKey);
  if (saved) return phoneName(saved);
  return peerKey ? phoneName({name: 'Nearby phone', peerKey}) : 'the other phone';
}

/** Everything the sender screen shows, derived from the link, the invitation status and the neighborhood. */
export interface SenderView {
  delivered: boolean; confirming: boolean; remaining: number; problem: Failure | null; them: string; outcome: Outcome | null; last: string;
}
export function senderView({invite, status, link, session, room, directory, now, flowProblem}: {
  invite: {expiresAt: number} | undefined; status: {phase: string; peerKey?: string | undefined} | null; link: NeighborLinkState | null;
  session: string | undefined; room: Room | undefined; directory: Directory | null; now: number; flowProblem: Failure | null;
}): SenderView {
  const delivered = status?.phase === 'consumed';
  const paired = session && link?.session === session ? link : null;
  const remaining = invite ? invite.expiresAt - now : 0;
  const lapsed = !!invite && remaining <= 0 && !delivered;
  const problem = flowProblem ?? encounterProblem('sender', status?.phase) ?? (delivered ? null : endedInviteLink(link, session, 'sender')) ?? (lapsed ? failure('This code expired.', 'newcode') : null);
  const them = otherPhone(directory, status?.peerKey ?? link?.peerKey);
  const outcome = delivered ? inviteOutcome(room, status?.peerKey) : null;
  const last = outcome === 'joined' ? `${them} joined` : outcome === 'declined' ? `${them} declined`
    : delivered ? 'Delivered. They can join or decline' : 'They join';
  return {delivered, remaining, problem, them, outcome, last, confirming: paired?.phase === 'confirm' && !!paired.code && !delivered};
}

export type Confirm = {kind: 'leave'; channelKey: string} | {kind: 'forget'; peerKey: string} | {kind: 'off'};
export function confirmCopy(confirm: Confirm, directory: Directory | null, usage: Usage | null) {
  if (confirm.kind === 'leave') {
    const name = directory?.rooms.find(row => row.channelKey === confirm.channelKey)?.name ?? 'neighborhood';
    return {title: `Leave ${name}?`, body: leaveBody(usage?.[confirm.channelKey]), confirm: 'Leave and delete'};
  }
  if (confirm.kind === 'forget') {
    const phone = directory?.peers.find(row => row.peerKey === confirm.peerKey);
    return {title: `Forget ${phone ? phoneName(phone) : 'this phone'}?`, body: forgetBody, confirm: 'Forget phone'};
  }
  return {title: 'Turn off Nearby?', body: turnOffBody, confirm: 'Turn off and delete'};
}

export function pageTitle(page: Page, directory: Directory | null): string {
  if (page.name === 'neighborhood') return directory?.rooms.find(row => row.channelKey === page.channelKey)?.name ?? 'Neighborhood';
  if (page.name === 'phone') {
    const phone = directory?.peers.find(row => row.peerKey === page.peerKey);
    return phone ? phoneName(phone) : 'Phone';
  }
  if (page.name === 'search') return page.mode === 'fips' ? 'FIPS over Bluetooth' : 'Direct Bluetooth';
  return {hub: 'Nearby', connect: 'How phones connect', updates: 'Napplet updates'}[page.name];
}
