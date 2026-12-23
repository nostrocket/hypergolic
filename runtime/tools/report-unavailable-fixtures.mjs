// Shows how many browser tests did not run because a pinned page was unavailable.
import {appendFile, readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

export function unavailableSummary(results) {
  const reasons = new Map();
  let total = 0;
  const visit = suite => {
    for (const test of (suite.specs ?? []).flatMap(spec => spec.tests)) {
      const reason = test.annotations.find(note => note.type === 'skip' && note.description?.startsWith('Pinned page '))?.description;
      if (test.status !== 'skipped' || !reason) continue;
      total++;
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
    suite.suites?.forEach(visit);
  };
  results.suites.forEach(visit);
  if (!total) return '';
  return `${total} browser tests skipped because a pinned page was unavailable:\n\n${[...reasons].map(([reason, count]) => `- ${count}: ${reason}\n`).join('')}`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const summary = unavailableSummary(JSON.parse(await readFile(new URL('../test-results/results.json', import.meta.url), 'utf8')));
  if (summary) {
    process.stdout.write(`${summary}::warning title=Browser tests skipped::${summary.split(':')[0]}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  } else {
    process.stdout.write('No browser test was skipped for an unavailable page.\n');
  }
}
