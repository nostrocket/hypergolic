import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** The journeys a person tries on the exact signed APK before it is published. */
export const JOURNEYS = Object.freeze({
  'upgrade-keeps-data': 'Update the previous release in place and keep identities, pins and napplet data',
  'key-create-and-backup': 'Create an identity, back up its key and restore it',
  'review-signature': 'Decline one signing request and approve another',
  'remote-signer': 'Connect a remote signer (NIP-46) and approve a request with it',
  'android-signer': 'Approve a request with Amber (NIP-55)',
  'published-napplet': 'Open a published napplet, review its access and use it',
  'switch-identity': 'Switch identity and check that data stays separate',
  'offline-restart': 'Restart without a network and reopen saved work',
  'nearby': 'Connect two phones with Nearby and use a napplet across them',
  'background-audio': 'Keep audio playing with the screen off and control it',
});
const RESULTS = ['passed', 'failed', 'not-run'];
const SHA256 = /^[a-f0-9]{64}$/;
const text = value => typeof value === 'string' && value.trim() !== '';

export function recordPath(version) {
  assert(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version), 'Invalid release version.');
  return `docs/releases/v${version}.json`;
}

export function newRecord(receipt) {
  assert(SHA256.test(receipt.sha256), 'The build receipt has no APK checksum.');
  recordPath(receipt.version);
  return { schemaVersion: 1, platform: 'android', version: receipt.version, versionCode: receipt.versionCode,
    apkSha256: receipt.sha256, journeys: Object.fromEntries(Object.keys(JOURNEYS).map(id => [id, { result: 'not-run', note: '' }])) };
}

function validateJourney(id, entry) {
  assert(entry && RESULTS.includes(entry.result), `${id}: result must be ${RESULTS.join(', ')}.`);
  const allowed = ['result', 'device', 'os', 'date', 'note'];
  assert(Object.keys(entry).every(key => allowed.includes(key)), `${id}: allowed fields are ${allowed.join(', ')}.`);
  assert(entry.note === undefined || typeof entry.note === 'string', `${id}: note must be text.`);
  if (entry.result === 'not-run') return;
  assert(text(entry.device) && text(entry.os), `${id}: name the device model and OS version.`);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(entry.date ?? ''), `${id}: give the test date as YYYY-MM-DD.`);
  assert(entry.result !== 'failed' || text(entry.note), `${id}: a failed journey needs a note.`);
}

export function validateRecord(record) {
  assert.deepEqual(Object.keys(record).sort(), ['apkSha256', 'journeys', 'platform', 'schemaVersion', 'version', 'versionCode'],
    'The release record has missing or unknown fields.');
  assert.equal(record.schemaVersion, 1, 'Unknown release record version.');
  assert.equal(record.platform, 'android', 'Only Android releases are recorded.');
  recordPath(record.version);
  assert(Number.isInteger(record.versionCode) && record.versionCode > 0, 'Invalid versionCode.');
  assert(SHA256.test(record.apkSha256), 'Record the SHA-256 of the signed APK.');
  assert.deepEqual(Object.keys(record.journeys).sort(), Object.keys(JOURNEYS).sort(), 'Record every journey exactly once.');
  for (const [id, entry] of Object.entries(record.journeys)) validateJourney(id, entry);
  return record;
}

/** Results count only for the exact APK that was tested. */
export function journeyReport(record, receipt) {
  if (record) {
    validateRecord(record);
    assert.equal(record.version, receipt.version, 'The release record is for another version.');
  }
  const applies = record?.apkSha256 === receipt.sha256;
  const rows = Object.entries(JOURNEYS).map(([id, title]) => {
    const entry = applies ? record.journeys[id] : { result: 'not-run' };
    return { id, title, result: entry.result, note: entry.note ?? '' };
  });
  return { missing: rows.filter(row => row.result === 'not-run'), failed: rows.filter(row => row.result === 'failed'),
    stale: Boolean(record) && !applies, rows };
}

export function formatReport(report, receipt) {
  const done = report.rows.length - report.missing.length;
  const lines = [`## Release journeys for ${receipt.version}`, '', `${done} of ${report.rows.length} have a result for APK \`${receipt.sha256}\`.`];
  if (report.stale) lines.push('', `\`${recordPath(receipt.version)}\` describes a different APK, so its results do not count here.`);
  for (const [heading, rows] of [['Without a result', report.missing], ['Failed', report.failed]]) {
    if (rows.length > 0) lines.push('', `### ${heading}`, '', ...rows.map(row => `- ${row.title} (\`${row.id}\`)${row.note ? `: ${row.note}` : ''}`));
  }
  return lines.join('\n') + '\n';
}

function main([mode, receiptPath, ...extra]) {
  assert(['new', 'report'].includes(mode) && receiptPath && extra.length === 0, 'Usage: release-record.mjs new|report BUILD_JSON');
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  const file = path.join(ROOT, recordPath(receipt.version));
  if (mode === 'new') {
    writeFileSync(file, JSON.stringify(newRecord(receipt), null, 2) + '\n', { flag: 'wx' });
    console.log(`Created ${recordPath(receipt.version)}. Fill in each journey after trying it.`);
    return;
  }
  assert(SHA256.test(receipt.sha256), 'The build receipt has no APK checksum.');
  const record = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  process.stdout.write(formatReport(journeyReport(record, receipt), receipt));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
