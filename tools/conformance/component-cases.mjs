import {run} from 'node:test';
import {referenceCases} from './reference-cases.mjs';
import {fileURLToPath} from 'node:url';

// These named production-component tests already have fixtures for the shell's selected profile.
export const componentCases = [
  ...referenceCases.map(([name, domain, file, title]) => ['lean-' + name, domain, file, title]),
  ['inc-size','INC','routing/inc','oversized topic messages are not routed and oversized channel messages close both ends','payloads'],
  ['inc-overflow','INC','routing/inc','INC broadcast closes an overflowed recipient and delivers the exact payload on surviving channels','shell-behavior'],
  ['keys-ownership','KEYS','runtime/lean-operations','occupied KEYS shortcuts stay with their owner and release on unregister or close','wire-protocol'],
  ['storage-scope','STORAGE','runtime/published-storage','signed named, root and snapshot admissions isolate real broker and SQLite Storage','identity-scope'],
  ['storage-upgrade','STORAGE','storage/continuity','accepted copy preserves exact shared/instance values, old data, order/focus; receipt and selection survive reopen','identity-scope'],
  ...[15129,35129].map(kind => ['neighbor-update-'+kind,'NEIGHBOR','runtime/neighbor-peer-content',
    'kind '+kind+' exchange fetches the lowest-ID replacement at the installed timestamp only with consent','napplet-updates-extension']),
  ['common-identifiers','COMMON','runtime/common-read','Common public NIP-19 helpers round trip all six types without using a secret'],
  ['config-reference-trace','CONFIG','presentation/config-oracle','Config matches the seven post-bootstrap steps of the pinned Lean trace'],
  ['config-bounded-schema','CONFIG','presentation/config-schema','declared string and array sizes can exceed the earlier bounds inside the JSON envelope','core-subset'],
  ['config-ancestor-defaults','CONFIG','presentation/config-schema','each nested property selects its nearest declared default with per-field ancestor fallback','shell-guarantees'],
  ['count-relay-filters','COUNT','runtime/count','one COUNT preserves OR filters, uppercase tags, and no artificial result limit','common-filters'],
  ['cvm-message','CVM','cvm/contract','all MCP forms preserve payload, typed IDs and immutable capture'],
  ['cvm-directory-grant','CVM','runtime/cvm-directory-broker','the trusted broker reads public directory metadata only for the exact reviewed registration','discovery'],
  ['cvm-registry-schema','CVM','cvm/directory','registry hash overrides family, grouping only schema-verified providers; stale or mismatching content cannot match','registry-identity-and-matching'],
  ['fs-device-file','FS','runtime/capability-broker','FS picker returns one private virtual file and preserves selected bytes'],
  ['inc-opaque-topic','INC','routing/inc','INC routes opaque napplet topics by exact equality after approval','topic-routing'],
  ['intent-recommendation-priority','INTENT','routing/broker','explicit handler, chooser and applicable default take priority over an installed recommendation','recommended-handler-resolution'],
  ['intent-recommendation-fallback','INTENT','routing/broker','a policy-denied recommendation falls back to a separately reviewed cold handler','recommended-handler-resolution'],
  ['link-result','LINK','network/link-contract','canonical results require captured correlation, exact status and denial-only optional error'],
  ['lists-add','LISTS','runtime/lists-preparation','standard list preparation accepts an ordinary published caller with both grants and authenticates its captured owner'],
  ['neighbor-outbox','NEIGHBOR','runtime/neighbor-outbox-reads','private Outbox resolves, merges, and deduplicates only addressed signed content; mixed reads never dial','addresses'],
  ['neighbor-outbox-revoked','NEIGHBOR','outbox/publication-approval','private Outbox returns revoked for a withdrawn route and preserves dispatch uncertainty','shell-behavior'],
  ['neighbor-outbox-withdrawal','NEIGHBOR','runtime/neighbor-broker','Outbox removes only affected native destinations before the same peer can regrant write access','shell-behavior'],
  ['neighbor-relay','NEIGHBOR','runtime/neighbor-outbox-reads','Relay subscriptions include offered history, deduplicate live arrivals, and pull a reconnected session once','addresses'],
  ['neighbor-proximity','NEIGHBOR','runtime/neighbor-catalog','an incapable device hides proximity routes and retains each account’s Nearby choices across an upgrade','proximity-extension'],
  ['neighbor-resource','NEIGHBOR','network/resource-neighbor','guest can read a peer’s scoped signed file with Get off, without leaking files to direct, foreign, or public destinations','napplet-updates-extension'],
  ['neighbor-upload','NEIGHBOR','network/upload-neighbor','approved direct and group uploads use only consenting carriers, require receipt, and preserve per-address provenance','addresses'],
  ...['android','ios'].map(platform => ['neighbor-upload-revoked-'+platform,'NEIGHBOR','network/upload-neighbor-receipt',platform+' neighborhood upload does not complete after leave with receipt queued','shell-behavior']),
  ['neighbor-update-exchange','NEIGHBOR','runtime/neighbor-peer-content','installed-version exchange sends the original manifest, fetches its two signed files and stages only an opted-in installed slot','napplet-updates-extension'],
  ['notify-permission','NOTIFY','presentation/notify','notification needs focused trusted permission and original correlated result'],
  ['outbox-route','OUTBOX','outbox/read-service','author query routes to signed write relay independently of configured Network and read role'],
  ['resource-bulk','RESOURCE','network/resource-transfer','bulk adapter preserves exact order, canonical per-item errors and complete encoded bytes','byte-encoding'],
  ['resource-data-parity','RESOURCE','network/resource-transfer','a data URL shares MIME sniffing, byte policy and encoding with the HTTPS route','default-resource-policy'],
  ['resource-mutable-root','RESOURCE','network/resource-hashtree','mutable roots select the latest verified coordinate and refresh on each read','hashtree-references'],
  ['fs-tree','FS','storage/documents','reviewed trees move and remove atomically across restart and preserve flat grants'],
  ['lists-private-add','LISTS','network/identity-bookmark-mutations','private add appends one reference and preserves all public and private entries exactly'],
  ['lists-private-remove','LISTS','network/identity-bookmark-mutations','private remove preserves public visibility, removes matching duplicates and detects no change'],
  ['lists-conflict','LISTS','network/identity-bookmark-mutations','a concurrent replacement is caught both before signing/dispatch and during confirmation'],
  ['identity-public-bookmarks','IDENTITY','network/identity-bookmarks','approved bookmarks expose only public tags and the former private category acquires no read authority'],
  ['outbox-delivery','OUTBOX','outbox/durable-delivery','cold retry keeps approved signed bytes, sends only the unconfirmed inbox, and stores the outcome internally'],
  ['relay-direct-nip04','RELAY','outbox/direct-relay','nip04 retains a single reviewed recipient and a verifiable original event'],
  ['relay-direct-nip44','RELAY','outbox/direct-relay','nip44 retains a single reviewed recipient and a verifiable original event'],
  ['relay-direct-query','RELAY','outbox/direct-relay','kind 4 query requires the reviewed grant and separate consent, then constrains the native relay filters to the selected recipient'],
  ['relay-direct-revocation','RELAY','outbox/direct-relay','revocation during an encrypted query stops it before decrypting or returning any result'],
  ['system-accessors','SYSTEM','runtime/system-snapshot','all eight System accessors return correlated, scoped snapshots through the capability broker','wire-protocol'],
  ['system-scope','SYSTEM','runtime/system-snapshot','System requires the current native grant and drops a read revoked while measuring','wire-protocol'],
  ['system-owner-probes','SYSTEM','runtime/system-snapshot','System probes count this endpoint and expose profile cache usage only after its successful read','wire-protocol'],
  ['storage-missing','STORAGE','storage/storage','missing, empty string and removed values stay distinct, including restart and closed sessions'],
  ['upload-request','UPLOAD','network/upload','selected draft wire accepts upload without info preflight and preserves all fields'],
];

export async function runComponent(file, name) {
  const path = fileURLToPath(new URL('../../tests/' + file + '.test.ts', import.meta.url));
  const matches = [];
  for await (const {type, data} of run({files:[path], testNamePatterns:[name], timeout:30000})) {
    if (type === 'test:fail') throw new Error(data.details.error?.message ?? 'Component fixture failed');
    if (type === 'test:pass' && data.name === name && !data.skip && !data.todo) matches.push(data.name);
  }
  if (matches.length !== 1) throw new Error('Expected exactly one executed component case: ' + name);
  return true;
}
