import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Every command here builds the development app, so a contributor's build cannot
// replace an installed release. Only prebuild accepts --production.
export function developmentPlan([operation, ...args]) {
  if (['start', 'run:ios', 'run:android'].includes(operation)) {
    return {variant: 'development', buildRuntime: operation !== 'start', expo: [operation, ...args]};
  }
  const platform = /^prebuild:(android|ios)$/.exec(operation)?.[1];
  if (!platform) throw new Error('Unknown Expo development command');
  return {
    variant: args.includes('--production') ? 'production' : 'development',
    buildRuntime: true,
    expo: ['prebuild', '--platform', platform, '--no-install', '--template', './node_modules/expo/template.tgz',
      ...args.filter(argument => argument !== '--production')],
  };
}

function main() {
  const plan = developmentPlan(process.argv.slice(2));
  const env = {...process.env, HYPERGOLIC_VARIANT: plan.variant};
  const run = args => {
    const child = spawnSync('pnpm', args, {env, stdio: 'inherit', shell: process.platform === 'win32'});
    if (child.error) throw child.error;
    if (child.status !== 0) process.exit(child.status ?? 1);
  };
  if (plan.buildRuntime) run(['run', 'runtime:build']);
  run(['exec', 'expo', ...plan.expo]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
