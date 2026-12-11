import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export const neighborFixture = 'neighbor-management.spec.ts';
const expiry = ['native-start', 'native-poll', 'left-room'];
export const browserCases = [
  ['neighbor-management', 'api-surface', 'runs all eight guest operations against trusted review and account-scoped storage',
    ['published SDK performs eight Neighbor operations against trusted review and account-scoped SQLite',
      'path manifests keep their existing window SDK and project only granted Neighbor methods',
      'path manifest without Neighbor permission keeps the namespace unavailable']],
  ['neighbor-events', 'shell-behavior', 'coalesces changes and closes each observer independently',
    ['nip-5d','path'].map(format=>'same SDK handler can subscribe twice and receive one coalesced change per live handle on '+format)],
  ['neighbor-revocation', 'shell-behavior', 'closes private Relay and Outbox subscriptions with revoked at start, during polling and after leaving',
    [...expiry.map(phase => 'both SDK subscriptions receive the owning domain’s revoked close on ' + phase),
      'leaving during the initial peer replay closes both owning SDK domains before any event or EOSE']],
];

export function replayNeighbor(model) {
  const here = new URL('./neighbor/', import.meta.url);
  const bytes = readFileSync(new URL(model + '.json', here));
  execFileSync(process.execPath, [fileURLToPath(new URL('replay-' + model + '.mts', here))], {input:bytes, stdio:['pipe','pipe','pipe']});
  return true;
}
