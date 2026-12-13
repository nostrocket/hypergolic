import {spawnSync} from 'node:child_process';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const runtime = new URL('../../runtime/', import.meta.url);

function readReport(path) {return JSON.parse(readFileSync(path,'utf8'));}
function runBrowserSuite(fixture) {
  const temp = mkdtempSync(join(tmpdir(),'hypergolic-sdk-'));
  const report = join(temp,'results.json');
  try {
    const cli = createRequire(new URL('package.json',runtime)).resolve('@playwright/test/cli');
    const result = spawnSync(process.execPath,[cli,'test','tests/'+fixture,'--reporter=json','--output='+join(temp,'traces')],
      {cwd:fileURLToPath(runtime),env:{...process.env,PLAYWRIGHT_JSON_OUTPUT_FILE:report},encoding:'utf8'});
    if (result.error || result.signal) throw result.error ?? Error('Playwright terminated by '+result.signal);
    const data = readReport(report);
    if (result.status !== 0 && !data.stats?.unexpected) throw Error('Playwright failed to execute the '+fixture+' suite: '+result.stderr);
    return data;
  } finally {rmSync(temp,{recursive:true,force:true});}
}

export function browserOutcome(report,engine,titles,fixture) {
  if (report.errors?.length) throw Error('Playwright reported a fixture error');
  const specs = report.suites.filter(suite=>suite.file===fixture).flatMap(suite=>suite.specs);
  return titles.every(title=>{
    const tests = specs.filter(spec=>spec.title===title).flatMap(spec=>spec.tests).filter(test=>test.projectName===engine);
    if(tests.length!==1 || tests[0].expectedStatus!=='passed' || !tests[0].results.length ||
        tests[0].results.some(r=>r.status==='skipped' || r.status==='interrupted'))
      throw Error('Missing executed '+engine+' case in '+fixture+': '+title);
    return tests[0].status==='expected' && tests[0].results.every(r=>r.status==='passed');
  });
}

export function browserChecks(path, fixture, cases) {
  let report;
  return Object.fromEntries(['chromium','webkit'].flatMap(engine=>
    cases.map(([id,,,titles])=>[engine+'-'+id,()=>{
      report ??= path ? readReport(path) : runBrowserSuite(fixture);
      return browserOutcome(report,engine,titles,fixture);
    }])));
}
