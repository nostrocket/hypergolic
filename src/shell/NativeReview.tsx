import {useEffect, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {ApprovalItem, ApprovalReview, ApprovalService} from '../security/approval-service.ts';
import {listReplacementCopy} from './list-replacement-copy';
import {nativeReviewContext} from './native-review-context';
import {requestedAction} from './review-notes';
import {ShellPressable as Pressable} from './ShellPressable';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';

const RETRY_MS = 100, RETRIES = 30;

/** Which review a request gets. Null until the account's signing method is known.
 * The vault answers one question at a time, so each request asks once and asks again only if it was refused. */
export function useReviewOwner(service: ApprovalService, item: ApprovalItem | null): 'native' | 'sheet' | null {
  const [known, setKnown] = useState<{id: string; native: boolean} | null>(null);
  const id = item?.id, user = item?.event.selectedPubkey, conversation = Boolean(item?.conversation);
  useEffect(() => {
    if (id === undefined || user === undefined || conversation) return;
    let active = true, asking = false, refusals = 0;
    const settle = (native: boolean) => { if (active) { active = false; clearInterval(timer); setKnown({id, native}); } };
    const ask = () => {
      if (!active || asking) return;
      asking = true;
      // The sheet leads to the native review too, so a vault that never answers still gets a decision.
      service.reviewsNatively(user).then(settle, () => { asking = false; if (++refusals > RETRIES) settle(false); });
    };
    ask();
    const timer = setInterval(ask, RETRY_MS);
    return () => { active = false; clearInterval(timer); };
  }, [service, id, user, conversation]);
  if (conversation) return 'native';
  if (!item || known?.id !== item.id) return null;
  return known.native ? 'native' : 'sheet';
}

type NativeReviewProps = Readonly<{
  item: ApprovalItem | null; nappletTitle: string; accountName?: string; busy: boolean; blocked: boolean;
  mayApprove(id: string): boolean; service: ApprovalService;
  approve(item: ApprovalItem, review: ApprovalReview): void; onDecline(id: string): void;
}>;

/** Opens the native review as soon as a request is ready, and says what is happening until then. */
export function NativeReview({item, nappletTitle, accountName, busy, blocked, mayApprove, service, approve, onDecline}: NativeReviewProps) {
  const {styles} = useShellStyles(createStyles);
  const started = useRef<string | null>(null);
  const checking = item?.replacement?.status === 'checking';
  useEffect(() => {
    if (!item || checking || busy || blocked || started.current === item.id) return;
    if (!mayApprove(item.id) || service.getSnapshot().current?.id !== item.id) return;
    started.current = item.id;
    approve(item, {native: nativeReviewContext(item, {napplet: nappletTitle, account: accountName})});
  }, [item, checking, busy, blocked, mayApprove, service, approve, nappletTitle, accountName]);
  if (!item || !checking && !busy) return null;
  const status = checking && item.replacement ? listReplacementCopy(item.replacement).summary : 'In progress…';
  return <View testID="native-review-progress" style={styles.card}>
    <View style={styles.words}>
      <Text style={styles.title}>{requestedAction(item)}</Text>
      <Text accessibilityLiveRegion="polite" style={styles.status}>{status}</Text>
    </View>
    {checking && <Pressable testID="native-review-decline" accessibilityRole="button" onPress={() => onDecline(item.id)} style={({pressed}) => [styles.decline, pressed && styles.pressed]}>
      <Text style={styles.declineText}>Decline</Text>
    </Pressable>}
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  card: {position: 'absolute', left: 16, right: 16, bottom: 96, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12,
    padding: 16, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.raised},
  words: {flexGrow: 1, flexShrink: 1, gap: 2},
  title: {fontFamily: fonts.strong, color: colors.text, fontSize: 17},
  status: {fontFamily: fonts.body, color: colors.muted, fontSize: 15, lineHeight: 22},
  decline: {minHeight: 48, minWidth: 96, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, borderRadius: 12, borderWidth: 1, borderColor: colors.border},
  declineText: {fontFamily: fonts.strong, color: colors.text, fontSize: 14},
  pressed: {opacity: 0.65},
});
