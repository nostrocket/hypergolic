import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeStatus } from './runtime-status.ts';

test('old Android WebView failure gives a useful action without changing host state', () => {
  assert.equal(runtimeStatus({ type: 'error', code: 'webview-update-required' }),
    'Android System WebView needs an update before napplets can open.');
  assert.match(runtimeStatus({ type: 'error', code: 'gamepad-isolation' }), /Update Android System WebView or iOS/);
  assert.equal(runtimeStatus({ type: 'ready' }), 'Runtime connected');
  assert.equal(runtimeStatus({ type: 'error', code: 'backgrounded' }), 'Runtime unavailable: backgrounded');
});

test('only a confirmed renderer exit lets the recovery view take over the status', () => {
  const loss = {type: 'error', code: 'renderer-stopped'} as const;
  assert.equal(runtimeStatus(loss), 'Runtime unavailable: renderer-stopped');
  assert.equal(runtimeStatus({...loss, generation: 'active', rendererExit: 'terminated'}), '');
});
