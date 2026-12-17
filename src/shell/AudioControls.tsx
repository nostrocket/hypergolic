import {useContext, useState, useSyncExternalStore} from 'react';
import {Alert, ScrollView, StyleSheet, Text, View} from 'react-native';
import {requireNativeModule} from 'expo';
import {Image} from 'expo-image';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {outlineIconUri} from './access-icon';
import {audioInitials, ShellAudio, type AudioAction, type ShellTrack} from './shell-audio';
import {ShellModal} from './ShellModal';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';
import {ShellAudioContext} from './ShellAudioContext';

const empty = new ShellAudio();
const icons = {
  video: 'M3 5h12v14H3z M15 10l6-4v12l-6-4z',
  speaker: 'M3 9h4l5-4v14l-5-4H3z M15.5 9a4.5 4.5 0 0 1 0 6 M18.5 6a8.5 8.5 0 0 1 0 12',
  play: 'M7 4l12 8-12 8z',
  pause: 'M8 5v14 M16 5v14',
  stop: 'M6 6l12 12 M6 18L18 6',
};

function AudioIcon({name, color}: {name: keyof typeof icons; color: string}) {
  return <Image accessible={false} source={{uri: outlineIconUri(icons[name], color)}} style={iconStyle.icon} />;
}
const iconStyle = StyleSheet.create({icon: {width: 23, height: 23}});

interface AudioPort {controlAudio(generation: string, mediaId: string, action: AudioAction): Promise<void>}
async function send(track: ShellTrack, action: AudioAction) {
  try {
    await requireNativeModule<AudioPort>('HypergolicNappletHost').controlAudio(track.generation, track.mediaId, action);
  } catch {
    Alert.alert('Audio controls unavailable', 'Open the playing napplet to control playback.');
  }
}

function useTrack() {
  const audio = useContext(ShellAudioContext) ?? empty;
  return useSyncExternalStore(audio.subscribe, audio.getSnapshot);
}

type ControlsProps = {disabled: boolean; onOpen(id: string): void};
function Player({track, disabled, onOpen}: ControlsProps & {track: ShellTrack}) {
  const {styles, colors} = useShellStyles(createStyles);
  const action = track.playing ? 'pause' : 'play';
  const detail = track.download !== undefined && track.download >= 0 ? `Downloading ${track.download}%`
    : track.status === 'buffering' ? 'Buffering…' : track.saved ? 'Saved offline' : track.artist;
  return <View style={styles.player}>
    <View style={styles.row}>
      <ShellPressable accessibilityRole="button" accessibilityLabel={`Return to ${track.title}, ${track.artist}`}
        testID="audio-return" disabled={disabled} onPress={() => onOpen(track.sessionId)} style={styles.track}>
        <View style={styles.art}><Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={styles.initials}>{audioInitials(track.artist)}</Text></View>
        <View style={styles.names}>
          <Text numberOfLines={1} style={styles.title}>{track.title}</Text>
          <Text numberOfLines={1} style={styles.detail}>{detail}</Text>
        </View>
      </ShellPressable>
      <ShellPressable testID="audio-toggle" accessibilityRole="button" accessibilityLabel={track.playing ? 'Pause audio' : 'Play audio'}
        disabled={disabled} onPress={() => void send(track, action)} style={styles.button}>
        <AudioIcon name={action} color={colors.text} />
      </ShellPressable>
      <ShellPressable testID="audio-stop" accessibilityRole="button" accessibilityLabel="Stop audio" disabled={disabled}
        onPress={() => void send(track, 'stop')} style={styles.button}>
        <AudioIcon name="stop" color={colors.muted} />
      </ShellPressable>
    </View>
    {track.duration > 0 && <View style={styles.trackLine} accessible accessibilityRole="progressbar"
      accessibilityLabel="Playback progress" accessibilityValue={{min: 0, max: 100, now: Math.round(track.progress * 100)}}>
      <View style={[styles.progress, {width: `${track.progress * 100}%`}]} />
    </View>}
  </View>;
}

export function HomePlayer(props: ControlsProps) {
  const {styles} = useShellStyles(createStyles);
  const track = useTrack();
  return track && <View testID="home-audio" style={styles.dock}><Player track={track} {...props} /></View>;
}

const rates = [1, 1.25, 1.5, 2] as const;
const timers = [['off', 'Off'], ['15', '15 min'], ['30', '30 min'], ['60', '1 hour'], ['end', 'End of episode']] as const;

function ListeningControls({track}: {track: ShellTrack}) {
  const {styles} = useShellStyles(createStyles);
  function choice(action: AudioAction, label: string, selected?: boolean) {
    return <ShellPressable key={action} accessibilityRole="button" accessibilityState={{selected}}
      style={[styles.choice, selected && styles.active]} onPress={() => void send(track, action)}>
      <Text style={selected ? styles.done : styles.detail}>{label}</Text>
    </ShellPressable>;
  }
  if (track.duration <= 0) return null;
  return <>
    {track.saved && <ShellPressable accessibilityRole="button" style={styles.choice}
      onPress={() => Alert.alert('Remove offline audio?', 'This stops playback. Bookmarks and listening progress stay in the napplet.', [
        {text: 'Cancel', style: 'cancel'},
        {text: 'Remove', style: 'destructive', onPress: () => void send(track, 'remove-offline')},
      ])}><Text style={styles.detail}>Remove offline audio</Text></ShellPressable>}
    {track.seekable && <View style={styles.wrap}>
      {choice('rewind', 'Back 15 s')}{choice('forward', 'Forward 15 s')}
    </View>}
    <Text accessibilityRole="header" style={styles.title}>Playback speed</Text>
    <View style={styles.wrap}>{rates.map(rate => choice(`rate-${rate}`, `${rate}×`, track.speed === rate))}</View>
    {track.status !== 'stopped' && <>
      <Text accessibilityRole="header" style={styles.title}>Sleep timer</Text>
      <View style={styles.wrap}>
        {timers.map(([key, label]) => choice(`sleep-${key}`, label, track.sleep === key))}
        {(track.chapterAvailable || track.sleep === 'chapter') &&
          choice('sleep-chapter', 'End of chapter', track.sleep === 'chapter')}
      </View>
    </>}
  </>;
}

