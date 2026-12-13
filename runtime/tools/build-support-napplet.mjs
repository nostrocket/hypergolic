import assert from 'node:assert/strict';
import { build } from 'vite';
import { NAP_CATALOGUE } from '../../src/runtime/nap-catalogue.ts';
import { supportForDomain, REPORTED_SUPPORT_PROFILE } from '../../src/runtime/support-report.ts';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root = new URL('../../napplets/nap-support/', import.meta.url);
await build({configFile: false, root: root.pathname, build: {
  outDir: 'dist', emptyOutDir: true, minify: false, target: 'es2022', modulePreload: false,
  lib: {entry: new URL('src/main.ts', root).pathname, name: 'NapSupport', formats: ['iife'], fileName: () => 'support.js', cssFileName: 'support'},
}});
const js = (await readFile(new URL('dist/support.js', root), 'utf8')).replace(/<\/script/gi, '<\\/script');
const css = await readFile(new URL('dist/support.css', root), 'utf8');
const html = (await readFile(new URL('index.html', root), 'utf8'))
  .replace('</head>', `<style>${css}</style></head>`)
  .replace('<script type="module" src="./src/main.ts"></script>', `<script>${js}</script>`);
const digest = value => createHash('sha256').update(value).digest('hex');
function manifestFor(content) {
  const sha256 = digest(content), aggregateHash = digest(`${sha256} /index.html\n`);
  const manifest = {kind: 35129, created_at: 1791244800, tags: [
    ['d', 'nap-support'], ['path', '/index.html', sha256], ['x', aggregateHash, 'aggregate'], ['requires', 'link'],
  ], content: '', aggregateHash};
  return JSON.stringify(manifest, null, 2) + '\n';
}
await mkdir(new URL('dist/', root), {recursive: true});
await writeFile(new URL('dist/index.html', root), html);
await writeFile(new URL('dist/manifest.json', root), manifestFor(html));

if (process.argv.includes('--stage-reviewed') || process.argv.includes('--check-reviewed')) {
  const profile = {schemaVersion: 2, scope: 'published-napplets', shell: 'Hypergolic', profile: REPORTED_SUPPORT_PROFILE,
    domains: NAP_CATALOGUE.map(({domain}) => ({domain, ...supportForDomain(domain)}))};
  const data = JSON.stringify(profile).replaceAll('<', '\\u003c');
  const bundled = html.replace('</head>', () => `<script type="application/json" data-support-profile>${data}</script></head>`);
  for (const [name, content] of [['nap-support.html', bundled], ['nap-support-manifest.json', manifestFor(bundled)]]) {
    const target = new URL('../fixtures/' + name, import.meta.url);
    if (process.argv.includes('--stage-reviewed')) await writeFile(target, content);
    else assert.equal(await readFile(target, 'utf8'), content, 'Rebuild the reviewed bundled support profile');
  }
}
