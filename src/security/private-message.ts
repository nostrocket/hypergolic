import {utf8Bytes} from '../storage/codec.ts';
import type {UnsignedEventTemplate} from './event-snapshot.ts';

/** Only simple text notes and group chat in a separately resolved private room
 * can go straight to native review. The signer independently checks every field. */
export function isConversationText(event: UnsignedEventTemplate): boolean {
  if (event.kind !== 1 && event.kind !== 9) return false;
  const length = utf8Bytes(event.content);
  if (!event.content.trim() || length > 4096 || event.tags.length > 16) return false;
  let groups = 0, names = 0;
  for (const tag of event.tags) {
    if (tag.length !== 2) return false;
    const [name,value] = tag;
    if (name === 't' && /^[A-Za-z0-9_-]{1,64}$/.test(value!)) continue;
    if (name === 'n' && value && value.trim() === value && /^[ -~]{1,64}$/.test(value) && ++names === 1) continue;
    if (name !== 'h' || event.kind !== 9 || !/^[A-Za-z0-9._:-]{1,128}$/.test(value!)) return false;
    groups++;
  }
  return groups === (event.kind === 9 ? 1 : 0);
}
