import {useEffect, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';
import type {IdentityTransition} from '../security/identity-transition';
import {asFailure, classifyLinkDetail, connectionLine, failure, searchTimeoutMs, type Directory, type Failure, type LinkMode} from './nearby-model';
import {openConnection, runSystemFix} from './nearby-link';
import {CodeCheck, otherPhone} from './NearbyInvite';
import {Button, Group, Heading, Notice, Row} from './NearbyUi';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

export function StatusCard({title, line, on, testID}: {title: string; line: string; on: boolean; testID?: string}) {
  const {styles} = useShellStyles(createStyles);
  return <View testID={testID} style={styles.card} accessible accessibilityLabel={`${title}. ${line}`}>
    <View style={styles.titleRow}>
      <View style={[styles.dot, on && styles.dotOn]} />
      <Text style={styles.title}>{title}</Text>
    </View>
    <Text accessibilityLiveRegion="polite" style={styles.line}>{line}</Text>
  </View>;
}

/** How phones connect: the manual connections that need no invitation. */
export function ConnectPage({directory, link, fips, open}: {
  directory: Directory | null; link: NeighborLinkState | null; fips: boolean; open(mode: LinkMode): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const connected = link?.phase === 'connected';
  return <>
    <StatusCard testID="nearby-connect-status" title={connected ? 'Connected' : 'Not connected'}
      line={connectionLine(link, directory?.peers ?? [])} on={connected} />
    <Heading>Connect without inviting</Heading>
    <Group>
      <Row testID="nearby-direct-bluetooth" title="Direct Bluetooth" detail="Pair with one phone in range" onPress={() => open('bluetooth')} />
      {fips && <Row testID="nearby-fips" title="FIPS over Bluetooth" detail="Find phones on the FIPS mesh" onPress={() => open('fips')} />}
    </Group>
    <Text style={styles.footer}>Invites connect over Bluetooth on their own. Use these when you want to connect without inviting anyone.</Text>
  </>;
}

/** Searching for one phone. Leaving the page ends a search that has not connected. */
export function SearchPage({mode, transition, directory, link}: {
  mode: LinkMode; transition: IdentityTransition; directory: Directory | null; link: NeighborLinkState | null;
}) {
  const {styles} = useShellStyles(createStyles);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [quiet, setQuiet] = useState(false);
  const phase = useRef(link?.phase);
  phase.current = link?.phase;
  async function start() {
    setProblem(null);
    try { await openConnection(transition, mode); }
    catch (reason) { setProblem(asFailure(reason, failure('Couldn’t start searching.', 'retry'))); }
  }
  useEffect(() => {
    void start();
    return () => { if (phase.current && phase.current !== 'connected') void neighborLink.close().catch(() => {}); };
    // The search starts once for each page; `start` reads only props that stay fixed for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);
  const searching = link?.phase === 'inviting' || link?.phase === 'connecting';
  useEffect(() => {
    setQuiet(false);
    if (link?.phase !== 'inviting') return;
    const timer = setTimeout(() => setQuiet(true), searchTimeoutMs);
    return () => clearTimeout(timer);
  }, [link?.phase]);
  const ended = link?.phase === 'idle' ? classifyLinkDetail(link.detail) : null;
  function fix(value: Failure) {
    if (value.fix === 'retry') void start();
    else runSystemFix(value.fix);
  }
  return <>
    <StatusCard testID="nearby-search-status" title={link?.phase === 'connected' ? 'Connected' : searching ? 'Searching…' : 'Not connected'}
      line={connectionLine(link, directory?.peers ?? [])} on={link?.phase === 'connected'} />
    <Notice problem={problem ?? ended} fix={fix} />
    {link?.phase === 'confirm' && !!link.code && <CodeCheck link={link} who={otherPhone(directory, link.peerKey)}
      onDiffer={() => void neighborLink.closeSession(link.session).catch(() => {})}
      onFail={() => setProblem(failure('The connection changed. Try again.', 'retry'))} />}
    {searching && <>
      {!!link?.detail && <Text accessibilityLiveRegion="polite" style={styles.line}>{link.detail}</Text>}
      {quiet && <Text accessibilityLiveRegion="polite" testID="nearby-search-quiet" style={styles.line}>
        Nothing yet. Ask them to open Nearby, or use a QR code.
      </Text>}
    </>}
    {(searching || link?.phase === 'confirm') && <Button testID="neighbor-close" label="Stop searching" onPress={() => void neighborLink.close()} />}
    {link?.phase === 'connected' && <Button testID="neighbor-disconnect" label="Disconnect" onPress={() => void neighborLink.close()} />}
  </>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  card: {borderRadius: 8, backgroundColor: c.surface, padding: 16, gap: 6},
  titleRow: {flexDirection: 'row', alignItems: 'center', gap: 10},
  dot: {width: 10, height: 10, borderRadius: 5, backgroundColor: c.border},
  dotOn: {backgroundColor: c.accessSupported},
  title: {fontFamily: f.strong, color: c.text, fontSize: 20},
  line: {fontFamily: f.body, color: c.muted, fontSize: 15, lineHeight: 21},
  footer: {fontFamily: f.body, color: c.muted, fontSize: 14, lineHeight: 20, marginTop: 4},
});
