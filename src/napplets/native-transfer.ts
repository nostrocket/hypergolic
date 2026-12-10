import { assertVerifiedArtifact, nativeBodyOf, MAX_HTML_BYTES, type VerifiedNappletArtifact } from './verified-artifact.ts';
import {verifiedPublicationIdentity} from './verified-publication-identity.ts';

/** App-only Expo module surface. The WebView and napplet never receive this port. */
import type { NativePublishedBodyPort } from './native-published-body.ts';
export interface NativePublishedTransferPort {
  readonly bodies?: NativePublishedBodyPort;
  registerPublishedSession(sessionId: string): boolean;
  beginPublishedArtifact(sessionId: string, publisher: string, identifier: string, eventId: string,
    aggregateHash: string, htmlHash: string, byteLength: number): string | null;
  beginPublishedRoot?(sessionId: string, publisher: string, eventId: string, title: string,
    aggregateHash: string, htmlHash: string, byteLength: number): string | null;
  beginPublishedSnapshot?(sessionId: string, publisher: string, eventId: string, title: string,
    aggregateHash: string, htmlHash: string, byteLength: number): string | null;
  appendPublishedArtifact(uploadId: string, sequence: number, base64Chunk: string): boolean;
  finishPublishedArtifact(uploadId: string): string | null;
  cancelPublishedArtifact(uploadId: string): void;
  revokePublishedSession(sessionId: string): void;
  revokeAllPublishedArtifacts(): void;
}

export class PublishedTransferError extends Error {
  readonly code = 'PUBLISHED_TRANSFER_FAILED';
  constructor() { super('The published napplet could not be prepared'); this.name = 'PublishedTransferError'; }
}

const registrations = new WeakMap<NativePublishedTransferPort, Map<string, symbol>>();

/** Native lifecycle cleanup can release a session ID before its previous JS owner unwinds. */
export function registerTransferSession(port: NativePublishedTransferPort, id: string) {
  if (!port.registerPublishedSession(id)) throw new PublishedTransferError();
  const active = registrations.get(port) ?? new Map<string, symbol>();
  registrations.set(port, active);
  const token = Symbol();
  active.set(id, token);
  return {
    assertActive() { if (active.get(id) !== token) throw new PublishedTransferError(); },
    revoke() {
      if (active.get(id) !== token) return;
      active.delete(id);
      port.revokePublishedSession(id);
    },
  };
}

/** Divisible by three, so every full chunk has canonical unpadded Base64. */
export const TRANSFER_CHUNK_BYTES = 48 * 1024;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const SESSION = /^[A-Za-z0-9_-]{1,80}$/;

function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    parts.push(ALPHABET[first >> 2]!, ALPHABET[((first & 3) << 4) | ((second ?? 0) >> 4)]!,
      second === undefined ? '=' : ALPHABET[((second & 15) << 2) | ((third ?? 0) >> 6)]!,
      third === undefined ? '=' : ALPHABET[third & 63]!);
  }
  return parts.join('');
}

function active(signal: AbortSignal, assertActive: () => void): void {
  if (signal.aborted) throw new PublishedTransferError();
  try { assertActive(); } catch { throw new PublishedTransferError(); }
  if (signal.aborted) throw new PublishedTransferError();
}

/**
 * Stage only a verifier-branded artifact into an already registered native session.
 * Callers must establish first-open consent before invoking this function. The
 * returned handle is for one exact native host claim, never for a WebView prop
 * containing bytes, a URL, or a filesystem path.
 */
export async function stageVerifiedArtifact(artifactInput: unknown, sessionId: string,
  port: NativePublishedTransferPort, signal: AbortSignal, assertActive: () => void,
  revokeSession = () => port.revokePublishedSession(sessionId), user?: string): Promise<string> {
  assertVerifiedArtifact(artifactInput);
  const artifact: VerifiedNappletArtifact = artifactInput;
  if (!SESSION.test(sessionId)) throw new PublishedTransferError();
  const publication = verifiedPublicationIdentity(artifact.manifest);
  const native = nativeBodyOf(artifact);
  if (native) {
    active(signal, assertActive);
    if (!user) throw new PublishedTransferError();
    const claims = {user, sessionId, publisher: artifact.manifest.pubkey, identifier: publication.appId, eventId: artifact.manifest.eventId,
      aggregateHash: artifact.aggregateHash, htmlHash: artifact.htmlHash,
      ...(publication.kind === 15129 ? {root:publication.root} : publication.kind === 5129 ? {title:publication.title} : {})};
    const handle = await port.bodies?.stagePublishedBody(native.token, JSON.stringify(claims));
    if (!handle) throw new PublishedTransferError();
    try { active(signal, assertActive); } catch (error) { revokeSession(); throw error; }
    return handle;
  }
  const bytes = artifact.htmlBytes;
  if (bytes.length < 1 || bytes.length > MAX_HTML_BYTES) throw new PublishedTransferError();
  let uploadId: string | null = null;
  let handle: string | null = null;
  try {
    active(signal, assertActive);
    if (publication.kind === 35129) {
      uploadId = port.beginPublishedArtifact(sessionId,artifact.manifest.pubkey,publication.appId,
        artifact.manifest.eventId,artifact.aggregateHash,artifact.htmlHash,bytes.length);
    } else {
      const begin = publication.kind === 15129 ? port.beginPublishedRoot : port.beginPublishedSnapshot;
      uploadId = begin?.call(port,sessionId,artifact.manifest.pubkey,artifact.manifest.eventId,publication.title,
        artifact.aggregateHash,artifact.htmlHash,bytes.length) ?? null;
    }
    if (!uploadId) throw new PublishedTransferError();
    for (let offset = 0, sequence = 0; offset < bytes.length; offset += TRANSFER_CHUNK_BYTES, sequence++) {
      active(signal, assertActive);
      if (!port.appendPublishedArtifact(uploadId, sequence,
        encodeBase64(bytes.subarray(offset, offset + TRANSFER_CHUNK_BYTES)))) throw new PublishedTransferError();
      active(signal, assertActive);
      // Give close, background and identity changes a chance to revoke long transfers.
      if (sequence % 4 === 3) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    active(signal, assertActive);
    handle = port.finishPublishedArtifact(uploadId);
    uploadId = null; // Finish consumes an upload even when native verification rejects it.
    if (!handle) throw new PublishedTransferError();
    active(signal, assertActive);
    return handle;
  } catch {
    // A late revocation after finalize must also destroy the staged native bytes.
    if (handle) try { revokeSession(); } catch { /* Native also expires the handle. */ }
    throw new PublishedTransferError();
  } finally {
    if (uploadId) try { port.cancelPublishedArtifact(uploadId); } catch { /* Native expiry is the backstop. */ }
    bytes.fill(0);
  }
}
