import {run} from 'node:test';
import {referenceCases} from './reference-cases.mjs';
import {fileURLToPath} from 'node:url';

// These named production-component tests already have fixtures for the shell's selected profile.
export const componentCases = [
  ...referenceCases.map(([name, domain, file, title]) => ['lean-' + name, domain, file, title]),
  ['common-identifiers','COMMON','runtime/common-read','Common public NIP-19 helpers round trip all six types without using a secret'],
  ['config-reference-trace','CONFIG','presentation/config-oracle','Config matches the seven post-bootstrap steps of the pinned Lean trace'],
  ['cvm-message','CVM','cvm/contract','all MCP forms preserve payload, typed IDs and immutable capture'],
  ['fs-device-file','FS','runtime/capability-broker','FS picker returns one private virtual file and preserves selected bytes'],
  ['inc-opaque-topic','INC','routing/inc','INC routes opaque napplet topics by exact equality after approval','topic-routing'],
  ['link-result','LINK','network/link-contract','canonical results require captured correlation, exact status and denial-only optional error'],
  ['lists-add','LISTS','runtime/lists-preparation','standard list preparation accepts an ordinary published caller with both grants and authenticates its captured owner'],
  ['neighbor-outbox','NEIGHBOR','runtime/neighbor-outbox-reads','private Outbox resolves, merges, and deduplicates only addressed signed content; mixed reads never dial','addresses'],
  ['neighbor-relay','NEIGHBOR','runtime/neighbor-outbox-reads','Relay subscriptions include offered history, deduplicate live arrivals, and pull a reconnected session once','addresses'],
  ['neighbor-proximity','NEIGHBOR','runtime/neighbor-catalog','an incapable device hides proximity routes and retains each account’s Nearby choices across an upgrade','proximity-extension'],
  ['neighbor-resource','NEIGHBOR','network/resource-neighbor','guest can read a peer’s scoped signed file with Get off, without leaking files to direct, foreign, or public destinations','napplet-updates-extension'],
  ['neighbor-upload','NEIGHBOR','network/upload-neighbor','approved direct and group uploads use only consenting carriers, require receipt, and preserve per-address provenance','addresses'],
  ['neighbor-update-exchange','NEIGHBOR','runtime/neighbor-peer-content','installed-version exchange sends the original manifest, fetches its two signed files and stages only an opted-in installed slot','napplet-updates-extension'],
  ['notify-permission','NOTIFY','presentation/notify','notification needs focused trusted permission and original correlated result'],
  ['outbox-route','OUTBOX','outbox/read-service','author query routes to signed write relay independently of configured Network and read role'],
  ['resource-bulk','RESOURCE','network/resource-transfer','bulk adapter preserves exact order, canonical per-item errors and complete Blobs'],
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
