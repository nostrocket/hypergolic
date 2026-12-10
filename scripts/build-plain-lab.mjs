import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';

export async function buildPlainLab(moduleUrl) {
  const html = await readFile(new URL('./index.html', moduleUrl));
  const {napplet} = JSON.parse(await readFile(new URL('./package.json', moduleUrl), 'utf8'));
  if (!['keyboard-lab', 'system-lab'].includes(napplet.dTag)) throw Error('Unknown lab');
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const sha256 = hash(html);
  const aggregateHash = hash(sha256 + ' /index.html\n');
  const manifest = {kind:35129, created_at:1796342400, tags:[
    ['d', napplet.dTag], ['path', '/index.html', sha256], ['x', aggregateHash, 'aggregate'],
    ...napplet.requires.map(domain => ['requires', domain]),
  ], content:'', aggregateHash};
  const dist = new URL('./dist/', moduleUrl);
  await mkdir(dist, {recursive:true});
  const json = JSON.stringify(manifest, null, 2) + '\n';
  await writeFile(new URL('index.html', dist), html);
  await writeFile(new URL('manifest.json', dist), json);
  if (process.argv.includes('--stage-reviewed')) {
    const fixtures = new URL('../../runtime/fixtures/', moduleUrl);
    await writeFile(new URL(napplet.dTag + '.html', fixtures), html);
    await writeFile(new URL(napplet.dTag + '-manifest.json', fixtures), json);
  }
  console.log(JSON.stringify({sha256, aggregateHash}));
}
