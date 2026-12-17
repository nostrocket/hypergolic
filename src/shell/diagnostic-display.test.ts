import assert from 'node:assert/strict';
import test from 'node:test';
import {memoryReading, rendererEvents, responseReading} from './diagnostic-display.ts';

test('missing readings stay separate from zero and Android memory above 4 GB stays precise', () => {
  assert.equal(memoryReading(null), 'Unavailable');
  assert.equal(memoryReading(0), '0.0 MB');
  assert.equal(memoryReading(5_452_347_392), '5452.3 MB');
  assert.equal(responseReading(null), 'No sample');
  assert.equal(responseReading(0), '0 ms');
  assert.equal(responseReading(23.91), '24 ms');
});

test('renderer history distinguishes waiting for a retry from either successful recovery path', () => {
  assert.equal(rendererEvents.manual, 'Manual retry needed');
  assert.equal(rendererEvents.recovered, 'Reopened automatically');
  assert.equal(rendererEvents.retried, 'Reopened after retry');
});
