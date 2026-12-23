// Makes and opens encrypted backups with nostr-tools, which shares no code with the app.
// The key it makes is the PUBLIC test key in public-test-identity.mjs. Never use it for a real identity.
import { readFileSync } from 'node:fs';
import { npubEncode } from 'nostr-tools/nip19';
import { decrypt, encrypt } from 'nostr-tools/nip49';
import { getPublicKey } from 'nostr-tools/pure';

const [action, password, file] = process.argv.slice(2);
if (action === 'make') {
  const secret = new Uint8Array(32);
  secret[31] = 2;
  process.stdout.write(JSON.stringify({ backup: encrypt(secret, password, 16), npub: npubEncode(getPublicKey(secret)) }));
} else if (action === 'open') {
  const text = readFileSync(file, 'utf8');
  process.stdout.write(JSON.stringify({ npub: npubEncode(getPublicKey(decrypt(text, password))) }));
} else throw Error('Use make <password> or open <password> <file>');
