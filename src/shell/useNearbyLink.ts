import {useEffect, useState} from 'react';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';

/** The live native link: null until the first read, so screens never flash "Not connected". */
export function useNearbyLink() {
  const [link, setLink] = useState<NeighborLinkState | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  useEffect(() => {
    let live = true;
    const observe = (next: NeighborLinkState) => { if (live) { setLink(next); setUnreadable(false); } };
    const stop = neighborLink.observeState(observe);
    void neighborLink.status().then(observe).catch(() => { if (live) setUnreadable(true); });
    return () => { live = false; stop(); };
  }, []);
  return {link, unreadable};
}
