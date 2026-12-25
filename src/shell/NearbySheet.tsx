import {useEffect, useLayoutEffect, useState} from 'react';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';
import type {IdentityTransition} from '../security/identity-transition';
import {nearbyAttempt, type NearbyAttempt} from './nearby-attempt';
import {openConnection, runSystemFix} from './nearby-link';
import {asFailure, classifyLinkDetail, failure, otherPhone, searchTimeoutMs, transportName,
  type Directory, type Failure, type LinkMode, type NearbyLink} from './nearby-model';
import {StatusCard} from './NearbyConnect';
import {CodeCheck} from './NearbyInvite';
import {Button, Heading, Notice, Sheet} from './NearbyUi';
import {useNearbyDirectory, type NearbyDirectory} from './useNearbyDirectory';
import {useNearbyLink} from './useNearbyLink';

type Props = {transition: IdentityTransition; current(): boolean; dismiss(): void};
type Search = {attempt: NearbyAttempt; initial: NeighborLinkState};

export function NearbySheet({transition, current, dismiss}: Props) {
  const dir = useNearbyDirectory(transition);
  const {link, unreadable} = useNearbyLink();
  const {directory, problem} = dir.state;
  const [retry, setRetry] = useState(0);
  return <Sheet label="Nearby" visible onClose={dismiss}>
    <Heading>Nearby</Heading>
    {problem ? <Notice problem={problem} fix={dir.again} />
      : unreadable ? <StatusCard title="Can’t check Bluetooth" line="Close Nearby and try again." on={false} />
      : !directory || !link ? <StatusCard title="Checking Nearby…" line="Checking this phone’s settings." on={false} />
      : !directory.proximityAvailable || !directory.nearbyEnabled ? <NearbyOff dir={dir} current={current} />
      : <SearchPhone key={retry} transition={transition} directory={directory} link={link}
          current={current} dismiss={dismiss} retry={() => setRetry(value => value + 1)} />}
    <Button label="Close" kind="text" onPress={dismiss} />
  </Sheet>;
}

function NearbyOff({dir, current}: {dir: NearbyDirectory; current(): boolean}) {
  if (!dir.state.directory?.proximityAvailable) return <StatusCard title="Nearby is unavailable"
    line={neighborLink.proximity() === 'older-android' ? 'Nearby needs Android 12 or later.' : 'This phone needs Bluetooth Low Energy.'} on={false} />;
  const enable = () => {
    if (current()) void dir.act((catalog, owner) => catalog.setNearbyEnabled(owner, true));
  };
  return <>
    <StatusCard title="Nearby is off" line="Turn it on to look for a phone over Bluetooth." on={false} />
    <Button label="Turn on Nearby" kind="primary" disabled={dir.state.busy} onPress={enable} />
  </>;
}

/** Mounted only by a trusted header press after reading this account's Nearby preference. */
type Pairing = Props & {directory: Directory; link: NearbyLink; retry(): void};

function useSearch({current, transition, dismiss, directory, link}: Pairing) {
  const [mode] = useState<LinkMode>(() => neighborLink.supportsFips() ? 'fips' : 'bluetooth');
  const [search, setSearch] = useState<Search | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  useLayoutEffect(() => {
    const attempt = nearbyAttempt(current, neighborLink.closeSession, dismiss);
    if (attempt.isCurrent()) void openConnection(transition, mode, attempt.signal, attempt).then(initial => {
      if (initial && attempt.isCurrent()) setSearch({attempt, initial});
    }, error => {
      if (attempt.isCurrent()) setProblem(asFailure(error, failure('Couldn’t start searching.', 'retry')));
    });
    return attempt.cancel;
  }, [current, mode, transition, dismiss]);
  useLayoutEffect(() => { search?.attempt.finish(directory, link); }, [directory, link, search]);
  return {mode, search, problem, setProblem};
}

function SearchPhone(props: Pairing) {
  const {current, dismiss, directory, link, retry} = props;
  const {mode, search, problem, setProblem} = useSearch(props);
  async function endLink(session: string) {
    if (!current()) return;
    try {
      await neighborLink.closeSession(session);
      dismiss();
    } catch { setProblem(failure('Couldn’t end the link.', 'retry')); }
  }
  const ended = search && link.phase === 'idle' && link.endedSession === search.initial.session;
  const issue = problem ?? (ended ? classifyLinkDetail(link.detail) ?? failure('The connection ended.', 'retry') : null);
  if (issue) return <Notice problem={issue} fix={value => value.fix === 'retry' ? retry() : runSystemFix(value.fix)} />;
  if (!search || link.phase === 'idle') return <StatusCard title="Starting Nearby…" line={transportName(mode)} on={false} />;
  const transport = transportName(link.transport);
  if (!search.attempt.owns(link.session)) return <>
    <StatusCard title={link.phase === 'connected' ? 'Already connected' : 'A connection is open'}
      line={otherPhone(directory, link.peerKey) + ' · ' + transport} on={link.phase === 'connected'} />
    <Button label="End link" onPress={() => void endLink(link.session)} />
  </>;
  function fail() {
    search?.attempt.cancel();
    setProblem(failure('Couldn’t confirm the code.', 'retry'));
  }
  return <PairingProgress directory={directory} link={link} dismiss={dismiss} retry={retry} fail={fail} />;
}

function PairingProgress({directory, link, dismiss, retry, fail}:
  Pick<Pairing, 'directory' | 'link' | 'dismiss' | 'retry'> & {fail(): void}) {
  const transport = transportName(link.transport);
  const comparing = link.phase === 'confirm' && /^\d{6}$/.test(link.code);
  const connected = link.phase === 'connected';
  return <>
    <StatusCard testID="nearby-search-status" title={connected ? 'Finishing connection…' : comparing ? 'Compare codes' : 'Searching…'}
      line={transport} on={connected} />
    {comparing ? <CodeCheck link={link} who={otherPhone(directory, link.peerKey)} onDiffer={dismiss}
      onFail={fail} />
      : <SearchTimeout key={String(connected)} connected={connected} retry={retry} session={link.session} />}
    <Button testID="neighbor-close" label={connected ? 'End link' : 'Stop searching'} onPress={dismiss} />
  </>;
}

function SearchTimeout({connected, retry, session}: {connected: boolean; retry(): void; session: string}) {
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setQuiet(true), searchTimeoutMs);
    return () => clearTimeout(timer);
  }, []);
  if (!quiet) return null;
  const message = connected ? 'The local route isn’t ready yet.' : 'No phone yet. Ask them to open Nearby too.';
  return <Notice problem={failure(message, 'retry')} fix={() => void neighborLink.closeSession(session).then(retry, retry)} />;
}
