import {requireOptionalNativeModule} from 'expo';
import {useContext, useLayoutEffect} from 'react';
import {Platform} from 'react-native';
import {OwnerContext} from './IdentityOwnerContext';
import {ShellAudioContext} from './ShellAudioContext';
import {watchHomeIdle} from './home-idle';
import type {WorkspaceViews} from './workspace-views';

type Host = {setHomeIdleEligible?(enabled: boolean): Promise<void>};
const host = Platform.OS === 'android' ? requireOptionalNativeModule<Host>('HypergolicNappletHost') : null;

export function idleHomeViews(views: WorkspaceViews, approvals: ReadonlySet<string> | undefined,
  ...busy: (boolean | undefined)[]) {
  if (!host?.setHomeIdleEligible || approvals?.size || busy.some(Boolean)) return;
  return views;
}

async function setEligible(enabled: boolean) {
  try { await host?.setHomeIdleEligible?.(enabled); }
  catch { /* The optional scheduler defaults to normal frame dispatch. */ }
}

/** Request slower frames only on an unobscured, inactive Home. Native input and draws reset the quiet period. */
export function AndroidHomeIdle({views, ready, covered}: {
  views: WorkspaceViews; ready: boolean; covered: boolean;
}) {
  const audio = useContext(ShellAudioContext);
  const notify = useContext(OwnerContext)?.notify;
  useLayoutEffect(() => {
    if (!audio || !ready || covered) return;
    // Home already follows AppState. The native window owns focus and input.
    return watchHomeIdle({views, audio, notify}, setEligible);
  }, [audio, notify, views, ready, covered]);
  return null;
}
