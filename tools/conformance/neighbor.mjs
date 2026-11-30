import {execFileSync, spawnSync} from 'node:child_process';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const runtime = new URL('../../runtime/', import.meta.url);
const fixture = 'neighbor-management.spec.ts';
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

function readReport(path) {return JSON.parse(readFileSync(path,'utf8'));}
function runBrowserSuite() {
  const temp = mkdtempSync(join(tmpdir(),'hypergolic-neighbor-sdk-'));
  const report = join(temp,'results.json');
  try {
    const cli = createRequire(new URL('package.json',runtime)).resolve('@playwright/test/cli');
    const result = spawnSync(process.execPath,[cli,'test','tests/'+fixture,'--reporter=json','--output='+join(temp,'traces')],
      {cwd:fileURLToPath(runtime),env:{...process.env,PLAYWRIGHT_JSON_OUTPUT_FILE:report},encoding:'utf8'});
    if (result.error || result.signal) throw result.error ?? Error('Playwright terminated by '+result.signal);
    const data = readReport(report);
    if (result.status !== 0 && !data.stats?.unexpected) throw Error('Playwright failed to execute the Neighbor suite: '+result.stderr);
    return data;
  } finally {rmSync(temp,{recursive:true,force:true});}
}

export function browserOutcome(report,engine,titles) {
  if (report.errors?.length) throw Error('Playwright reported a fixture error');
  const specs = report.suites.filter(suite=>suite.file===fixture).flatMap(suite=>suite.specs);
  return titles.every(title=>{
    const tests = specs.filter(spec=>spec.title===title).flatMap(spec=>spec.tests).filter(test=>test.projectName===engine);
    if(tests.length!==1 || tests[0].expectedStatus!=='passed' || !tests[0].results.length ||
        tests[0].results.some(r=>r.status==='skipped' || r.status==='interrupted'))
      throw Error('Missing executed '+engine+' Neighbor case: '+title);
    return tests[0].status==='expected' && tests[0].results.every(r=>r.status==='passed');
  });
}

export function neighborBrowserChecks(path) {
  let report;
  return Object.fromEntries(['chromium','webkit'].flatMap(engine=>
    browserCases.map(([id,,,titles])=>[engine+'-'+id,()=>{
      report ??= path ? readReport(path) : runBrowserSuite();
      return browserOutcome(report,engine,titles);
    }])));
}
