import assert from 'node:assert/strict';
import test from 'node:test';
import type {NotifySnapshot} from '../presentation/notify-broker.ts';
import {bundledUXDescriptor} from './fixtures.ts';
import {watchHomeIdle} from './home-idle.ts';
import {showHome} from './pins.ts';
import {ShellAudio, type ShellAudioEvent} from './shell-audio.ts';
import {WorkspaceViews} from './workspace-views.ts';
import {emptyWorkspace, openNapplet} from './workspace.ts';

const opened = openNapplet(emptyWorkspace(), bundledUXDescriptor(1));
const home = showHome(opened);

test('a saved card is idle until mounted, and returning Home keeps the covered guest at full speed', () => {
  const views = new WorkspaceViews(home);
  const published: boolean[] = [];
  const stop = watchHomeIdle({views, audio: new ShellAudio()}, value => published.push(value));
  assert.deepEqual(published, [true]);
  views.update(opened);
  views.update(home);
  assert.deepEqual(published, [true, false]);
  views.update(emptyWorkspace());
  stop();
  views.update(opened);
  views.update(emptyWorkspace());
  assert.deepEqual(published, [true, false, true, false]);
});

test('a guest already mounted behind Home blocks eligibility even before the first notification', () => {
  const views = new WorkspaceViews(opened);
  views.update(home);
  const published: boolean[] = [];
  const stop = watchHomeIdle({views, audio: new ShellAudio()}, value => published.push(value));
  assert.deepEqual(published, []);
  views.update(emptyWorkspace());
  stop();
  assert.deepEqual(published, [true, false]);
});

test('a pending media prompt, playback, and pause block idle without sending per-tick events', () => {
  const audio = new ShellAudio();
  const host = {readyGeneration: () => 'live'};
  const receive = (data: ShellAudioEvent['audio']) =>
    audio.receive(host, {type:'shell-audio', sessionId:'guest', generation:'live', audio:data});
  const published: boolean[] = [];
  const stop = watchHomeIdle({views: new WorkspaceViews(home), audio}, value => published.push(value));
  const track = {mediaId:'episode', title:'Episode', artist:'Guest', host:'example.org', position:0, duration:150};
  receive({mediaId:'episode', status:'approval'});
  assert.equal(audio.getSnapshot(), null);
  assert.deepEqual(published, [true, false]);
  receive({...track, status:'buffering'});
  receive({...track, status:'playing'});
  receive({...track, status:'paused', position:10});
  assert.deepEqual(published, [true, false]);
  audio.clear(host);
  stop();
  receive({mediaId:'episode', status:'approval'});
  audio.clear(host);
  assert.deepEqual(published, [true, false, true, false]);
});

test('a notification overlay blocks idle independently of resident views and releases its listener', () => {
  const listeners = new Set<() => void>();
  const clear: NotifySnapshot = {toast:null, review:null, cards:[], badges:{}, attributedBadges:[]};
  let snapshot = clear;
  const notify = {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const {publisher, appId, version} = bundledUXDescriptor(1);
  const origin = {publisher, appId, version, generation:'live', sessionId:'guest', epoch:1, user:'test',
    instanceId:'guest', fixture:'ux-lab', domains:[]};
  const views = new WorkspaceViews(home);
  const published: boolean[] = [];
  const stop = watchHomeIdle({views, audio: new ShellAudio(), notify}, value => published.push(value));
  snapshot = {...clear, review:{id:'review', channel:'test', label:'Messages', origin}};
  listeners.forEach(listener => listener());
  assert.deepEqual(published, [true, false]);
  views.update(opened);
  snapshot = clear;
  listeners.forEach(listener => listener());
  assert.deepEqual(published, [true, false]);
  views.update(emptyWorkspace());
  stop();
  assert.equal(listeners.size, 0);
  assert.deepEqual(published, [true, false, true, false]);
});
