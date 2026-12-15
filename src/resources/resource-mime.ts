import {classifyMapPbf} from './resource-map-pbf.ts';
import { ResourceError, RESOURCE_LIMITS } from './resource-contract.ts';

const jpegFrames = new Set([192,193,194,195,197,198,199,201,202,203,205,206,207]);
const bad = (): never => { throw new ResourceError('decode-failed'); };
const ascii = (bytes: Uint8Array, start: number, value: string): boolean =>
  bytes.length >= start + value.length && [...value].every((char, i) => bytes[start + i] === char.charCodeAt(0));
function dimensions(width: number, height: number): void {
  if (!width || !height || width > 4096 || height > 4096) bad();
}
/** T.81 marker headers only: reject unknown dimensions before platform decode. */
function jpegDimensions(bytes: Uint8Array, view: DataView): void {
  let cursor = 2;
  while (cursor < bytes.length) {
    if (bytes[cursor++] !== 255) return bad();
    while (bytes[cursor] === 255) cursor++;
    const marker = bytes[cursor++];
    if (marker === undefined || marker === 0 || marker === 216 || marker === 217 || marker === 218) return bad();
    if (marker === 1 || marker >= 208 && marker <= 215) continue;
    if (cursor + 2 > bytes.length) return bad();
    const length = view.getUint16(cursor);
    if (length < 2 || length > bytes.length - cursor) return bad();
    if (jpegFrames.has(marker)) {
      if (length < 8 || length !== 8 + 3 * bytes[cursor + 7]!) return bad();
      dimensions(view.getUint16(cursor + 5), view.getUint16(cursor + 3));return;
    }
    cursor += length;
  }
  return bad();
}
/** RFC 9649 canvas dimensions; this is not a codec validator. */
function webpDimensions(bytes: Uint8Array, view: DataView): void {
  if (bytes.length < 20) return bad();
  const length = view.getUint32(16, true);
  if (length > bytes.length - 20 || (length & 1) && length === bytes.length - 20) return bad();
  if (ascii(bytes,12,'VP8X')) {
    if (length !== 10 || bytes[21] !== 0 || bytes[22] !== 0 || bytes[23] !== 0) return bad();
    const uint24 = (offset: number) => bytes[offset]! + bytes[offset+1]! * 256 + bytes[offset+2]! * 65536;
    dimensions(uint24(24)+1,uint24(27)+1);return;
  }
  if (ascii(bytes,12,'VP8L')) {
    if (length < 5 || bytes[20] !== 47) return bad();
    const bits = view.getUint32(21,true);
    if (bits >>> 29 !== 0) return bad();
    dimensions((bits & 16383)+1,((bits >>> 14) & 16383)+1);return;
  }
  if (ascii(bytes,12,'VP8 ')) {
    if (length < 10 || (bytes[20]! & 1) !== 0 || !ascii(bytes,23,'\x9d\x01\x2a')) return bad();
    dimensions(view.getUint16(26,true) & 16383,view.getUint16(28,true) & 16383);return;
  }
  return bad();
}
const glbJsonType = 0x4e4f534a;
const glbBinaryType = 0x004e4942;
const glbJsonBytes = 2 * 1024 * 1024;
const glbChunks = 16;
function requireGlbAsset(bytes: Uint8Array): void {
  let version: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    version = JSON.parse(text)?.asset?.version;
  } catch { return bad(); }
  if (typeof version !== 'string' || !/^2\.[0-9]+$/.test(version)) return bad();
}
/** Validate GLB v2 framing and its asset header. The guest still owns model decoding. */
function classifyGlb(bytes: Uint8Array, view: DataView): string {
  if (bytes.length < 24 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.length ||
    view.getUint32(16, true) !== glbJsonType) return bad();
  const jsonLength = view.getUint32(12, true);
  if (jsonLength < 4 || jsonLength % 4 || jsonLength > Math.min(glbJsonBytes, bytes.length - 20)) return bad();
  const jsonEnd = 20 + jsonLength;
  requireGlbAsset(bytes.subarray(20, jsonEnd));
  let cursor = jsonEnd;
  for (let index = 1; cursor < bytes.length; index++) {
    if (index >= glbChunks || bytes.length - cursor < 8) return bad();
    const length = view.getUint32(cursor, true);
    const type = view.getUint32(cursor + 4, true);
    if (length % 4 || length > bytes.length - cursor - 8 || type === glbJsonType ||
      (index !== 1 && type === glbBinaryType)) return bad();
    cursor += 8 + length;
  }
  return 'model/gltf-binary';
}
/** Check bounded RFC 1952 header fields and leave compressed bytes opaque. */
function classifyGzip(bytes: Uint8Array, view: DataView): string {
  const flags = bytes[3]!;
  if (bytes.length < 20 || bytes[2] !== 8 || (flags & 0xe0)) return bad();
  const headerEnd = Math.min(64 * 1024, bytes.length - 10);
  let cursor = 10;
  if (flags & 4) {
    if (cursor + 2 > headerEnd) return bad();
    cursor += 2 + view.getUint16(cursor, true);
  }
  const header = bytes.subarray(0, headerEnd);
  for (const flag of [8, 16]) {
    if (!(flags & flag)) continue;
    const end = header.indexOf(0, cursor);
    if (end < 0) return bad();
    cursor = end + 1;
  }
  if (flags & 2) cursor += 2;
  if (cursor > headerEnd || (bytes[cursor]! & 6) === 6) return bad();
  return 'application/gzip';
}
/** Byte classification, never an upstream Content-Type. Native/browser decoding remains separately tested. */
export function classifyResourceBytes(bytes: Uint8Array, publicFeed = false): string {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > RESOURCE_LIMITS.fileBytes) throw new ResourceError('too-large');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && ascii(bytes, 1, 'PNG\r\n\x1a\n') && bytes[0] === 137 && ascii(bytes, 12, 'IHDR')) {
    dimensions(view.getUint32(16), view.getUint32(20)); return 'image/png';
  }
  if (bytes.length >= 10 && (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a'))) {
    dimensions(view.getUint16(6, true), view.getUint16(8, true)); return 'image/gif';
  }
  if (bytes.length >= 2 && bytes[0] === 255 && bytes[1] === 216) { jpegDimensions(bytes,view);return 'image/jpeg'; }
  if (bytes.length >= 16 && ascii(bytes, 0, 'RIFF') && view.getUint32(4, true) + 8 === bytes.length) {
    if (ascii(bytes, 8, 'WEBP')) { webpDimensions(bytes,view);return 'image/webp'; }
    if (ascii(bytes, 8, 'WAVE')) return 'audio/wav';
  }
  if (bytes.length >= 10 && ascii(bytes, 0, 'ID3') || bytes.length >= 4 && bytes[0] === 255 &&
    (bytes[1]! & 224) === 224 && (bytes[1]! & 24) !== 8 && (bytes[1]! & 6) !== 0 &&
    (bytes[2]! & 240) !== 0 && (bytes[2]! & 240) !== 240 && (bytes[2]! & 12) !== 12) return 'audio/mpeg';
  if (bytes.length >= 16 && ascii(bytes, 4, 'ftyp')) {
    const size = view.getUint32(0);
    if (size < 16 || size > bytes.length || size > 4096 || (size - 16) % 4 !== 0) return bad();
    if (ascii(bytes, 8, 'M4A ')) return 'audio/mp4';
    if (['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V '].some(brand => ascii(bytes, 8, brand))) return 'video/mp4';
    return bad();
  }
  if (ascii(bytes, 0, '%PDF-')) return 'application/pdf';
  if (ascii(bytes, 0, 'glTF')) return classifyGlb(bytes, view);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return classifyGzip(bytes, view);
  // Valid binary framing can resemble whitespace followed by a text/XML prefix.
  const pbf=classifyMapPbf(bytes);if(pbf)return pbf;
  // Unrecognized HTML/XML remains denied even with a lying server header.
  let text: string|undefined;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* Unknown non-text bytes are denied below. */ }
  if (text?.trimStart().startsWith('<')) {
    if (!publicFeed || bytes.length > 2 * 1024 * 1024) return bad();
    return feedMime(text);
  }
  if (text===undefined) return bad();
  const trimmed = text.trimStart();
  if (/^[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(trimmed) ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return bad();
  if (/^[{[]/.test(trimmed)) { try { JSON.parse(text); return 'application/json'; } catch { return bad(); } }
  return 'text/plain';
}

// Sniff only the feed envelope. The shell never resolves entities, renders XML,
// or requests enclosures. The receiving napplet must parse and validate items.
function feedMime(text: string): string {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]|<!\s*(?:DOCTYPE|ENTITY)|<(?:[\w.-]+:)?(?:svg|html|script|iframe)\b/i.test(text)) return bad();
  const source = text.trim().replace(/^<\?xml\s[^?]{1,256}\?>\s*/, '');
  if (source.includes('<?')) return bad();
  let root = source;
  for (let count = 0; root.startsWith('<!--'); count++) {
    const end = root.indexOf('-->', 4);
    if (count >= 32 || end < 0) return bad();
    root = root.slice(end + 3).trimStart();
  }
  const opening = root.slice(0, 8192).split('>', 1)[0] ?? '';
  if (/^<rss(?:\s|$)/.test(opening) && /<channel(?:\s|>)/.test(root) && /<\/channel\s*>\s*<\/rss\s*>$/.test(root)) {
    return 'application/rss+xml';
  }
  if (/^<feed(?:\s|$)/.test(opening) && /\sxmlns\s*=\s*["']http:\/\/www\.w3\.org\/2005\/Atom["']/.test(opening) &&
      /<\/feed\s*>$/.test(root)) return 'application/atom+xml';
  return bad();
}
