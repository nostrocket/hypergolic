import assert from 'node:assert/strict';
import test from 'node:test';
import {ShellAudio, audioInitials, type ShellAudioEvent} from './shell-audio.ts';

const host = {readyGeneration: () => 'live'};
const track = {mediaId: 'episode', title: 'Episode', artist: 'No Solutions', host: 'example.org',
  position: 25, duration: 100, status: 'playing'} as const;
function state(audio: ShellAudioEvent['audio']): ShellAudioEvent {
  return {type: 'shell-audio', generation: 'live', sessionId: 'card', audio};
}

test('a pending source marks its own header without offering playback controls on Home', () => {
  const audio = new ShellAudio();
  const offer = state({mediaId: track.mediaId, status: 'approval'});
  audio.receive(host, {...offer, generation: 'old'});
  assert.equal(audio.getHeaderSnapshot(), null);
  audio.receive(host, offer);
  assert.deepEqual(audio.getHeaderSnapshot(), {...offer.audio, sessionId: 'card'});
  assert.equal(audio.getSnapshot(), null);
  audio.receive(host, state({mediaId: track.mediaId, status: 'retired'}));
  assert.equal(audio.getHeaderSnapshot(), null);
  audio.receive(host, offer);
  audio.receive(host, state({...track, status: 'buffering'}));
  assert.equal(audio.getSnapshot()?.status, 'buffering');
  assert.equal(audio.getHeaderSnapshot(), audio.getSnapshot());
});

test('an old cancellation cannot dismiss the new source prompt', () => {
  const audio = new ShellAudio();
  audio.receive(host, state({mediaId: 'new', status: 'approval'}));
  audio.receive(host, state({mediaId: 'old', status: 'retired'}));
  assert.equal(audio.getHeaderSnapshot()?.mediaId, 'new');
  audio.clear(host);
  assert.equal(audio.getHeaderSnapshot(), null);
  assert.equal(audio.getSnapshot(), null);
});

test('Home targets the originating card and reflects native progress, pause and resume', () => {
  const audio = new ShellAudio();
  const statuses: (string | undefined)[] = [];
  const unsubscribe = audio.subscribe(() => statuses.push(audio.getSnapshot()?.status));
  audio.receive(host, state(track));
  assert.equal(audio.getSnapshot()?.sessionId, 'card');
  assert.equal(audio.getSnapshot()?.progress, 0.25);
  audio.receive(host, state({...track, status: 'paused'}));
  assert.equal(audio.getSnapshot()?.playing, false);
  audio.receive(host, state({...track, status: 'buffering', duration: 0}));
  assert.equal(audio.getSnapshot()?.playing, true);
  assert.equal(audio.getSnapshot()?.progress, 0);
  audio.receive(host, state({...track, status: 'stopped', position: 101}));
  assert.equal(audio.getSnapshot()?.progress, 1);
  assert.equal(audio.getSnapshot()?.playing, false);
  audio.receive(host, state({mediaId: track.mediaId, status: 'retired'}));
  assert.equal(audio.getSnapshot(), null);
  unsubscribe();
  audio.receive(host, state(track));
  assert.deepEqual(statuses, ['playing', 'paused', 'buffering', 'stopped', undefined]);
});

test('old renderer, stale episode and detached binding cannot clear replacement controls', () => {
  const audio = new ShellAudio();
  const next = {readyGeneration: () => 'new'};
  audio.receive(host, state(track));
  audio.receive(next, {...state({...track, mediaId: 'next'}), generation: 'new'});
  audio.receive(host, {...state(track), generation: 'stale'});
  audio.receive(next, {...state({mediaId: track.mediaId, status: 'retired'}), generation: 'new'});
  audio.clear(host);
  assert.equal(audio.getSnapshot()?.mediaId, 'next');
  audio.clear(next);
  assert.equal(audio.getSnapshot(), null);
});

test('revocation clears controls and missing metadata uses the source without fetching artwork', () => {
  const audio = new ShellAudio();
  let revoked = false;
  const owner = {readyGeneration() { if (revoked) throw new Error('revoked'); return 'live'; }};
  audio.receive(owner, state({...track, title: ' ', artist: ''}));
  assert.equal(audio.getSnapshot()?.title, track.host);
  assert.equal(audio.getSnapshot()?.artist, track.host);
  assert.equal(audioInitials(track.artist), 'NS');
  revoked = true;
  audio.receive(owner, state(track));
  assert.equal(audio.getSnapshot(), null);
});

test('video approval belongs to the foreground header and never enables Home audio', () => {
  const audio = new ShellAudio();
  audio.receive(host, state({mediaId: 'film', status: 'approval', kind: 'video'}));
  assert.deepEqual(audio.getHeaderSnapshot(), {mediaId:'film', sessionId:'card', status:'approval', kind:'video'});
  assert.equal(audio.getSnapshot(), null);
  audio.receive(host, state({mediaId:'film', status:'retired'}));
  assert.equal(audio.getHeaderSnapshot(), null);
});

test('native rate, seekability and sleep are scoped to the current track', () => {
  const audio = new ShellAudio();
  audio.receive(host, state({...track, speed:1.5, sleep:'end', seekable:true}));
  assert.equal(audio.getSnapshot()?.speed, 1.5);
  assert.equal(audio.getSnapshot()?.sleep, 'end');
  audio.receive(host, state({...track, sleep:'chapter', chapterAvailable:true}));
  assert.equal(audio.getSnapshot()?.chapterAvailable, true);
  assert.equal(audio.getSnapshot()?.sleep, 'chapter');
  audio.receive(host, state({...track, mediaId:'second', speed:1, sleep:'off', seekable:false}));
  assert.equal(audio.getSnapshot()?.chapterAvailable, undefined);
  assert.equal(audio.getSnapshot()?.speed, 1);
  assert.equal(audio.getSnapshot()?.sleep, 'off');
  assert.equal(audio.getSnapshot()?.seekable, false);
});
