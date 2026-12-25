import assert from 'node:assert/strict';
import test from 'node:test';
import {open} from '../../tests/review-screens/harness.mts';
import {bundledUXDescriptor} from './fixtures.ts';
import {WorkspaceViews, type IdleWork} from './workspace-views.ts';
import {emptyWorkspace, focusNapplet, openNapplet, showOverview} from './workspace.ts';

async function reload(t: Parameters<typeof open>[0], work: IdleWork) {
  let workspace = emptyWorkspace();
  const views = new WorkspaceViews(workspace);
  views.bind({canSuspend: () => false, trySuspend: () => false, idle: () => work, release: () => true});
  for (let number = 1; number <= 9; ++number) views.update(workspace = openNapplet(workspace, bundledUXDescriptor(number)));
  const first = workspace.sessions[0];
  const screen = await open(t, 'ReloadNotice', {workspace, views, hidden: false});
  assert.equal(screen.text(), '');
  workspace = focusNapplet(workspace, first.id);
  await screen.act(() => views.update(workspace));
  await screen.update({workspace, views, hidden: false});
  return {screen, workspace, views, title: first.title};
}

test('returning to an unloaded napplet says it was reloaded and may have lost work', async t => {
  const {screen, workspace, views, title} = await reload(t, 'unknown');
  const message = `${title} was reloaded to free up memory. Unsaved changes may have been lost.`;
  assert.equal(screen.text(), message + '\nDismiss');
  await screen.update({workspace: showOverview(workspace), views, hidden: false});
  assert.equal(screen.text(), '');
  await screen.update({workspace, views, hidden: false});
  await screen.press('Dismiss reload message');
  assert.equal(screen.text(), '');
});

test('a napplet that said its work was saved gets no warning about lost changes', async t => {
  const {screen, title} = await reload(t, 'clean');
  assert.equal(screen.text(), `${title} was reloaded to free up memory.\nDismiss`);
});
