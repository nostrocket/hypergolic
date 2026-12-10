import { useCallback, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, Keyboard, type ViewInstance } from 'react-native';
import type { OverviewHandle } from './Overview';
import { homeVisible } from './pins';
import type { NappletDescriptor, Workspace } from './workspace';

interface Availability {
  blocked: boolean; fullscreen: boolean; dragging: boolean;
  busy: Readonly<{ current: boolean }>;
  closeChecks: { isPending(): boolean };
}

type Selection = { source: 'card' | 'title'; session: NappletDescriptor };

export function useWorkspaceMenu(workspace: Workspace, overview: RefObject<OverviewHandle | null>, availability: Availability) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const anchor = useRef<ViewInstance>(null);
  const isCard = selection?.source === 'card';
  const inOverview = workspace.overview && !homeVisible(workspace);
  const surfaceMatches = isCard ? inOverview : !workspace.overview && selection?.session.id === workspace.focusedId;
  const session = selection && surfaceMatches && !availability.fullscreen && !availability.blocked
    && workspace.sessions.includes(selection.session) ? selection.session : undefined;
  if (selection && !session) setSelection(null);

  const dismiss = useCallback(() => {
    setSelection(null);
    requestAnimationFrame(() => {
      if (isCard && session) { overview.current?.focusCard(session.id); return; }
      anchor.current?.focus();
      if (anchor.current) AccessibilityInfo.sendAccessibilityEvent(anchor.current, 'focus');
    });
  }, [isCard, overview, session]);

  function show(id: string | null, source: Selection['source']) {
    if (availability.blocked || availability.fullscreen || availability.busy.current || availability.dragging || availability.closeChecks.isPending()) return;
    const target = workspace.sessions.find(item => item.id === id);
    if (!target) return;
    Keyboard.dismiss();
    setSelection({source, session: target});
  }
  return { session: isCard ? undefined : session, cardSession: isCard ? session : undefined, visible: session !== undefined, anchor, dismiss, clear: () => setSelection(null),
    open: () => { if (!workspace.overview) show(workspace.focusedId, 'title'); },
    openCard: (id: string) => { if (inOverview) show(id, 'card'); },
  };
}
