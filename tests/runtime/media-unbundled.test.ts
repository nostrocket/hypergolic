import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {injectMediaFacade} from '../../runtime/src/media-guest.ts';
import {projectMediaRequest} from '../../runtime/src/media-wire.ts';

test('unbundled Media injection and wire parsing omit development requests', () => {
  const injected = injectMediaFacade('<meta http-equiv="Content-Security-Policy" content="script-src blob:">');
  const script = injected.match(/<script>(.*)<\/script>/s)?.[1];
  assert.ok(script);
  const window = {
    parent: {},
    addEventListener() {},
    napplet: {} as {media?: {createSession?:unknown; experimentalListening?:unknown}},
  };
  runInNewContext(script, {window});
  assert.equal(typeof window.napplet.media?.createSession, 'function');
  assert.equal(window.napplet.media?.experimentalListening, undefined);
  const request = {type:'media.session.create', id:'plain', owner:'shell', source:{url:'https://audio.example.org/podcast.mp3'}};
  assert.equal(projectMediaRequest(request)?.type, 'media.session.create');
  assert.equal(projectMediaRequest({type:'media.experimental.saveStatus', id:'dev', revision:'a'.repeat(32)}),null);
});
