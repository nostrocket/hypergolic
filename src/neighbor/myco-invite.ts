import {base64urlnopad, utf8} from '@scure/base';
import {validName} from './catalog-types.ts';

const prefix='https://napplet.link/neighborhood/join#invite=';

/** Only preview the selected room. Native validates the invitation and verifies its signed offer. */
export function previewMycoInvite(input:string):{name:string;json:string}|null {
  const text=input.trim();
  if (!text || text.length>16384) return null;
  try {
    const json=text.startsWith(prefix) ? utf8.encode(base64urlnopad.decode(text.slice(prefix.length))) : text;
    const room=JSON.parse(json);
    if (room?.v!==1 || !Array.isArray(room.n) || room.n.length!==1) return null;
    const name=validName(room.n[0]?.name);
    if (/[\u0080-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)) return null;
    return {json,name};
  } catch { return null; }
}
