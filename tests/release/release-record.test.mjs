import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { JOURNEYS, formatReport, journeyReport, newRecord, recordPath, validateRecord } from '../../scripts/release-record.mjs';

const receipt = { version: '1.2.3', versionCode: 12, sha256: 'a'.repeat(64) };
const passed = { result: 'passed', device: 'Pixel 8', os: 'Android 16', date: '2027-01-02' };
const complete = () => ({ ...newRecord(receipt), journeys: Object.fromEntries(Object.keys(JOURNEYS).map(id => [id, { ...passed }])) });

test('a release without a record lists all ten journeys', () => {
  const report = journeyReport(null, receipt);
  assert.equal(report.missing.length, 10);
  const text = formatReport(report, receipt);
  for (const [id, title] of Object.entries(JOURNEYS)) assert(text.includes(`${title} (\`${id}\`)`));
  assert.match(text, /^0 of 10 have a result/m);
});

test('a new record starts with no results and only untried or failed journeys are listed', () => {
  assert.equal(journeyReport(validateRecord(newRecord(receipt)), receipt).missing.length, 10);
  const record = complete();
  record.journeys.nearby = { result: 'not-run', note: 'One phone available' };
  record.journeys['android-signer'] = { ...passed, result: 'failed', note: 'Amber did not return' };
  const report = journeyReport(record, receipt);
  assert.deepEqual(report.missing.map(row => row.id), ['nearby']);
  assert.deepEqual(report.failed.map(row => row.id), ['android-signer']);
  assert.match(formatReport(report, receipt), /^9 of 10[\s\S]*Without a result[\s\S]*One phone available[\s\S]*Failed[\s\S]*Amber did not return/m);
  assert.equal(formatReport(journeyReport(complete(), receipt), receipt).includes('###'), false);
});

test('results for another APK do not count', () => {
  const report = journeyReport(complete(), { ...receipt, sha256: 'b'.repeat(64) });
  assert.equal(report.missing.length, 10);
  assert.match(formatReport(report, receipt), /describes a different APK/);
  assert.throws(() => journeyReport(complete(), { ...receipt, version: '1.2.4' }), /another version/);
});

test('incomplete or ambiguous evidence is rejected', () => {
  const change = (id, entry) => { const record = complete(); record.journeys[id] = entry; return record; };
  assert.throws(() => validateRecord(change('nearby', { result: 'passed' })), /device model/);
  assert.throws(() => validateRecord(change('nearby', { ...passed, date: 'today' })), /YYYY-MM-DD/);
  assert.throws(() => validateRecord(change('nearby', { ...passed, result: 'failed' })), /needs a note/);
  assert.throws(() => validateRecord(change('nearby', { result: 'ok' })), /result must be/);
  assert.throws(() => validateRecord(change('nearby', { ...passed, serial: 'x' })), /allowed fields/);
  assert.throws(() => validateRecord(change('extra', passed)), /every journey exactly once/);
  assert.throws(() => validateRecord({ ...complete(), apkSha256: 'short' }), /SHA-256/);
  assert.throws(() => recordPath('../1.0.0'), /Invalid release version/);
});

test('every committed release record is valid and named after its version', () => {
  const directory = new URL('../../docs/releases/', import.meta.url);
  for (const file of readdirSync(directory).filter(name => name.endsWith('.json'))) {
    const record = validateRecord(JSON.parse(readFileSync(new URL(file, directory), 'utf8')));
    assert.equal(`docs/releases/${file}`, recordPath(record.version));
  }
});

test('the release workflow reports journeys for the signed APK without a write token', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/release-android.yml', import.meta.url), 'utf8');
  const job = workflow.split(/^ {2}journeys:$/m)[1].split(/^ {2}draft:$/m)[0];
  assert.match(job, /needs: sign/);
  assert.match(job, /permissions:\n {6}contents: read\n/);
  assert.doesNotMatch(job, /secrets\./);
  assert.match(job, /release-record\.mjs report "\$RUNNER_TEMP\/signed\/build\.json"/);
  assert.match(workflow.split(/^ {2}draft:$/m)[1], /needs: \[sign, journeys\]/);
});
