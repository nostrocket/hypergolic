/**
 * Run with node --experimental-strip-types tests/relay/published-read-reuse-benchmark.mjs.
 * Local TLS WebSocket comparison for two sequential public reads. Uses the
 * production request builder, envelope parser and manifest authentication.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { WebSocket, WebSocketServer } from 'ws';
import { buildPublishedRelayRequest } from '../../src/napplets/published-relay-request.ts';
import { parsePublishedRelayMessage } from '../../src/napplets/published-relay-wire.ts';
import { authenticateManifestEvent } from '../../src/napplets/verified-artifact.ts';

const secret = new Uint8Array(32).fill(44);
const coordinate = { kind: 35129, pubkey: getPublicKey(secret), identifier: 'reuse-fixture' };
const event = finalizeEvent({ kind: coordinate.kind, created_at: 1, content: '', tags: [
  ['d', coordinate.identifier], ['x', 'a'.repeat(64)], ['server', 'https://blossom.example.org/'],
] }, secret);
const directory = mkdtempSync(join(tmpdir(), 'hypergolic-read-reuse-'));
const med = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return +((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2).toFixed(2);
};

async function launch() {
  const keyPath = join(directory, 'relay-key.pem');
  const certPath = join(directory, 'relay-cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-sha256',
    '-days', '1', '-nodes', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyPath, '-out', certPath], { stdio: 'ignore' });
  const ca = readFileSync(certPath);
  const server = createServer({ key: readFileSync(keyPath), cert: ca });
  const relay = new WebSocketServer({ server, perMessageDeflate: false });
  const serverSockets = [];
  let mode = 'normal';
  relay.on('connection', (socket, request) => {
    serverSockets.push(request.socket);
    let previous;
    socket.on('message', async raw => {
      const [type, id] = JSON.parse(raw);
      if (type === 'CLOSE') {
        if (mode === 'retire') socket.close(1012, 'Controlled stale socket');
        return;
      }
      assert.equal(type, 'REQ');
      if (previous && mode === 'late') {
        socket.send(JSON.stringify(['EVENT', previous, event]));
        socket.send(JSON.stringify(['EOSE', previous]));
      }
      previous = id;
      await delay(8);
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify(['EVENT', id, event]));
      socket.send(JSON.stringify(['EOSE', id]));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `wss://127.0.0.1:${server.address().port}`;
  const sockets = new Set();
  async function open() {
    const socket = new WebSocket(url, { ca, perMessageDeflate: false, handshakeTimeout: 1500 });
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    await once(socket, 'open');
    return socket;
  }
  async function close(socket) {
    if (socket.readyState === WebSocket.CLOSED) return;
    const closed = once(socket, 'close');
    socket.close();
    await closed;
  }
  async function read(socket) {
    assert.equal(socket.readyState, WebSocket.OPEN);
    const request = buildPublishedRelayRequest(coordinate);
    const result = await new Promise((resolve, reject) => {
      let foreign = 0;
      const events = [];
      function finish(error) {
        clearTimeout(timer);
        socket.off('message', receive);
        socket.off('close', interrupted);
        socket.off('error', finish);
        if (error) reject(error);
        else resolve({ foreign, events });
      }
      function interrupted() { finish(new Error('Socket closed before EOSE')); }
      function receive(raw) {
        try {
          const wire = raw.toString('utf8');
          const [type, id] = JSON.parse(wire);
          if ((type === 'EVENT' || type === 'EOSE') && id !== request.subscriptionId) {
            foreign++;
            return;
          }
          const message = parsePublishedRelayMessage(wire, request.subscriptionId);
          if (message.type === 'event') events.push(authenticateManifestEvent(coordinate, message.event).id);
          if (message.type === 'eose') finish();
        } catch (error) { finish(error); }
      }
      const timer = setTimeout(() => finish(new Error('Controlled read timed out')), 1500);
      socket.on('message', receive);
      socket.on('close', interrupted);
      socket.on('error', finish);
      socket.send(request.wire);
    });
    assert.deepEqual(result.events, [event.id]);
    socket.send(JSON.stringify(['CLOSE', request.subscriptionId]));
    return result.foreign;
  }
  async function journey(reused) {
    const index = serverSockets.length;
    const start = performance.now();
    let socket = await open();
    assert.equal(await read(socket), 0);
    const secondStart = performance.now();
    if (!reused) {
      await close(socket);
      socket = await open();
    }
    const foreign = await read(socket);
    const end = performance.now();
    await close(socket);
    const connections = serverSockets.slice(index);
    assert.equal(connections.length, reused ? 1 : 2);
    assert.equal(foreign, mode === 'late' && reused ? 2 : 0);
    return {
      elapsed: end - start, second: end - secondStart,
      connections: connections.length,
      bytes: connections.reduce((total, item) => total + item.bytesRead + item.bytesWritten, 0),
    };
  }
  try {
    // Warm up local TLS and signature verification outside the sample.
    await journey(false);
    await journey(true);
    const results = { fresh: [], sequentialReuse: [] };
    for (let index = 0; index < 30; index++) {
      for (const reused of index % 2 ? [true, false] : [false, true]) {
        results[reused ? 'sequentialReuse' : 'fresh'].push(await journey(reused));
      }
    }
    mode = 'late';
    await journey(true);
    mode = 'retire';
    const expired = await open();
    const expiredClose = once(expired, 'close');
    await read(expired);
    const [code] = await expiredClose;
    assert.equal(code, 1012);
    assert.equal(expired.readyState, WebSocket.CLOSED);
    mode = 'normal';
    const replacement = await open();
    assert.notEqual(replacement, expired);
    assert.equal(await read(replacement), 0);
    await close(replacement);
    const summary = rows => ({
      journeys: rows.length,
      medianTwoReadsMs: med(rows.map(row => row.elapsed)),
      medianSecondReadMs: med(rows.map(row => row.second)),
      p95TwoReadsMs: +rows.map(row => row.elapsed).sort((a,b)=>a-b)[Math.ceil(rows.length * 0.95)-1].toFixed(2),
      medianConnections: med(rows.map(row => row.connections)),
      medianServerStreamBytes: med(rows.map(row => row.bytes)),
    });
    console.log(JSON.stringify({
      scope: 'Node loopback TLS WebSocket, two sequential public reads with 8 ms fixture delay each',
      bytes: 'Server TLS stream counters include HTTP upgrade and WebSocket frames. TLS record overhead is excluded.',
      // This is the whole test process, including the local server and warm-up.
      processPeakRssKiB: process.resourceUsage().maxRSS,
      fresh: summary(results.fresh),
      sequentialReuse: summary(results.sequentialReuse),
      lateEventAndEoseFromPriorReadDiscarded: true,
      staleSocketDiscardAndReconnect: true,
    }, null, 2));
  } finally {
    for (const socket of sockets) socket.terminate();
    for (const peer of relay.clients) peer.terminate();
    relay.close();
    server.close();
    await once(server, 'close');
  }
}

try { await launch(); }
finally { rmSync(directory, { recursive: true }); }
