// Runs the native proofs that tests/native/proofs.json assigns to one host.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const timeoutMs = 5 * 60_000;

export function selectProofs(registry, host) {
  return Object.entries(registry.ci).filter(([, hosts]) => hosts[host])
    .map(([script, hosts]) => ({ script, args: hosts[host] }));
}

function run({ script, args }, scratch, index) {
  // Proofs talk to loopback servers and compare output, so drop a machine-wide Java proxy.
  const env = { ...process.env, JAVA_TOOL_OPTIONS: undefined, _JAVA_OPTIONS: undefined };
  return new Promise(resolve => {
    const output = join(scratch, String(index));
    const command = ['-B', join(root, 'tests/native', script), ...args.map(arg => arg.replace('{output}', output))];
    const started = Date.now();
    const child = spawn('python3', command, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs });
    const log = [];
    child.stdout.on('data', bytes => log.push(bytes));
    child.stderr.on('data', bytes => log.push(bytes));
    child.on('error', error => log.push(Buffer.from(error.message)));
    child.on('close', code => resolve({ script, passed: code === 0,
      seconds: ((Date.now() - started) / 1000).toFixed(1), log: Buffer.concat(log).toString() }));
  });
}

export async function runNativeProofs(host) {
  const proofs = selectProofs(JSON.parse(await readFile(join(root, 'tests/native/proofs.json'), 'utf8')), host);
  if (!proofs.length) throw new Error(`No native proofs are listed for ${host}`);
  const scratch = await mkdtemp(join(tmpdir(), 'hypergolic-native-proofs-'));
  const results = [];
  try {
    const queue = proofs.entries();
    await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
      for (const [index, proof] of queue) {
        const result = await run(proof, scratch, index);
        results.push(result);
        process.stdout.write(`${result.passed ? 'pass' : 'FAIL'} ${result.script} (${result.seconds}s)\n`);
      }
    }));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = process.argv[2];
  if (!['linux', 'macos'].includes(host)) {
    process.stderr.write('Usage: node scripts/run-native-proofs.mjs linux|macos\n');
    process.exit(2);
  }
  const failed = (await runNativeProofs(host)).filter(result => !result.passed);
  for (const result of failed) process.stdout.write(`\n${result.script} failed:\n${result.log}\n`);
  if (failed.length) process.exitCode = 1;
}
