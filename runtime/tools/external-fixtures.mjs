// Pinned publisher pages live on hosts this project does not run. An unreachable
// host skips only the tests that need its page; changed bytes always fail.
import {readFile, writeFile, mkdir, rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const retryDelays = [2_000, 5_000];

export class FixtureUnavailable extends Error {}

function verify(bytes, pin) {
  assert.equal(bytes.length, pin.bytes, `Pinned page ${pin.appId} byte length changed`);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), pin.sha256, `Pinned page ${pin.appId} digest changed`);
  new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  return bytes;
}

async function request(pin, fetchPage) {
  let response;
  const chunks = [];
  let length = 0;
  try {
    response = await fetchPage(pin.url, {redirect: 'error', signal: AbortSignal.timeout(15_000)});
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > pin.bytes) break;
      chunks.push(chunk);
    }
  } catch (error) {
    throw new FixtureUnavailable(`${new URL(pin.url).hostname}: ${error.cause?.code ?? error.message}`);
  }
  assert(length <= pin.bytes, `Pinned page ${pin.appId} exceeds its reviewed length`);
  return verify(Buffer.concat(chunks, length), pin);
}

async function download(pin, {fetchPage, delays}) {
  for (let attempt = 0; ; attempt++) {
    try { return await request(pin, fetchPage); } catch (error) {
      if (!(error instanceof FixtureUnavailable) || attempt >= delays.length) throw error;
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
}

async function readOptional(path) {
  try { return await readFile(path); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeAtomic(path, bytes) {
  const temporary = `${fileURLToPath(path)}.${process.pid}.tmp`;
  await writeFile(temporary, bytes);
  await rename(temporary, path);
}

/** Returns {appId: reason} for each page whose host could not supply it. */
export async function prepareExternalFixtures({pins, cache, archive, refresh = false, fetchPage = fetch, delays = retryDelays}) {
  await mkdir(cache, {recursive: true});
  const record = new URL('unavailable.json', cache);
  const known = refresh ? null : await readOptional(record);
  const earlier = known ? JSON.parse(known.toString()) : {};
  const unavailable = {};
  await Promise.all(pins.map(async pin => {
    const destination = new URL(`${pin.appId}.html`, cache);
    const cached = await readOptional(destination);
    if (cached) { verify(cached, pin); return; }
    if (archive) {
      await writeAtomic(destination, verify(await readFile(join(archive, `${pin.eventId}.html`)), pin));
      return;
    }
    // Test workers reuse the preparer's outcome instead of repeating its timeouts.
    if (earlier[pin.appId]) { unavailable[pin.appId] = earlier[pin.appId]; return; }
    try { await writeAtomic(destination, await download(pin, {fetchPage, delays})); } catch (error) {
      if (!(error instanceof FixtureUnavailable)) throw error;
      unavailable[pin.appId] = error.message;
    }
  }));
  await writeAtomic(record, JSON.stringify(unavailable));
  return unavailable;
}

export function announceUnavailable(unavailable) {
  for (const [appId, reason] of Object.entries(unavailable)) {
    process.stdout.write(`Pinned page ${appId} is unavailable (${reason}). Its browser tests will be skipped.\n`);
  }
}