function Speaker({track, disabled, onOpen}: ControlsProps & {track: ShellTrack}) {
  const [expanded, setExpanded] = useState(false);
  const {styles, colors} = useShellStyles(createStyles);
  const insets = useSafeAreaInsets();
  function dismiss() { setExpanded(false); }
  return <>
    <ShellPressable testID="shell-speaker" accessibilityRole="button" accessibilityLabel="Audio controls"
      accessibilityValue={{text: `${track.title}, ${track.status}`}} disabled={disabled}
      onPress={() => setExpanded(true)} style={styles.button}>
      <View style={[styles.badge, track.playing && styles.active]}>
        <AudioIcon name="speaker" color={track.playing ? colors.accent : colors.muted} />
      </View>
    </ShellPressable>
    {expanded && !disabled && <ShellModal transparent animationType="fade" onRequestClose={dismiss}>
      <View style={styles.overlay} onAccessibilityEscape={dismiss}>
        <ShellPressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Dismiss audio controls" onPress={dismiss} />
        <ScrollView style={styles.sheet} contentContainerStyle={[styles.sheetContent, {paddingBottom: insets.bottom + 16}]}>
          <View style={styles.row}>
            <Text style={styles.heading} accessibilityRole="header">Audio</Text>
            <ShellPressable accessibilityRole="button" onPress={dismiss} style={styles.button}><Text style={styles.done}>Done</Text></ShellPressable>
          </View>
          <Player track={track} disabled={disabled} onOpen={id => { dismiss(); onOpen(id); }} />
          <Text style={styles.detail}>{track.host}</Text>
          <ListeningControls track={track} />
        </ScrollView>
      </View>
    </ShellModal>}
  </>;
}

function ApprovalIndicator({video}: {video: boolean}) {
  const {styles, colors} = useShellStyles(createStyles);
  return <View testID={video ? 'video-approval-camera' : 'audio-approval-speaker'} style={styles.indicator}
    accessible={false}>
    <View style={[styles.badge, styles.active]}><AudioIcon name={video ? 'video' : 'speaker'} color={colors.accent} /></View>
  </View>;
}

export function AudioButton({hidden, disabled, onOpen, focusedId}: {hidden: boolean; disabled: boolean; onOpen?: (id: string) => void; focusedId?: string}) {
  const audio = useContext(ShellAudioContext) ?? empty;
  const track = useSyncExternalStore(audio.subscribe, audio.getHeaderSnapshot);
  if (!track || hidden || !onOpen) return null;
  if (track.status === 'approval') return track.sessionId === focusedId ? <ApprovalIndicator video={track.kind === 'video'} /> : null;
  return <Speaker key={track.mediaId} track={track} disabled={disabled} onOpen={onOpen} />;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  wrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  choice: {alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, borderRadius: 14, backgroundColor: colors.raised},
  indicator: {width: 44, alignItems: 'center'},
  button: {alignItems: 'center', justifyContent: 'center'},
  badge: {width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised},
  active: {backgroundColor: colors.accent + '20'},
  dock: {marginHorizontal: 14, marginBottom: 8, maxWidth: 520, alignSelf: 'center', width: '92%'},
  player: {backgroundColor: colors.glass, borderRadius: 20, paddingLeft: 10, paddingRight: 4, paddingVertical: 8,
    boxShadow: '0 3px 14px rgba(35, 24, 15, 0.12)'},
  row: {flexDirection: 'row', alignItems: 'center'},
  track: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10},
  art: {width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: colors.accent},
  initials: {color: colors.onAccent, fontFamily: fonts.strong, fontSize: 17},
  names: {flex: 1, gap: 2},
  title: {fontFamily: fonts.strong, fontSize: 16, color: colors.text},
  detail: {fontFamily: fonts.body, fontSize: 14, color: colors.muted},
  trackLine: {backgroundColor: colors.subtle, marginRight: 6, marginTop: 5, height: 3, borderRadius: 2},
  progress: {height: 3, borderRadius: 2, backgroundColor: colors.accent},
  overlay: {flex: 1, backgroundColor: colors.shade, justifyContent: 'flex-end'},
  sheet: {flexGrow: 0, backgroundColor: colors.background, borderTopLeftRadius: 24, borderTopRightRadius: 24},
  sheetContent: {paddingHorizontal: 20, paddingTop: 10, gap: 12},
  heading: {flex: 1, fontFamily: fonts.strong, fontSize: 22, color: colors.text},
  done: {fontFamily: fonts.strong, fontSize: 17, color: colors.accent},
});
