import {ResourceError} from './resource-contract.ts';

// Bound the allocations the MessagePack decoder can make before it sees a full node.
export function checkManifestShape(bytes: Uint8Array) {
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let slots = 1;
  const remaining = [1];
  const invalid = (): never => { throw new ResourceError('decode-failed'); };

  function length(width: number) {
    if (offset + width > bytes.length) return invalid();
    const value = width === 1 ? input.getUint8(offset) : width === 2 ? input.getUint16(offset) : input.getUint32(offset);
    offset += width;
    return value;
  }
  function container(size: number, map: boolean) {
    if (size > (map ? 32 : 256) || remaining.length >= 16) return invalid();
    const count = map ? 2 * size : size;
    slots += count;
    if (slots > 8192) return invalid();
    if (count) remaining.push(count);
  }
  function scalarOrContainer(tag: number) {
    if (tag <= 0x7f || tag >= 0xe0 || tag === 0xc0 || tag === 0xc2 || tag === 0xc3) return;
    if (tag <= 0x8f) return container(tag & 15, true);
    if (tag <= 0x9f) return container(tag & 15, false);
    if (tag <= 0xbf) { offset += tag & 31; return; }
    if (tag >= 0xdc && tag <= 0xdf) return container(length((tag & 1) ? 4 : 2), tag >= 0xde);
    if (tag >= 0xcc && tag <= 0xd3) { offset += 2 ** ((tag - 0xcc) % 4); return; }
    if (tag === 0xca || tag === 0xcb) { offset += tag === 0xca ? 4 : 8; return; }
    const binary = tag >= 0xc4 && tag <= 0xc6;
    if (binary || (tag >= 0xd9 && tag <= 0xdb)) {
      const count = length(2 ** (tag - (binary ? 0xc4 : 0xd9)));
      if (count > (binary ? 33 : 4096)) return invalid();
      offset += count;
      return;
    }
    return invalid();
  }
  while (remaining.length) {
    const index = remaining.length - 1;
    if (!remaining[index]) { remaining.pop(); continue; }
    remaining[index] = remaining[index]! - 1;
    scalarOrContainer(length(1));
    if (offset > bytes.length) return invalid();
  }
  if (offset !== bytes.length) return invalid();
}
