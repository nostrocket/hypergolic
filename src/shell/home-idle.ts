import type {ShellAudio} from './shell-audio.ts';
import type {WorkspaceViews} from './workspace-views.ts';
import type {NotifyBroker} from '../presentation/notify-broker.ts';

interface HomeIdleSources {
  views: Pick<WorkspaceViews, 'getSnapshot' | 'subscribe'>;
  audio: Pick<ShellAudio, 'getHeaderSnapshot' | 'subscribe'>;
  notify?: Pick<NotifyBroker, 'getSnapshot' | 'subscribe'>;
}

/** Observe mounted views even when Home covers them. A saved card alone has no running guest. */
export function watchHomeIdle({views, audio, notify}: HomeIdleSources, publish: (eligible: boolean) => void) {
  let eligible = false;
  const refresh = () => {
    const notices = notify?.getSnapshot();
    const next = views.getSnapshot().size === 0 && audio.getHeaderSnapshot() === null &&
      !notices?.review && !notices?.toast && !notices?.cards.length && !notices?.attributedBadges.length;
    if (eligible === next) return;
    eligible = next;
    publish(next);
  };
  const releaseViews = views.subscribe(refresh);
  const releaseAudio = audio.subscribe(refresh);
  const releaseNotify = notify?.subscribe(refresh);
  refresh();
  return () => {
    releaseViews();
    releaseAudio();
    releaseNotify?.();
    if (eligible) publish(false);
  };
}
