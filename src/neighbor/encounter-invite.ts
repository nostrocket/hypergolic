import {base64urlnopad, utf8} from '@scure/base';
import {hexKey, validName} from './catalog-types.ts';

const prefix = 'hypergolic:nearby/1#';
// Both mobile transports close an unconfirmed pairing attempt after three minutes.
export const encounterLifetime = 3 * 60 * 1000;
const legacyLifetime = 15 * 60 * 1000;
export interface EncounterInvite {
  readonly uri: string;
  readonly issuer: string;
  readonly name: string;
  readonly expiresAt: number;
}

function encodeName(name: string) {
  const bytes = utf8.decode(validName(name));
  // Preserve the label on both phones, including its exact UTF-8 spelling.
  if (utf8.encode(bytes) !== name || /[\u0080-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)) throw Error('Invalid invitation name');
  return base64urlnopad.encode(bytes);
}

export function makeEncounterInvite(issuer: string, secret: string, name: string, now: number, deadline = now + encounterLifetime): EncounterInvite {
  const expiresAt = Math.floor(Math.min(now + encounterLifetime, deadline) / 1000) * 1000;
  if (!(expiresAt > now)) throw Error('Bluetooth pairing expired.');
  const uri = prefix + [hexKey(issuer), hexKey(secret), expiresAt / 1000, encodeName(name)].join('.');
  return {uri, name, issuer, expiresAt};
}

export function parseEncounterInvite(value: unknown, now = Date.now()): EncounterInvite {
  if (typeof value !== 'string' || value.length > 1024 || !value.startsWith(prefix)) throw Error('Invalid invitation');
  const parts = value.slice(prefix.length).split('.');
  if (parts.length !== 4) throw Error('Invalid invitation');
  const [issuer, secret, seconds, encoded] = parts;
  hexKey(issuer);
  hexKey(secret);
  if (!/^[1-9]\d{0,10}$/.test(seconds)) throw Error('Invalid invitation');
  const expiresAt = Number(seconds) * 1000;
  if (expiresAt <= now) throw Error('Invitation expired');
  // Allow modest clock skew while bounding timers for untrusted QR and NFC input.
  if (expiresAt > now + legacyLifetime + 60_000) throw Error('Invalid invitation time');
  const name = utf8.encode(base64urlnopad.decode(encoded));
  if (encodeName(name) !== encoded) throw Error('Invalid invitation name');
  return {uri: value, issuer, expiresAt, name};
}
