// Audits every tracked pnpm lockfile. Advisories change without a code change,
// so they are reported apart from the code quality score.
import { execFile, execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lockfileDirectories, verifyAudit } from './verify-quality.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

export function describeAudit(directory, stdout) {
  let report;
  try {
    report = JSON.parse(stdout);
    verifyAudit(report);
    return [];
  } catch (error) {
    const advisories = Object.values(report?.advisories ?? {});
    if (!advisories.length) return [`${directory}: audit did not complete (${error.message.split('\n')[0]})`];
    return advisories.map(advisory => `${directory}: ${advisory.severity} ${advisory.module_name} ` +
      `${advisory.github_advisory_id}, fixed in ${advisory.patched_versions}`);
  }
}

function audit(directory) {
  return new Promise(resolve => {
    execFile('pnpm', ['audit', '--json'], { cwd: path.join(root, directory), timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
      (_error, stdout) => resolve(describeAudit(directory, stdout)));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tracked = execFileSync('git', ['ls-files', '*pnpm-lock.yaml'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
  const directories = lockfileDirectories(tracked);
  const findings = (await Promise.all(directories.map(audit))).flat();
  const summary = findings.length
    ? `Dependency advisories need attention. They can appear without a code change.\n\n${findings.map(line => `- ${line}\n`).join('')}`
    : `No known advisories in ${directories.length} lockfiles.\n`;
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  if (findings.length) process.exitCode = 1;
}
