import { randomUUID } from 'expo-crypto';
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { RuntimeOwner } from '../runtime/runtime-owner';
import { BackgroundWork, RepeatedAsk } from './background-work';
import type { ShellAudio } from './shell-audio';
import type { NappletDescriptor, Workspace } from './workspace';
import { WorkspaceViews, type IdleWork } from './workspace-views';

type Options = {
  runtime: RuntimeOwner | null; audio: ShellAudio;
  pendingApprovals?: ReadonlySet<string>; canCloseWithoutWarning?: (id: string) => boolean;
};

export function useWorkspaceViews(workspace: Workspace, managedViews: WorkspaceViews | undefined,
  {runtime, audio, pendingApprovals, canCloseWithoutWarning}: Options) {
  const [localViews] = useState(() => new WorkspaceViews(workspace));
  const [background] = useState(() => new BackgroundWork(randomUUID));
  const views = managedViews ?? localViews;
  const {focusedId, overview, home} = workspace;
  useLayoutEffect(() => {
    if (!managedViews) localViews.update(workspace);
  }, [localViews, managedViews, workspace]);
  useLayoutEffect(() => {
    const safe = (session: NappletDescriptor) => {
      try {
        return !pendingApprovals?.has(session.id) && (canCloseWithoutWarning?.(session.id) ?? true);
      } catch {
        return false;
      }
    };
    const idle = (session: NappletDescriptor, release: boolean): IdleWork | null => {
      if (!runtime || !safe(session) || audio.getHeaderSnapshot()?.sessionId === session.id) return null;
      if (background.stopped(session.id)) return 'empty';
      const answer = background.answer(session.id);
      const state = runtime.idle(session, answer, release);
      if (state !== 'answered') return state;
      return answer && answer.state !== 'dirty' ? answer.state : null;
    };
    return views.bind({
      canSuspend: session => safe(session) && runtime?.canSuspend(session) === true,
      trySuspend: session => safe(session) && runtime?.trySuspend(session) === true,
      idle: session => idle(session, false),
      release: session => idle(session, true) !== null,
    });
  }, [views, runtime, audio, background, pendingApprovals, canCloseWithoutWarning]);
  useEffect(() => {
    const subscription = AppState.addEventListener('memoryWarning', () => views.trimBackground());
    return () => subscription.remove();
  }, [views]);
  useEffect(() => {
    // Ask at each change of screen, so an answer is ready before a new card needs the room.
    const foreground = () => AppState.currentState === 'active';
    const asking = new RepeatedAsk(
      () => { if (foreground()) background.follow(views.getSnapshot(), focusedId); },
      () => foreground() && !overview && !home && focusedId !== null && !views.getSnapshot().has(focusedId));
    asking.run();
    const stopViews = views.subscribe(asking.run);
    const subscription = AppState.addEventListener('change', asking.run);
    return () => { asking.stop(); stopViews(); subscription.remove(); };
  }, [background, views, focusedId, overview, home]);
  useEffect(() => background.subscribe(() => views.retry()), [background, views]);
  const idleChecks = useSyncExternalStore(background.subscribe, background.getSnapshot);
  return {views, background, idleChecks};
}
