// One command for the checks that need no browser, device or Mac. CI runs the
// same command, so a new test:* script or native proof is covered by both.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const timeoutMs = 10 * 60_000;

// The native-proofs check already runs these.
export const NATIVE_PROOF_SCRIPTS = ['test:uploads:native', 'test:uploads:tls', 'test:links:native', 'test:routing:native'];
// Scripts named test:* that verify leaves out, with the reason it prints.
export const EXCLUDED = {
  'test:signer:native': 'needs a device, emulator or Simulator',
  'test:native-webp': 'needs a generated iOS project',
  'test:native-dav1d': 'needs a generated iOS project',
  'test:native-codec-patches': 'needs Ruby and a generated iOS project',
};
const OTHER_CHECKS = {
  'runtime:test': 'browser suite; run pnpm run runtime:test',
  check: 'quality scores and advisories; run pnpm run check',
  'native builds': 'Gradle and Xcode; see docs/development.md',
  'device journeys': 'need an emulator, Simulator or phone; see docs/testing.md',
};

export function planChecks(scripts) {
  const suites = Object.keys(scripts).filter(name => name.startsWith('test:') &&
    !NATIVE_PROOF_SCRIPTS.includes(name) && !Object.hasOwn(EXCLUDED, name));
  return [
    { name: 'typecheck', command: ['pnpm', 'run', 'typecheck'] },
    ...suites.map(name => ({ name, command: ['pnpm', 'run', name] })),
    { name: 'native-harness', needs: ['python3'],
      command: ['python3', '-B', '-m', 'unittest', 'discover', '-s', 'tests/native', '-p', 'test_*.py'] },
    { name: 'native-proofs', needs: ['python3', 'javac', 'clang'], platform: 'linux', alone: true,
      command: ['node', 'scripts/run-native-proofs.mjs', 'linux'] },
  ];
}

export function setupProblems({ version, wanted, exists }) {
  if (version !== wanted) {
    return [`This repository needs Node ${wanted}, but this is Node ${version}. Install it, for example with "nvm install". In a Linux cloud container, run scripts/setup-cloud.sh.`];
  }
  return [['node_modules', 'pnpm install --frozen-lockfile'], ['runtime/node_modules', 'pnpm run runtime:install'],
    ['tools/quality/node_modules', 'pnpm run quality:install']]
    .filter(([directory]) => !exists(directory))
    .map(([directory, command]) => `${directory} is missing. Run: ${command}`);
}

export function skipReason(check, { platform, hasTool }) {
  if (check.platform && check.platform !== platform) return `runs on ${check.platform} only`;
  const missing = (check.needs ?? []).filter(tool => !hasTool(tool));
  return missing.length ? `${missing.join(', ')} not found` : undefined;
}

function run(check) {
  return new Promise(resolve => {
    const started = Date.now();
    const [program, ...args] = check.command;
    const child = spawn(program, args, { cwd: root, timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32' });
    const log = [];
    child.stdout.on('data', bytes => log.push(bytes));
    child.stderr.on('data', bytes => log.push(bytes));
    child.on('error', error => log.push(Buffer.from(error.message)));
    child.on('close', code => resolve({ name: check.name, passed: code === 0,
      seconds: ((Date.now() - started) / 1000).toFixed(0), log: Buffer.concat(log).toString() }));
  });
}

async function runAll(checks) {
  const results = [];
  const report = result => {
    results.push(result);
    process.stdout.write(`${result.passed ? 'pass' : 'FAIL'} ${result.name} (${result.seconds}s)\n`);
  };
  const queue = checks.filter(check => !check.alone).values();
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
    for (const check of queue) report(await run(check));
  }));
  // The proof runner starts its own workers.
  for (const check of checks.filter(item => item.alone)) report(await run(check));
  return results;
}

export function summarize(results, notRun) {
  const names = passed => results.filter(result => result.passed === passed).map(result => result.name);
  const line = (label, items) => `${label} (${items.length}): ${items.join(', ') || 'none'}`;
  return [line('Passed', names(true)), line('Failed', names(false)), `Not run (${notRun.length}):`,
    ...notRun.map(({ name, reason }) => `- ${name}: ${reason}`)].join('\n') + '\n';
}

async function main(requested) {
  const wanted = readFileSync(path.join(root, '.nvmrc'), 'utf8').trim();
  const problems = setupProblems({ version: process.versions.node, wanted, exists: directory => existsSync(path.join(root, directory)) });
  if (problems.length) {
    process.stderr.write(`Setup is incomplete, so nothing was checked.\n${problems.join('\n')}\n`);
    return 2;
  }
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const all = planChecks(scripts);
  const unknown = requested.filter(name => !all.some(check => check.name === name));
  if (unknown.length) {
    process.stderr.write(`Unknown check: ${unknown.join(', ')}. Choose from: ${all.map(check => check.name).join(', ')}\n`);
    return 2;
  }
  const selected = requested.length ? all.filter(check => requested.includes(check.name)) : all;
  const hasTool = tool => !spawnSync(tool, ['--version'], { stdio: 'ignore' }).error;
  const skipped = selected.map(check => ({ name: check.name, reason: skipReason(check, { platform: process.platform, hasTool }) }))
    .filter(item => item.reason);
  const results = await runAll(selected.filter(check => !skipped.some(item => item.name === check.name)));
  for (const result of results.filter(item => !item.passed)) process.stdout.write(`\n--- ${result.name} ---\n${result.log}\n`);
  const outside = requested.length ? all.filter(check => !selected.includes(check)).map(check => ({ name: check.name, reason: 'not selected' }))
    : Object.entries({ ...EXCLUDED, ...OTHER_CHECKS }).map(([name, reason]) => ({ name, reason }));
  const summary = summarize(results, [...skipped, ...outside]);
  process.stdout.write(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  // CI has every tool, so a skipped check there means the job is set up wrongly.
  return results.some(result => !result.passed) || (process.env.CI && skipped.length) ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
