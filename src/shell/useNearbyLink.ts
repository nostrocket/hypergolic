import {useEffect, useState} from 'react';
import {observeNearbyLink, type NearbyLink} from './nearby-model';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';

/** The live native link: null until the first read, so screens never flash "Not connected". */
export function useNearbyLink() {
  const [link, setLink] = useState<NearbyLink | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  useEffect(() => {
    let live = true;
    const observe = (next: NeighborLinkState) => { if (live) { setLink(previous => observeNearbyLink(previous, next)); setUnreadable(false); } };
    let receivedEvent = false;
    const stop = neighborLink.observeState(next => { receivedEvent = true; observe(next); });
    void neighborLink.status().then(next => { if (!receivedEvent) observe(next); }).catch(() => {
      if (live && !receivedEvent) setUnreadable(true);
    });
    return () => { live = false; stop(); };
  }, []);
  return {link, unreadable};
}
